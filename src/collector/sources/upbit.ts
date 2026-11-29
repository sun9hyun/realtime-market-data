import { randomUUID } from 'node:crypto';
import WebSocket from 'ws';
import type { Tick } from '../../lib/types.js';
import { logger } from '../../lib/logger.js';
import { metrics } from '../metrics.js';
import type { MarketSource } from './types.js';
import { parseUpbitRestTick, parseUpbitWsTrade, type UpbitRestTick } from './upbit-parser.js';

const WS_URL = 'wss://api.upbit.com/websocket/v1';
const REST_URL = 'https://api.upbit.com/v1/trades/ticks';
const HEARTBEAT_INTERVAL_MS = 30_000;
const HEARTBEAT_TIMEOUT_MS = 60_000;
const BACKOFF_BASE_MS = 1_000;
const BACKOFF_MAX_MS = 30_000;

/**
 * 업비트 실시간 체결 수집기
 * - 끊기면 지수 백오프 + 지터로 재연결 (거래소에 재연결 폭주를 보내지 않도록)
 * - 일정 시간 메시지가 없으면 죽은 연결로 보고 강제 종료 후 재연결 (half-open 연결 대비)
 * - 재연결 시 끊겨 있던 구간을 REST로 백필
 */
export class UpbitSource implements MarketSource {
  readonly name = 'upbit';
  private ws?: WebSocket;
  private onTick?: (tick: Tick) => void;
  private stopped = false;
  private attempts = 0;
  private hasConnectedBefore = false;
  private lastMessageAt = 0;
  private heartbeatTimer?: NodeJS.Timeout;
  private reconnectTimer?: NodeJS.Timeout;
  private readonly lastTickTs = new Map<string, number>();

  constructor(private readonly symbols: string[]) {}

  start(onTick: (tick: Tick) => void): void {
    this.onTick = onTick;
    this.connect();
  }

  isConnected(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  async stop(): Promise<void> {
    this.stopped = true;
    clearInterval(this.heartbeatTimer);
    clearTimeout(this.reconnectTimer);
    this.ws?.close();
  }

  private connect() {
    if (this.stopped) return;
    logger.info({ attempt: this.attempts }, 'upbit: connecting');
    const ws = new WebSocket(WS_URL);
    this.ws = ws;

    ws.on('open', () => {
      logger.info({ symbols: this.symbols }, 'upbit: connected');
      metrics.sourceConnected.set({ source: this.name }, 1);
      this.attempts = 0;
      this.lastMessageAt = Date.now();
      ws.send(
        JSON.stringify([
          { ticket: randomUUID() },
          { type: 'trade', codes: this.symbols },
          { format: 'DEFAULT' },
        ]),
      );
      this.startHeartbeat();
      if (this.hasConnectedBefore) void this.backfill();
      this.hasConnectedBefore = true;
    });

    ws.on('message', (data) => {
      this.lastMessageAt = Date.now();
      let parsed: unknown;
      try {
        parsed = JSON.parse(data.toString());
      } catch {
        metrics.invalidMessages.inc({ source: this.name });
        return;
      }
      const tick = parseUpbitWsTrade(parsed);
      if (!tick) {
        // 구독 응답/상태 메시지 등은 여기로 온다
        if ((parsed as { type?: string })?.type === 'trade') {
          metrics.invalidMessages.inc({ source: this.name });
        }
        return;
      }
      this.emit(tick);
    });

    ws.on('pong', () => {
      this.lastMessageAt = Date.now();
    });

    ws.on('error', (err) => {
      logger.warn({ err: err.message }, 'upbit: socket error');
    });

    ws.on('close', (code, reason) => {
      metrics.sourceConnected.set({ source: this.name }, 0);
      clearInterval(this.heartbeatTimer);
      if (this.stopped) return;
      logger.warn({ code, reason: reason.toString() }, 'upbit: disconnected');
      this.scheduleReconnect();
    });
  }

  private emit(tick: Tick) {
    const prev = this.lastTickTs.get(tick.symbol) ?? 0;
    if (tick.ts > prev) this.lastTickTs.set(tick.symbol, tick.ts);
    this.onTick?.(tick);
  }

  private startHeartbeat() {
    clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = setInterval(() => {
      const ws = this.ws;
      if (!ws || ws.readyState !== WebSocket.OPEN) return;
      if (Date.now() - this.lastMessageAt > HEARTBEAT_TIMEOUT_MS) {
        logger.warn('upbit: heartbeat timeout, terminating socket');
        ws.terminate(); // close 이벤트 → 재연결
        return;
      }
      ws.ping();
    }, HEARTBEAT_INTERVAL_MS);
  }

  private scheduleReconnect() {
    this.attempts += 1;
    metrics.reconnects.inc({ source: this.name });
    const exp = Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** (this.attempts - 1));
    const delay = Math.round(exp / 2 + Math.random() * (exp / 2)); // equal jitter
    logger.info({ delay, attempt: this.attempts }, 'upbit: reconnect scheduled');
    this.reconnectTimer = setTimeout(() => this.connect(), delay);
  }

  /** 끊겨 있던 동안 놓친 체결을 REST로 채운다. 중복은 collector의 RecentSeqFilter가 제거. */
  private async backfill() {
    for (const symbol of this.symbols) {
      const since = this.lastTickTs.get(symbol);
      if (!since) continue;
      try {
        const res = await fetch(`${REST_URL}?market=${encodeURIComponent(symbol)}&count=200`, {
          headers: { accept: 'application/json' },
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const rows = (await res.json()) as UpbitRestTick[];
        const missed = rows
          .map((r) => parseUpbitRestTick(r))
          .filter((t): t is Tick => t !== null && t.ts >= since)
          .sort((a, b) => a.ts - b.ts);
        for (const t of missed) this.emit(t);
        metrics.backfilledTicks.inc({ source: this.name }, missed.length);
        logger.info({ symbol, count: missed.length }, 'upbit: backfilled');
        // REST 요청 제한(초당 호출 수)을 넘지 않도록 간격을 둔다
        await new Promise((r) => setTimeout(r, 150));
      } catch (err) {
        logger.error({ symbol, err: (err as Error).message }, 'upbit: backfill failed');
      }
    }
  }
}
