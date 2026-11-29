import type { Tick } from '../../lib/types.js';

// 시세 소스 공통 인터페이스. 새 거래소/데이터 벤더를 붙일 때 이것만 구현하면 된다.
export interface MarketSource {
  readonly name: string;
  start(onTick: (tick: Tick) => void): void;
  stop(): Promise<void>;
  isConnected(): boolean;
}
