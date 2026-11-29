import { config } from '../lib/config.js';
import { logger } from '../lib/logger.js';
import { startMetricsServer } from '../lib/metrics-server.js';
import { createPool } from '../lib/mysql.js';
import { createRedis } from '../lib/redis.js';
import { onShutdown } from '../lib/shutdown.js';
import { buildApp } from './app.js';
import { StreamGateway } from './stream.js';

// 공개 저장소의 기본값을 그대로 쓰면 누구나 운영자 API로 키를 발급할 수 있다 → 시작할 때 크게 경고
if (config.api.adminToken.startsWith('change-me') || config.api.adminToken.length < 24) {
  logger.warn('ADMIN_TOKEN이 기본값이거나 너무 짧습니다. 외부에 배포하기 전에 `openssl rand -hex 32` 값으로 바꾸세요.');
}

const redis = createRedis('api');
const subscriber = createRedis('api-subscriber'); // SUBSCRIBE 모드 연결은 다른 명령을 못 쓰므로 분리
const pool = createPool();
const gateway = new StreamGateway(subscriber);

await gateway.start();
const app = await buildApp({ redis, pool, gateway });
await app.listen({ host: '0.0.0.0', port: config.api.port });
const metricsServer = startMetricsServer(config.api.metricsPort);

onShutdown(async () => {
  await app.close(); // 새 요청 받지 않고 진행 중인 요청 마무리
  await gateway.stop();
  await Promise.all([redis.quit(), pool.end()]);
  metricsServer.close();
});
