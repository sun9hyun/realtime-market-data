// 거래소마다 다른 원본 포맷을 이 하나의 내부 포맷으로 정규화한다.
// 소스가 늘어나도(한국투자증권, 환율 등) 아래 단계(집계/배포)는 바뀌지 않는다.
export interface Tick {
  source: string; // 'upbit' | 'simulator' | ...
  symbol: string; // 'KRW-BTC'
  price: number;
  volume: number;
  side: 'BID' | 'ASK'; // 매수 체결 / 매도 체결
  ts: number; // 체결 시각 (epoch ms, 거래소 기준)
  seq: string; // 거래소 체결 고유번호 (중복 제거용)
  receivedAt: number; // 우리 서버 수신 시각 (지연 측정용)
}

export interface Candle {
  symbol: string;
  openTime: number; // 분 시작 시각 (epoch ms)
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  tradeCount: number;
}

export interface LastPrice {
  symbol: string;
  price: number;
  ts: number;
  source: string;
}

// Redis 키/채널 이름을 한 곳에서 관리
export const RedisKeys = {
  tickStream: 'stream:ticks', // 집계용 (Consumer Group, at-least-once)
  tickChannel: 'pubsub:ticks', // 실시간 배포용 (fire-and-forget)
  lastPrice: (symbol: string) => `last:${symbol}`,
  symbolSet: 'symbols',
  rateLimit: (keyId: number, minute: number) => `rl:${keyId}:${minute}`,
  usage: (keyId: number, yyyymmdd: string) => `usage:${keyId}:${yyyymmdd}`,
} as const;

export const AGGREGATOR_GROUP = 'aggregator';
