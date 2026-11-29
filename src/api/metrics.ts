import { Counter, Gauge, Histogram } from 'prom-client';

export const metrics = {
  httpRequests: new Counter({
    name: 'api_http_requests_total',
    help: 'HTTP 요청 수',
    labelNames: ['method', 'route', 'status'],
  }),
  httpDuration: new Histogram({
    name: 'api_http_request_duration_ms',
    help: 'HTTP 응답 시간 (ms)',
    labelNames: ['method', 'route'],
    buckets: [1, 5, 10, 25, 50, 100, 250, 500, 1000, 2500],
  }),
  rateLimited: new Counter({
    name: 'api_rate_limited_total',
    help: 'Rate limit으로 거절된 요청 수',
    labelNames: ['key_prefix'],
  }),
  authFailures: new Counter({
    name: 'api_auth_failures_total',
    help: '인증 실패 수',
  }),
  wsClients: new Gauge({
    name: 'api_ws_clients',
    help: '현재 WebSocket 연결 수',
  }),
  wsMessagesSent: new Counter({
    name: 'api_ws_messages_sent_total',
    help: 'WebSocket으로 보낸 메시지 수',
  }),
  wsMessagesDropped: new Counter({
    name: 'api_ws_messages_dropped_total',
    help: '느린 클라이언트라서 버린 메시지 수',
  }),
  wsFanoutDuration: new Histogram({
    name: 'api_ws_fanout_duration_ms',
    help: '틱 배치 하나를 전체 클라이언트에 뿌리는 데 걸린 시간',
    buckets: [0.5, 1, 2, 5, 10, 25, 50, 100],
  }),
  endToEndLag: new Histogram({
    name: 'api_ws_end_to_end_lag_ms',
    help: '거래소 체결 시각 → WebSocket 송신까지 지연 (ms)',
    buckets: [10, 25, 50, 100, 250, 500, 1000, 2500, 5000],
  }),
};
