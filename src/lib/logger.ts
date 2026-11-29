import { pino } from 'pino';
import { config } from './config.js';

// 운영 환경에서는 JSON 로그(수집/검색 용이), 로컬에서는 LOG_PRETTY=1 로 사람이 읽기 좋게
export const logger = pino({
  level: config.logLevel,
  ...(process.env.LOG_PRETTY === '1'
    ? { transport: { target: 'pino-pretty', options: { translateTime: 'SYS:HH:MM:ss.l' } } }
    : {}),
});
