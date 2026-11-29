import { config } from '../lib/config.js';
import { logger } from '../lib/logger.js';
import { startMetricsServer } from '../lib/metrics-server.js';
import { createRedis } from '../lib/redis.js';
import { onShutdown } from '../lib/shutdown.js';
import { RedisKeys, type Tick } from '../lib/types.js';
import { RecentSeqFilter } from './dedupe.js';
import { metrics } from './metrics.js';
import { SimulatorSource } from './sources/simulator.js';
import type { MarketSource } from './sources/types.js';
import { UpbitSource } from './sources/upbit.js';

const FLUSH_INTERVAL_MS = 20;
const MAX_BATCH = 500;
const STREAM_MAXLEN = 200_000; // 스트림이 무한히 커지지 않도록 대략 이 길이로 유지

function createSource(): MarketSource {
  const { source, symbols, simulatorTps } = config.collector;
  if (source === 'simulator') return new SimulatorSource(symbols, simulatorTps);
  if (source === 'upbit') return new UpbitSource(symbols);
  throw new Error(`Unknown COLLECTOR_SOURCE: ${source}`);
}

const redis = createRedis('collector');
const source = createSource();
const dedupe = new RecentSeqFilter();
let queue: Tick[] = [];
let flushing = false;

/**
 * 틱마다 Redis 왕복을 하지 않고 20ms 단위로 모아서 pipeline 한 번에 보낸다 (마이크로 배칭).
 * - stream: 집계기가 Consumer Group으로 읽음 (유실 없이 처리)
 * - pub/sub: API 게이트웨이가 받아 WebSocket 클라이언트에 즉시 푸시
 * - hash: 종목별 현재가 캐시 (REST 현재가 조회용)
 */
async function flush() {
  if (flushing || queue.length === 0) return;
  flushing = true;
  const batch = queue.splice(0, MAX_BATCH);
  metrics.pendingQueue.set(queue.length);
  try {
    const p = redis.pipeline();
    const latest = new Map<string, Tick>();
    for (const t of batch) {
      p.xadd(RedisKeys.tickStream, 'MAXLEN', '~', STREAM_MAXLEN, '*', 'd', JSON.stringify(t));
      latest.set(t.symbol, t);
    }
    p.publish(RedisKeys.tickChannel, JSON.stringify(batch));
    for (const t of latest.values()) {
      p.hset(RedisKeys.lastPrice(t.symbol), {
        symbol: t.symbol,
        price: t.price,
        ts: t.ts,
        source: t.source,
      });
      p.sadd(RedisKeys.symbolSet, t.symbol);
    }
    const results = await p.exec();
    // pipeline은 명령별 에러를 throw하지 않고 결과 배열에 담아준다
    const failed = results?.find(([err]) => err);
    if (failed) throw failed[0];
    metrics.publishBatchSize.observe(batch.length);
  } catch (err) {
    metrics.publishErrors.inc();
    logger.error({ err: (err as Error).message, size: batch.length }, 'publish failed, requeueing');
    queue = batch.concat(queue); // 실패한 배치를 앞에 다시 넣는다
  } finally {
    flushing = false;
  }
}

source.start((tick) => {
  if (!dedupe.accept(tick.symbol, tick.seq)) {
    metrics.duplicateTicks.inc({ source: tick.source });
    return;
  }
  metrics.ticksReceived.inc({ source: tick.source, symbol: tick.symbol });
  metrics.tickLag.observe({ source: tick.source }, Math.max(0, tick.receivedAt - tick.ts));
  queue.push(tick);
  metrics.pendingQueue.set(queue.length);
});

const flushTimer = setInterval(() => void flush(), FLUSH_INTERVAL_MS);
const metricsServer = startMetricsServer(config.collector.metricsPort, () => source.isConnected());

logger.info({ source: source.name, symbols: config.collector.symbols }, 'collector started');

onShutdown(async () => {
  clearInterval(flushTimer);
  await source.stop();
  // 남은 데이터 모두 보내고 종료 (Redis가 죽어 있으면 onShutdown의 10초 타임아웃이 끊어준다)
  while (queue.length > 0 || flushing) {
    await flush();
    await new Promise((r) => setTimeout(r, 10));
  }
  await redis.quit();
  metricsServer.close();
});
