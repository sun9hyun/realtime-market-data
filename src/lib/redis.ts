import { Redis } from 'ioredis';
import { config } from './config.js';
import { logger } from './logger.js';

export function createRedis(name: string): Redis {
  const client = new Redis(config.redisUrl, {
    connectionName: name,
    // 끊기면 최대 5초 간격으로 계속 재시도
    retryStrategy: (times) => Math.min(times * 200, 5000),
    maxRetriesPerRequest: null,
  });
  client.on('error', (err) => logger.error({ err: err.message, name }, 'redis error'));
  client.on('reconnecting', () => logger.warn({ name }, 'redis reconnecting'));
  return client;
}
