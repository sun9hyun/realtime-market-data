import { config } from '../lib/config.js';
import { createPool } from '../lib/mysql.js';
import { createRedis } from '../lib/redis.js';
import { onShutdown } from '../lib/shutdown.js';
import { buildApp } from './app.js';
import { StreamGateway } from './stream.js';

const redis = createRedis('api');
const subscriber = createRedis('api-subscriber'); // SUBSCRIBE 모드 연결은 다른 명령을 못 쓰므로 분리
const pool = createPool();
const gateway = new StreamGateway(subscriber);

await gateway.start();
const app = await buildApp({ redis, pool, gateway });
await app.listen({ host: '0.0.0.0', port: config.api.port });

onShutdown(async () => {
  await app.close(); // 새 요청 받지 않고 진행 중인 요청 마무리
  await gateway.stop();
  await Promise.all([redis.quit(), pool.end()]);
});
