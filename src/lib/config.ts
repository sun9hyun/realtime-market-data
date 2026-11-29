// 모든 설정은 환경변수로 주입한다 (12-factor). 로컬 기본값은 docker-compose 기준.
function env(name: string, fallback?: string): string {
  const v = process.env[name] ?? fallback;
  if (v === undefined) throw new Error(`Missing env: ${name}`);
  return v;
}

function int(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) throw new Error(`Env ${name} must be a number, got "${raw}"`);
  return n;
}

export const config = {
  logLevel: env('LOG_LEVEL', 'info'),

  redisUrl: env('REDIS_URL', 'redis://localhost:6379'),

  mysql: {
    host: env('MYSQL_HOST', 'localhost'),
    port: int('MYSQL_PORT', 3306),
    user: env('MYSQL_USER', 'market'),
    password: env('MYSQL_PASSWORD', 'market'),
    database: env('MYSQL_DATABASE', 'market'),
  },

  collector: {
    // upbit | simulator
    source: env('COLLECTOR_SOURCE', 'upbit'),
    symbols: env('SYMBOLS', 'KRW-BTC,KRW-ETH,KRW-XRP,KRW-SOL')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    metricsPort: int('COLLECTOR_METRICS_PORT', 9101),
    // simulator 전용: 심볼당 초당 틱 수 (부하 테스트용)
    simulatorTps: int('SIMULATOR_TPS', 5),
  },

  aggregator: {
    metricsPort: int('AGGREGATOR_METRICS_PORT', 9102),
    consumerName: env('AGGREGATOR_CONSUMER', `aggregator-${process.pid}`),
    flushIntervalMs: int('AGGREGATOR_FLUSH_MS', 1000),
  },

  api: {
    port: int('API_PORT', 3000),
    adminToken: env('ADMIN_TOKEN', 'change-me-admin-token'),
    defaultRateLimitPerMin: int('DEFAULT_RATE_LIMIT_PER_MIN', 120),
    // 느린 WebSocket 클라이언트 보호: 송신 버퍼가 이 크기를 넘으면 메시지를 버린다
    wsMaxBufferedBytes: int('WS_MAX_BUFFERED_BYTES', 1_000_000),
  },
} as const;
