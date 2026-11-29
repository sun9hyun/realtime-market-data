import http from 'node:http';
import { register, collectDefaultMetrics } from 'prom-client';
import { logger } from './logger.js';

// collector / aggregator 처럼 HTTP 서버가 없는 프로세스용 /metrics, /health 엔드포인트
export function startMetricsServer(port: number, isHealthy: () => boolean = () => true) {
  collectDefaultMetrics();
  const server = http.createServer(async (req, res) => {
    if (req.url === '/metrics') {
      res.setHeader('Content-Type', register.contentType);
      res.end(await register.metrics());
      return;
    }
    if (req.url === '/health') {
      const ok = isHealthy();
      res.statusCode = ok ? 200 : 503;
      res.end(ok ? 'ok' : 'unhealthy');
      return;
    }
    res.statusCode = 404;
    res.end();
  });
  server.listen(port, () => logger.info({ port }, 'metrics server listening'));
  return server;
}
