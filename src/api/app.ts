import { readFile } from 'node:fs/promises';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import websocket from '@fastify/websocket';
import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import type { Redis } from 'ioredis';
import type { Pool } from 'mysql2/promise';
import { config } from '../lib/config.js';
import { logger } from '../lib/logger.js';
import { ApiKeyService, type ApiKeyRecord } from './auth.js';
import { metrics } from './metrics.js';
import { redactUrl } from './redact.js';
import { adminRoutes } from './routes/admin.js';
import { marketRoutes } from './routes/market.js';
import type { StreamGateway } from './stream.js';

declare module 'fastify' {
  interface FastifyRequest {
    apiKey: ApiKeyRecord | null;
  }
}

export interface AppDeps {
  redis: Redis;
  pool: Pool;
  gateway: StreamGateway;
}

export async function buildApp({ redis, pool, gateway }: AppDeps) {
  const app = Fastify({
    loggerInstance: logger,
    trustProxy: config.api.trustProxy,
    // 기본 요청 로그는 URL 전체(쿼리의 API Key 포함)를 남기므로 끄고, 아래 onResponse에서 가려서 남긴다
    disableRequestLogging: true,
    // Swagger 문서용 'example' 키워드를 스키마 검증기가 허용하도록
    ajv: { customOptions: { keywords: ['example'] } },
  });
  const keys = new ApiKeyService(pool, redis);

  // 에러 핸들러는 라우트보다 먼저 등록해야 하위 플러그인(라우트 묶음)에도 적용된다
  app.setErrorHandler((err: Error & { statusCode?: number }, req, reply) => {
    const status = err.statusCode ?? 500;
    if (status >= 500) {
      // 내부 에러 내용(SQL 메시지 등)은 로그에만 남기고 응답에는 노출하지 않는다
      req.log.error({ err }, 'unhandled error');
      return reply.code(status).send({ error: 'INTERNAL', message: 'internal server error' });
    }
    reply.code(status).send({ error: 'BAD_REQUEST', message: err.message });
  });

  await app.register(swagger, {
    openapi: {
      info: {
        title: 'Realtime Market Data API',
        description:
          '실시간 시세 조회 API. 모든 /v1 요청은 `X-API-Key` 헤더가 필요합니다.\n\n' +
          '실시간 스트림: `ws://<host>/v1/stream?apiKey=<key>&symbols=KRW-BTC,KRW-ETH`',
        version: '0.1.0',
      },
      components: {
        securitySchemes: {
          ApiKeyAuth: { type: 'apiKey', in: 'header', name: 'X-API-Key' },
          AdminToken: { type: 'apiKey', in: 'header', name: 'X-Admin-Token' },
        },
      },
    },
  });
  await app.register(swaggerUi, { routePrefix: '/docs' });
  // 클라이언트가 보내는 건 구독/해지 메시지뿐 → 큰 메시지로 메모리를 채우는 공격 차단
  await app.register(websocket, { options: { maxPayload: 4096 } });

  // ── 요청 로그 + 지표 수집 ───────────────────────────────────
  app.addHook('onResponse', async (req, reply) => {
    const route = req.routeOptions.url ?? 'unknown';
    req.log.info(
      { method: req.method, url: redactUrl(req.url), status: reply.statusCode, ms: Math.round(reply.elapsedTime) },
      'request',
    );
    metrics.httpRequests.inc({ method: req.method, route, status: reply.statusCode });
    metrics.httpDuration.observe({ method: req.method, route }, reply.elapsedTime);
  });

  app.decorateRequest('apiKey', null);

  // ── API Key 인증 + Rate Limit (REST, WebSocket 공통) ─────────
  async function requireApiKey(req: FastifyRequest, reply: FastifyReply) {
    const header = req.headers['x-api-key'];
    const query = (req.query as { apiKey?: string } | undefined)?.apiKey; // 브라우저 WebSocket은 헤더를 못 붙임
    const record = await keys.verify(typeof header === 'string' ? header : query);
    if (!record) {
      metrics.authFailures.inc();
      return reply.code(401).send({ error: 'UNAUTHORIZED', message: 'missing or invalid API key' });
    }
    const rl = await keys.consume(record);
    reply.header('X-RateLimit-Limit', rl.limit);
    reply.header('X-RateLimit-Remaining', rl.remaining);
    reply.header('X-RateLimit-Reset', rl.resetAt);
    if (!rl.allowed) {
      metrics.rateLimited.inc({ key_prefix: record.prefix });
      reply.header('Retry-After', Math.max(1, rl.resetAt - Math.floor(Date.now() / 1000)));
      return reply.code(429).send({ error: 'RATE_LIMITED', message: 'too many requests' });
    }
    req.apiKey = record;
  }

  // ── 시스템 엔드포인트 (인증 없음) ───────────────────────────
  app.get('/health', { schema: { tags: ['system'], summary: '헬스체크 (Redis, MySQL 연결 확인)' } }, async (_req, reply) => {
    const checks = await Promise.allSettled([redis.ping(), pool.query('SELECT 1')]);
    const status = {
      redis: checks[0].status === 'fulfilled' ? 'ok' : 'down',
      mysql: checks[1].status === 'fulfilled' ? 'ok' : 'down',
      wsClients: gateway.size,
    };
    const ok = status.redis === 'ok' && status.mysql === 'ok';
    return reply.code(ok ? 200 : 503).send({ status: ok ? 'ok' : 'degraded', ...status });
  });

  const demoHtml = new URL('../../public/index.html', import.meta.url);
  app.get('/', { schema: { hide: true } }, async (_req, reply) => {
    reply.type('text/html; charset=utf-8');
    return readFile(demoHtml, 'utf8');
  });

  // ── 고객사 API ─────────────────────────────────────────────
  await app.register(async (scope) => {
    scope.addHook('preHandler', requireApiKey);
    await marketRoutes(scope, { redis, pool });
  });

  // WebSocket은 업그레이드 전에(preValidation) 인증해서 실패하면 401로 끊는다
  app.get<{ Querystring: { apiKey?: string; symbols?: string } }>(
    '/v1/stream',
    { websocket: true, preValidation: requireApiKey, schema: { hide: true } },
    (socket, req) => {
      const symbols = (req.query.symbols ?? '').split(',').map((s) => s.trim()).filter(Boolean);
      gateway.attach(socket, req.apiKey!, symbols);
    },
  );

  // ── 운영자 API ─────────────────────────────────────────────
  await app.register(async (scope) => adminRoutes(scope, { keys }));

  app.log.info({ port: config.api.port }, 'app built');
  return app;
}
