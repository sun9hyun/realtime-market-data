import { config } from '../lib/config.js';
import { logger } from '../lib/logger.js';
import { startMetricsServer } from '../lib/metrics-server.js';
import { createPool } from '../lib/mysql.js';
import { createRedis } from '../lib/redis.js';
import { onShutdown } from '../lib/shutdown.js';
import { AGGREGATOR_GROUP, RedisKeys, type Tick } from '../lib/types.js';
import { CandleBook, minuteStart } from './candle.js';
import { metrics } from './metrics.js';
import { CandleRepository } from './repository.js';

const BATCH_COUNT = 1000;
const BLOCK_MS = 1000;

const redis = createRedis('aggregator'); // XREADGROUP BLOCK 전용 연결
const redisAux = createRedis('aggregator-aux'); // ACK, 모니터링용
const pool = createPool();
const repo = new CandleRepository(pool);
const book = new CandleBook();
const consumer = config.aggregator.consumerName;

let running = true;
let healthy = false;

type StreamReply = [stream: string, entries: [id: string, fields: string[]][]][] | null;

async function ensureGroup() {
  try {
    // '0': 그룹이 처음 생길 때 스트림에 쌓여 있던 데이터부터 처리
    await redisAux.xgroup('CREATE', RedisKeys.tickStream, AGGREGATOR_GROUP, '0', 'MKSTREAM');
    logger.info('consumer group created');
  } catch (err) {
    if (!(err as Error).message.includes('BUSYGROUP')) throw err;
  }
}

// 집계(메모리)에는 반영했지만 아직 DB 반영/ACK 전인 메시지 ID
// → 재시도 시 같은 메시지를 두 번 집계하지 않도록 건너뛴다
const appliedNotAcked = new Set<string>();

function parseEntries(reply: StreamReply): { ids: string[]; ticks: Tick[]; total: number } {
  const ids: string[] = [];
  const ticks: Tick[] = [];
  let total = 0;
  for (const [, entries] of reply ?? []) {
    for (const [id, fields] of entries) {
      total += 1;
      if (appliedNotAcked.has(id)) continue;
      ids.push(id);
      // MAXLEN 트리밍으로 이미 삭제된 엔트리는 fields가 null로 온다 → ACK만 하고 넘어감
      const idx = fields ? fields.indexOf('d') : -1;
      if (idx === -1) {
        appliedNotAcked.add(id);
        ids.pop();
        continue;
      }
      try {
        ticks.push(JSON.parse(fields[idx + 1]!) as Tick);
      } catch {
        logger.warn({ id }, 'invalid stream entry, skipping');
      }
    }
  }
  return { ids, ticks, total };
}

/** 메모리에 없는 분봉이 DB에는 있을 수 있다(재시작 직후) → 먼저 불러와서 이어서 집계 */
async function hydrateMissing(ticks: Tick[]) {
  const missing = new Map<string, { symbol: string; openTime: number }>();
  for (const t of ticks) {
    const openTime = minuteStart(t.ts);
    const k = CandleBook.key(t.symbol, openTime);
    if (!book.has(t.symbol, openTime) && !missing.has(k)) missing.set(k, { symbol: t.symbol, openTime });
  }
  if (missing.size === 0) return;
  for (const c of await repo.findMany([...missing.values()])) book.hydrate(c);
}

async function flushDirty() {
  const dirty = book.takeDirty();
  if (dirty.length === 0) return;
  try {
    await repo.upsertMany(dirty);
    metrics.candlesUpserted.inc(dirty.length);
  } catch (err) {
    book.markDirty(dirty);
    metrics.dbErrors.inc();
    throw err;
  }
}

/**
 * 처리 순서: 읽기 → 집계 → DB 반영 → ACK
 * DB 반영이 성공한 뒤에만 ACK하므로, 중간에 죽어도 ACK 안 된 메시지는 재시작 후 다시 처리된다 (at-least-once).
 */
async function run() {
  await ensureGroup();
  // 시작 시 먼저 내 이름으로 남아 있는 미처리(pending) 메시지부터 처리하고, 다 비우면 새 메시지('>')를 읽는다
  let readPending = true;

  while (running) {
    try {
      const reply = (await redis.xreadgroup(
        'GROUP', AGGREGATOR_GROUP, consumer,
        'COUNT', BATCH_COUNT,
        'BLOCK', BLOCK_MS,
        'STREAMS', RedisKeys.tickStream, readPending ? '0' : '>',
      )) as StreamReply;

      const { ids, ticks, total } = parseEntries(reply);
      if (readPending && total === 0) {
        // pending 목록이 비었다 → 새 메시지 읽기로 전환
        readPending = false;
        logger.info('pending messages drained, reading new messages');
        if (appliedNotAcked.size === 0) continue;
      }

      const started = Date.now();
      if (ticks.length > 0) {
        await hydrateMissing(ticks);
        for (const t of ticks) {
          if (book.apply(t)) {
            metrics.ticksProcessed.inc();
            metrics.processingLag.observe(Math.max(0, Date.now() - t.ts));
          } else {
            metrics.lateTicks.inc();
          }
        }
      }
      for (const id of ids) appliedNotAcked.add(id);
      await flushDirty();
      if (appliedNotAcked.size > 0) {
        await redisAux.xack(RedisKeys.tickStream, AGGREGATOR_GROUP, ...appliedNotAcked);
        appliedNotAcked.clear();
      }
      book.evict();

      metrics.batchDuration.observe(Date.now() - started);
      metrics.openCandles.set(book.size);
      healthy = true;
    } catch (err) {
      healthy = false;
      // 실패한 배치 중 아직 집계 못 한 메시지는 pending 목록에 남아 있다 → 다음 루프에서 다시 읽는다
      readPending = true;
      logger.error({ err: (err as Error).message }, 'batch failed, retrying in 1s');
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
}

// 운영 지표: 밀린 메시지 수, 스트림 길이 (Grafana에서 "집계가 밀리고 있는지" 확인용)
const statsTimer = setInterval(async () => {
  try {
    const [pending, len] = await Promise.all([
      redisAux.xpending(RedisKeys.tickStream, AGGREGATOR_GROUP) as Promise<[number, ...unknown[]]>,
      redisAux.xlen(RedisKeys.tickStream),
    ]);
    metrics.pendingMessages.set(Number(pending[0]) || 0);
    metrics.streamLength.set(len);
  } catch {
    /* 그룹 생성 전이면 무시 */
  }
}, 5000);

const metricsServer = startMetricsServer(config.aggregator.metricsPort, () => healthy);
logger.info({ consumer }, 'aggregator started');
const loop = run();

onShutdown(async () => {
  running = false;
  clearInterval(statsTimer);
  await loop; // 진행 중인 배치를 끝내고 종료
  await Promise.all([redis.quit(), redisAux.quit(), pool.end()]);
  metricsServer.close();
});
