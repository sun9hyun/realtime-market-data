import { describe, expect, it } from 'vitest';
import { CandleBook, applyTick, minuteStart } from '../src/aggregator/candle.js';
import type { Tick } from '../src/lib/types.js';

const T0 = Date.UTC(2026, 10, 30, 0, 0, 0); // 분 경계

function tick(offsetMs: number, price: number, volume = 1, symbol = 'KRW-BTC'): Tick {
  return { source: 'test', symbol, price, volume, side: 'BID', ts: T0 + offsetMs, seq: String(offsetMs), receivedAt: T0 + offsetMs };
}

describe('applyTick', () => {
  it('첫 틱으로 OHLC를 초기화한다', () => {
    const c = applyTick(undefined, tick(1500, 100, 2));
    expect(c).toMatchObject({ openTime: T0, open: 100, high: 100, low: 100, close: 100, volume: 2, tradeCount: 1 });
  });

  it('고가/저가/종가/거래량을 갱신한다', () => {
    let c = applyTick(undefined, tick(0, 100));
    c = applyTick(c, tick(1000, 120));
    c = applyTick(c, tick(2000, 90));
    c = applyTick(c, tick(3000, 110, 0.5));
    expect(c).toMatchObject({ open: 100, high: 120, low: 90, close: 110, volume: 3.5, tradeCount: 4 });
  });
});

describe('CandleBook', () => {
  it('분이 바뀌면 새 분봉을 만든다', () => {
    const book = new CandleBook();
    book.apply(tick(59_999, 100));
    book.apply(tick(60_000, 200));
    const dirty = book.takeDirty();
    expect(dirty.map((c) => c.openTime).sort()).toEqual([T0, T0 + 60_000]);
  });

  it('직전 분에 늦게 도착한 틱도 해당 분봉에 반영한다', () => {
    const book = new CandleBook();
    book.apply(tick(10_000, 100));
    book.apply(tick(70_000, 200)); // 다음 분
    book.apply(tick(20_000, 150)); // 늦게 도착한 이전 분 틱
    const first = book.takeDirty().find((c) => c.openTime === T0)!;
    expect(first).toMatchObject({ high: 150, close: 150, tradeCount: 2 });
  });

  it('retention보다 오래된 틱은 버린다 (확정된 분봉 보호)', () => {
    const book = new CandleBook(5 * 60_000);
    book.apply(tick(10 * 60_000, 100));
    expect(book.apply(tick(0, 999))).toBe(false);
  });

  it('takeDirty 이후에는 변경분만 나온다', () => {
    const book = new CandleBook();
    book.apply(tick(0, 100));
    expect(book.takeDirty()).toHaveLength(1);
    expect(book.takeDirty()).toHaveLength(0);
    book.apply(tick(1000, 101));
    expect(book.takeDirty()).toHaveLength(1);
  });

  it('hydrate된 분봉에 이어서 집계한다 (재시작 시나리오)', () => {
    const book = new CandleBook();
    book.hydrate({ symbol: 'KRW-BTC', openTime: T0, open: 100, high: 130, low: 95, close: 120, volume: 10, tradeCount: 5 });
    book.apply(tick(30_000, 140, 1));
    expect(book.takeDirty()[0]).toMatchObject({ open: 100, high: 140, low: 95, close: 140, volume: 11, tradeCount: 6 });
  });

  it('DB 반영 실패 시 markDirty로 다시 내보낸다', () => {
    const book = new CandleBook();
    book.apply(tick(0, 100));
    const d = book.takeDirty();
    book.markDirty(d);
    expect(book.takeDirty()).toHaveLength(1);
  });
});

describe('minuteStart', () => {
  it('분 단위로 내림한다', () => {
    expect(minuteStart(T0 + 59_999)).toBe(T0);
    expect(minuteStart(T0 + 60_000)).toBe(T0 + 60_000);
  });
});
