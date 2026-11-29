import type { Candle, Tick } from '../lib/types.js';

export const MINUTE_MS = 60_000;

export function minuteStart(ts: number): number {
  return Math.floor(ts / MINUTE_MS) * MINUTE_MS;
}

/** 틱 하나를 캔들에 반영 (순수 함수 → 단위 테스트 쉬움) */
export function applyTick(candle: Candle | undefined, tick: Tick): Candle {
  if (!candle) {
    return {
      symbol: tick.symbol,
      openTime: minuteStart(tick.ts),
      open: tick.price,
      high: tick.price,
      low: tick.price,
      close: tick.price,
      volume: tick.volume,
      tradeCount: 1,
    };
  }
  return {
    ...candle,
    high: Math.max(candle.high, tick.price),
    low: Math.min(candle.low, tick.price),
    close: tick.price,
    volume: candle.volume + tick.volume,
    tradeCount: candle.tradeCount + 1,
  };
}

interface Entry {
  candle: Candle;
  dirty: boolean;
}

/**
 * 진행 중인 분봉들을 메모리에 들고 있다가 변경된 것만 DB에 반영한다.
 * - 늦게 도착한 틱(직전 분)도 retention 안이면 해당 분봉에 반영
 * - retention보다 오래된 틱은 이미 확정된 분봉을 깨뜨리지 않도록 버린다
 */
export class CandleBook {
  private readonly entries = new Map<string, Entry>();
  private readonly watermark = new Map<string, number>(); // 심볼별 가장 최근 체결 시각

  constructor(private readonly retentionMs = 5 * MINUTE_MS) {}

  static key(symbol: string, openTime: number) {
    return `${symbol}|${openTime}`;
  }

  has(symbol: string, openTime: number) {
    return this.entries.has(CandleBook.key(symbol, openTime));
  }

  /** DB에 이미 있던 분봉으로 초기화 (재시작 직후 같은 분의 이전 데이터를 덮어쓰지 않기 위해) */
  hydrate(candle: Candle) {
    const k = CandleBook.key(candle.symbol, candle.openTime);
    if (!this.entries.has(k)) this.entries.set(k, { candle, dirty: false });
  }

  isTooLate(tick: Tick): boolean {
    const wm = this.watermark.get(tick.symbol);
    return wm !== undefined && tick.ts < wm - this.retentionMs;
  }

  /** 반영했으면 true, 너무 늦은 틱이라 버렸으면 false */
  apply(tick: Tick): boolean {
    if (this.isTooLate(tick)) return false;
    const wm = this.watermark.get(tick.symbol) ?? 0;
    if (tick.ts > wm) this.watermark.set(tick.symbol, tick.ts);

    const k = CandleBook.key(tick.symbol, minuteStart(tick.ts));
    const prev = this.entries.get(k);
    this.entries.set(k, { candle: applyTick(prev?.candle, tick), dirty: true });
    return true;
  }

  /** 변경된 분봉을 꺼내고 clean으로 표시 */
  takeDirty(): Candle[] {
    const out: Candle[] = [];
    for (const e of this.entries.values()) {
      if (e.dirty) {
        out.push(e.candle);
        e.dirty = false;
      }
    }
    return out;
  }

  /** DB 반영 실패 시 다시 dirty로 되돌린다 */
  markDirty(candles: Candle[]) {
    for (const c of candles) {
      const e = this.entries.get(CandleBook.key(c.symbol, c.openTime));
      if (e) e.dirty = true;
    }
  }

  /** retention 밖의 확정된 분봉을 메모리에서 제거 */
  evict() {
    for (const [k, e] of this.entries) {
      const wm = this.watermark.get(e.candle.symbol) ?? 0;
      if (!e.dirty && e.candle.openTime < minuteStart(wm) - this.retentionMs) {
        this.entries.delete(k);
      }
    }
  }

  get size() {
    return this.entries.size;
  }
}
