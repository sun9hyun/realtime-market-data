import { Counter, Gauge, Histogram } from 'prom-client';

export const metrics = {
  ticksProcessed: new Counter({
    name: 'aggregator_ticks_processed_total',
    help: '집계에 반영한 틱 수',
  }),
  lateTicks: new Counter({
    name: 'aggregator_late_ticks_dropped_total',
    help: '너무 늦게 도착해 버린 틱 수',
  }),
  candlesUpserted: new Counter({
    name: 'aggregator_candles_upserted_total',
    help: 'DB에 반영한 분봉 수 (같은 분봉 반복 반영 포함)',
  }),
  dbErrors: new Counter({
    name: 'aggregator_db_errors_total',
    help: 'DB 반영 실패 수',
  }),
  batchDuration: new Histogram({
    name: 'aggregator_batch_duration_ms',
    help: '배치 1회 처리 시간 (읽기 제외)',
    buckets: [1, 5, 10, 25, 50, 100, 250, 500, 1000],
  }),
  processingLag: new Histogram({
    name: 'aggregator_processing_lag_ms',
    help: '체결 시각 → 집계 반영까지 지연 (ms)',
    buckets: [50, 100, 250, 500, 1000, 2500, 5000, 10000, 30000],
  }),
  pendingMessages: new Gauge({
    name: 'aggregator_pending_messages',
    help: '읽었지만 아직 ACK하지 않은 스트림 메시지 수',
  }),
  streamLength: new Gauge({
    name: 'aggregator_stream_length',
    help: '틱 스트림 길이',
  }),
  openCandles: new Gauge({
    name: 'aggregator_open_candles',
    help: '메모리에 들고 있는 분봉 수',
  }),
};
