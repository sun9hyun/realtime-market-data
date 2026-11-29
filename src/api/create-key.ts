// 사용법: npm run create-key -- "고객사A" 300
// (운영자 API 대신 서버에서 바로 키를 발급할 때)
import { config } from '../lib/config.js';
import { createPool } from '../lib/mysql.js';
import { createRedis } from '../lib/redis.js';
import { ApiKeyService } from './auth.js';

const name = process.argv[2] ?? 'demo';
const limit = Number(process.argv[3] ?? config.api.defaultRateLimitPerMin);

const pool = createPool();
const redis = createRedis('create-key');
const { key, record } = await new ApiKeyService(pool, redis).create(name, limit);
console.log(`\nAPI Key 발급 완료 (이 키는 다시 볼 수 없습니다)\n  name : ${record.name}\n  limit: ${record.rateLimitPerMin}/min\n  key  : ${key}\n`);
await Promise.all([pool.end(), redis.quit()]);
