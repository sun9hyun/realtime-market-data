import { Counter, Gauge, Histogram } from 'prom-client';

export const metrics = {
  ticksReceived: new Counter({
    name: 'collector_ticks_received_total',
    help: '수신한 체결 수',
    labelNames: ['source', 'symbol'],
  }),
  duplicateTicks: new Counter({
    name: 'collector_duplicate_ticks_total',
    help: '중복으로 버린 체결 수 (백필 겹침 등)',
    labelNames: ['source'],
  }),
  invalidMessages: new Counter({
    name: 'collector_invalid_messages_total',
    help: '파싱/검증 실패 메시지 수',
    labelNames: ['source'],
  }),
  reconnects: new Counter({
    name: 'collector_reconnects_total',
    help: '소스 재연결 시도 수',
    labelNames: ['source'],
  }),
  backfilledTicks: new Counter({
    name: 'collector_backfilled_ticks_total',
    help: '재연결 후 REST로 채운 체결 수',
    labelNames: ['source'],
  }),
  sourceConnected: new Gauge({
    name: 'collector_source_connected',
    help: '소스 연결 상태 (1=연결, 0=끊김)',
    labelNames: ['source'],
  }),
  tickLag: new Histogram({
    name: 'collector_tick_lag_ms',
    help: '거래소 체결 시각 → 우리 서버 수신까지 지연 (ms)',
    labelNames: ['source'],
    buckets: [10, 25, 50, 100, 250, 500, 1000, 2500, 5000],
  }),
  publishBatchSize: new Histogram({
    name: 'collector_publish_batch_size',
    help: 'Redis로 한 번에 보낸 틱 수',
    buckets: [1, 5, 10, 50, 100, 250, 500],
  }),
  publishErrors: new Counter({
    name: 'collector_publish_errors_total',
    help: 'Redis 발행 실패 수',
  }),
  pendingQueue: new Gauge({
    name: 'collector_pending_queue_size',
    help: 'Redis 발행 대기 중인 틱 수',
  }),
};
