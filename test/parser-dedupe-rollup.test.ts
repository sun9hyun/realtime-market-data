import { describe, expect, it } from 'vitest';
import { RecentSeqFilter } from '../src/collector/dedupe.js';
import { parseUpbitRestTick, parseUpbitWsTrade } from '../src/collector/sources/upbit-parser.js';
import { rollup } from '../src/lib/rollup.js';
import type { Candle } from '../src/lib/types.js';

describe('parseUpbitWsTrade', () => {
  const valid = {
    type: 'trade',
    code: 'KRW-BTC',
    trade_price: 140_000_000,
    trade_volume: 0.01,
    ask_bid: 'BID',
    trade_timestamp: 1_764_000_000_000,
    sequential_id: 17640000000000000,
  };

  it('정상 메시지를 내부 Tick 포맷으로 바꾼다', () => {
    expect(parseUpbitWsTrade(valid, 123)).toEqual({
      source: 'upbit',
      symbol: 'KRW-BTC',
      price: 140_000_000,
      volume: 0.01,
      side: 'BID',
      ts: 1_764_000_000_000,
      seq: String(valid.sequential_id),
      receivedAt: 123,
    });
  });

  it.each([
    ['가격 0', { ...valid, trade_price: 0 }],
    ['가격 문자열', { ...valid, trade_price: '100' }],
    ['음수 거래량', { ...valid, trade_volume: -1 }],
    ['잘못된 매수/매도 구분', { ...valid, ask_bid: 'X' }],
    ['trade가 아닌 타입', { ...valid, type: 'ticker' }],
    ['null', null],
  ])('비정상 메시지는 버린다: %s', (_, msg) => {
    expect(parseUpbitWsTrade(msg)).toBeNull();
  });

  it('REST 응답도 같은 포맷으로 바꾼다', () => {
    const t = parseUpbitRestTick({
      market: 'KRW-ETH',
      timestamp: 1,
      trade_price: 5_000_000,
      trade_volume: 1,
      ask_bid: 'ASK',
      sequential_id: 9,
    });
    expect(t).toMatchObject({ symbol: 'KRW-ETH', side: 'ASK', seq: '9', ts: 1 });
  });
});

describe('RecentSeqFilter', () => {
  it('같은 체결번호는 한 번만 통과시킨다 (백필 겹침 제거)', () => {
    const f = new RecentSeqFilter();
    expect(f.accept('KRW-BTC', '1')).toBe(true);
    expect(f.accept('KRW-BTC', '1')).toBe(false);
    expect(f.accept('KRW-ETH', '1')).toBe(true); // 심볼이 다르면 별개
  });

  it('메모리 상한을 넘으면 가장 오래된 것부터 잊는다', () => {
    const f = new RecentSeqFilter(2);
    f.accept('A', '1');
    f.accept('A', '2');
    f.accept('A', '3');
    expect(f.accept('A', '1')).toBe(true);
    expect(f.accept('A', '3')).toBe(false);
  });
});

describe('rollup', () => {
  const m = (i: number, o: number, h: number, l: number, c: number): Candle => ({
    symbol: 'KRW-BTC', openTime: i * 60_000, open: o, high: h, low: l, close: c, volume: 1, tradeCount: 2,
  });

  it('1분봉 5개를 5분봉 1개로 합친다', () => {
    const out = rollup([m(0, 10, 12, 9, 11), m(1, 11, 15, 10, 14), m(2, 14, 14, 8, 9), m(3, 9, 10, 9, 10), m(4, 10, 11, 10, 11)], 5);
    expect(out).toEqual([{ symbol: 'KRW-BTC', openTime: 0, open: 10, high: 15, low: 8, close: 11, volume: 5, tradeCount: 10 }]);
  });

  it('봉 경계에서 나눈다', () => {
    const out = rollup([m(4, 1, 1, 1, 1), m(5, 2, 2, 2, 2)], 5);
    expect(out.map((c) => c.openTime)).toEqual([0, 300_000]);
  });
});
