import type { Redis } from 'ioredis';
import WebSocket from 'ws';
import { config } from '../lib/config.js';
import { logger } from '../lib/logger.js';
import { RedisKeys, type Tick } from '../lib/types.js';
import type { ApiKeyRecord } from './auth.js';
import { metrics } from './metrics.js';

interface Client {
  socket: WebSocket;
  key: ApiKeyRecord;
  symbols: Set<string>;
  alive: boolean;
  dropped: number;
}

const PING_INTERVAL_MS = 30_000;
const MAX_SYMBOLS_PER_CLIENT = 50;

/**
 * 실시간 배포 게이트웨이
 * - Redis Pub/Sub 구독은 서버당 1개만 열고, 받은 틱을 구독 종목별로 걸러서 클라이언트에 팬아웃
 * - 느린 클라이언트(송신 버퍼가 쌓임)는 메시지를 버리고, 계속 밀리면 연결을 끊어 서버 메모리를 보호
 * - 30초마다 ping을 보내 응답 없는 연결(죽은 연결)을 정리
 */
export class StreamGateway {
  private readonly clients = new Set<Client>();
  private pingTimer?: NodeJS.Timeout;

  constructor(private readonly subscriber: Redis) {}

  async start() {
    await this.subscriber.subscribe(RedisKeys.tickChannel);
    this.subscriber.on('message', (_channel, message) => this.fanout(message));
    this.pingTimer = setInterval(() => this.heartbeat(), PING_INTERVAL_MS);
  }

  async stop() {
    clearInterval(this.pingTimer);
    for (const c of this.clients) c.socket.close(1001, 'server shutting down');
    await this.subscriber.quit();
  }

  get size() {
    return this.clients.size;
  }

  attach(socket: WebSocket, key: ApiKeyRecord, initialSymbols: string[]) {
    // 키 하나가 연결을 무한히 열어 서버 자원을 독점하지 못하게 제한
    let open = 0;
    for (const c of this.clients) if (c.key.id === key.id) open += 1;
    if (open >= config.api.wsMaxConnectionsPerKey) {
      logger.warn({ key: key.prefix, open }, 'ws connection limit reached');
      socket.close(1008, 'too many connections for this API key');
      return;
    }
    const client: Client = { socket, key, symbols: new Set(), alive: true, dropped: 0 };
    this.clients.add(client);
    metrics.wsClients.set(this.clients.size);
    this.subscribe(client, initialSymbols);
    logger.info({ key: key.prefix, symbols: [...client.symbols] }, 'ws client connected');

    socket.on('pong', () => {
      client.alive = true;
    });

    socket.on('message', (raw) => {
      let msg: { op?: string; symbols?: unknown };
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return this.send(client, { type: 'error', message: 'invalid JSON' });
      }
      const symbols = Array.isArray(msg.symbols) ? msg.symbols.filter((s) => typeof s === 'string') : [];
      if (msg.op === 'subscribe') this.subscribe(client, symbols);
      else if (msg.op === 'unsubscribe') {
        for (const s of symbols) client.symbols.delete(s);
        this.send(client, { type: 'subscribed', symbols: [...client.symbols] });
      } else if (msg.op === 'ping') this.send(client, { type: 'pong', ts: Date.now() });
      else this.send(client, { type: 'error', message: 'unknown op (subscribe|unsubscribe|ping)' });
    });

    socket.on('close', () => {
      this.clients.delete(client);
      metrics.wsClients.set(this.clients.size);
      logger.info({ key: key.prefix }, 'ws client disconnected');
    });
  }

  private subscribe(client: Client, symbols: string[]) {
    for (const s of symbols) {
      if (client.symbols.size >= MAX_SYMBOLS_PER_CLIENT) break;
      client.symbols.add(s);
    }
    this.send(client, { type: 'subscribed', symbols: [...client.symbols] });
  }

  private send(client: Client, payload: unknown) {
    if (client.socket.readyState !== WebSocket.OPEN) return;
    client.socket.send(JSON.stringify(payload));
  }

  private fanout(message: string) {
    const started = performance.now();
    let batch: Tick[];
    try {
      batch = JSON.parse(message) as Tick[];
    } catch {
      return;
    }
    const now = Date.now();
    const maxBuffered = config.api.wsMaxBufferedBytes;

    for (const client of this.clients) {
      if (client.socket.readyState !== WebSocket.OPEN) continue;
      const data = batch.filter((t) => client.symbols.has(t.symbol));
      if (data.length === 0) continue;

      if (client.socket.bufferedAmount > maxBuffered) {
        client.dropped += 1;
        metrics.wsMessagesDropped.inc();
        if (client.socket.bufferedAmount > maxBuffered * 4) {
          logger.warn({ key: client.key.prefix, dropped: client.dropped }, 'slow consumer, closing');
          client.socket.close(1013, 'slow consumer');
        }
        continue;
      }
      client.socket.send(JSON.stringify({ type: 'ticks', data }));
      metrics.wsMessagesSent.inc();
    }
    // 지연은 클라이언트 수와 무관하게 배치당 한 번만 기록 (팬아웃 루프를 가볍게 유지)
    for (const t of batch) metrics.endToEndLag.observe(Math.max(0, now - t.ts));
    metrics.wsFanoutDuration.observe(performance.now() - started);
  }

  private heartbeat() {
    for (const client of this.clients) {
      if (!client.alive) {
        client.socket.terminate();
        continue;
      }
      client.alive = false;
      client.socket.ping();
    }
  }
}
