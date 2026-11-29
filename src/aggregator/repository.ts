import type { Pool, RowDataPacket } from 'mysql2/promise';
import type { Candle } from '../lib/types.js';

interface CandleRow extends RowDataPacket {
  symbol: string;
  open_time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  trade_count: number;
}

export function rowToCandle(r: CandleRow): Candle {
  return {
    symbol: r.symbol,
    openTime: Number(r.open_time),
    open: r.open,
    high: r.high,
    low: r.low,
    close: r.close,
    volume: r.volume,
    tradeCount: r.trade_count,
  };
}

export class CandleRepository {
  constructor(private readonly pool: Pool) {}

  /** 여러 분봉을 한 번의 쿼리로 upsert (같은 분봉은 최신 상태로 덮어씀 → 여러 번 실행해도 결과 동일) */
  async upsertMany(candles: Candle[]): Promise<void> {
    if (candles.length === 0) return;
    const values = candles.map((c) => [
      c.symbol,
      c.openTime,
      c.open,
      c.high,
      c.low,
      c.close,
      c.volume,
      c.tradeCount,
    ]);
    await this.pool.query(
      `INSERT INTO candles_1m (symbol, open_time, open, high, low, close, volume, trade_count)
       VALUES ?
       ON DUPLICATE KEY UPDATE
         open = VALUES(open), high = VALUES(high), low = VALUES(low), close = VALUES(close),
         volume = VALUES(volume), trade_count = VALUES(trade_count)`,
      [values],
    );
  }

  /** 재시작 시 진행 중이던 분봉을 DB에서 불러온다 */
  async findMany(keys: { symbol: string; openTime: number }[]): Promise<Candle[]> {
    if (keys.length === 0) return [];
    const [rows] = await this.pool.query<CandleRow[]>(
      `SELECT * FROM candles_1m WHERE (symbol, open_time) IN (?)`,
      [keys.map((k) => [k.symbol, k.openTime])],
    );
    return rows.map(rowToCandle);
  }
}
