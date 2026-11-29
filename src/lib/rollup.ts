import type { Candle } from './types.js';

export const INTERVALS = {
  '1m': 1,
  '5m': 5,
  '15m': 15,
  '60m': 60,
} as const;
export type Interval = keyof typeof INTERVALS;

/**
 * 1분봉(시간순 정렬)을 N분봉으로 합친다.
 * DB에는 1분봉만 저장하고 상위 봉은 조회 시 계산 → 저장 공간과 집계 로직을 단순하게 유지.
 */
export function rollup(candles1m: Candle[], minutes: number): Candle[] {
  if (minutes === 1) return candles1m;
  const bucketMs = minutes * 60_000;
  const out: Candle[] = [];
  let cur: Candle | undefined;
  for (const c of candles1m) {
    const bucket = Math.floor(c.openTime / bucketMs) * bucketMs;
    if (!cur || cur.openTime !== bucket || cur.symbol !== c.symbol) {
      if (cur) out.push(cur);
      cur = { ...c, openTime: bucket };
      continue;
    }
    cur.high = Math.max(cur.high, c.high);
    cur.low = Math.min(cur.low, c.low);
    cur.close = c.close;
    cur.volume += c.volume;
    cur.tradeCount += c.tradeCount;
  }
  if (cur) out.push(cur);
  return out;
}
