import type { Tick } from '../../lib/types.js';

// 업비트 WebSocket trade 메시지 (DEFAULT 포맷) 중 사용하는 필드만
export interface UpbitWsTrade {
  type: 'trade';
  code: string;
  trade_price: number;
  trade_volume: number;
  ask_bid: 'ASK' | 'BID';
  trade_timestamp: number;
  sequential_id: number;
}

// 업비트 REST /v1/trades/ticks 응답 항목 중 사용하는 필드만
export interface UpbitRestTick {
  market: string;
  timestamp: number;
  trade_price: number;
  trade_volume: number;
  ask_bid: 'ASK' | 'BID';
  sequential_id: number;
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

// 외부 데이터는 믿지 않는다: 필수 필드가 이상하면 버리고(null) 카운트만 올린다.
export function parseUpbitWsTrade(raw: unknown, receivedAt = Date.now()): Tick | null {
  if (!raw || typeof raw !== 'object') return null;
  const m = raw as Partial<UpbitWsTrade>;
  if (m.type !== 'trade' || typeof m.code !== 'string') return null;
  if (!isFiniteNumber(m.trade_price) || m.trade_price <= 0) return null;
  if (!isFiniteNumber(m.trade_volume) || m.trade_volume < 0) return null;
  if (!isFiniteNumber(m.trade_timestamp)) return null;
  if (m.ask_bid !== 'ASK' && m.ask_bid !== 'BID') return null;
  return {
    source: 'upbit',
    symbol: m.code,
    price: m.trade_price,
    volume: m.trade_volume,
    side: m.ask_bid,
    ts: m.trade_timestamp,
    seq: String(m.sequential_id),
    receivedAt,
  };
}

export function parseUpbitRestTick(raw: UpbitRestTick, receivedAt = Date.now()): Tick | null {
  return parseUpbitWsTrade(
    {
      type: 'trade',
      code: raw.market,
      trade_price: raw.trade_price,
      trade_volume: raw.trade_volume,
      ask_bid: raw.ask_bid,
      trade_timestamp: raw.timestamp,
      sequential_id: raw.sequential_id,
    },
    receivedAt,
  );
}
