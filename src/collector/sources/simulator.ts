import type { Tick } from '../../lib/types.js';
import type { MarketSource } from './types.js';

const BASE_PRICES: Record<string, number> = {
  'KRW-BTC': 140_000_000,
  'KRW-ETH': 5_000_000,
  'KRW-XRP': 3_000,
  'KRW-SOL': 250_000,
};

/**
 * 가짜 시세 생성기 (랜덤 워크)
 * - 거래소 연결 없이 로컬 개발/데모
 * - SIMULATOR_TPS 를 높여 부하 테스트 (예: 심볼당 초당 1000틱)
 */
export class SimulatorSource implements MarketSource {
  readonly name = 'simulator';
  private timer?: NodeJS.Timeout;
  private seq = 0;
  private readonly prices = new Map<string, number>();

  constructor(
    private readonly symbols: string[],
    private readonly tps: number,
  ) {
    for (const s of symbols) this.prices.set(s, BASE_PRICES[s] ?? 10_000);
  }

  start(onTick: (tick: Tick) => void): void {
    const intervalMs = 100;
    const perInterval = Math.max(1, Math.round((this.tps * intervalMs) / 1000));
    this.timer = setInterval(() => {
      const now = Date.now();
      for (const symbol of this.symbols) {
        for (let i = 0; i < perInterval; i++) {
          const prev = this.prices.get(symbol)!;
          const price = Math.max(1, prev * (1 + (Math.random() - 0.5) * 0.001));
          this.prices.set(symbol, price);
          onTick({
            source: this.name,
            symbol,
            price: Math.round(price),
            volume: Number((Math.random() * 0.5).toFixed(6)),
            side: Math.random() > 0.5 ? 'BID' : 'ASK',
            ts: now,
            seq: String(++this.seq),
            receivedAt: now,
          });
        }
      }
    }, intervalMs);
  }

  isConnected(): boolean {
    return this.timer !== undefined;
  }

  async stop(): Promise<void> {
    clearInterval(this.timer);
    this.timer = undefined;
  }
}
