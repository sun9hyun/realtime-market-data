import type { FastifyInstance } from 'fastify';
import { config } from '../../lib/config.js';
import { safeEqual, type ApiKeyService } from '../auth.js';

// 내부 운영자용: 고객사 API Key 발급/조회/폐기, 사용량 확인
export async function adminRoutes(app: FastifyInstance, deps: { keys: ApiKeyService }) {
  const { keys } = deps;
  const security = [{ AdminToken: [] }];

  app.addHook('onRequest', async (req, reply) => {
    const token = req.headers['x-admin-token'];
    if (typeof token !== 'string' || !safeEqual(token, config.api.adminToken)) {
      return reply.code(401).send({ error: 'UNAUTHORIZED', message: 'invalid admin token' });
    }
  });

  app.post<{ Body: { name: string; rateLimitPerMin?: number } }>(
    '/admin/keys',
    {
      schema: {
        tags: ['admin'],
        summary: '고객사 API Key 발급 (원본 키는 이 응답에서 한 번만 보여줌)',
        security,
        body: {
          type: 'object',
          required: ['name'],
          properties: {
            name: { type: 'string', minLength: 1, maxLength: 100, example: '고객사A' },
            rateLimitPerMin: { type: 'integer', minimum: 1, maximum: 100000 },
          },
        },
      },
    },
    async (req, reply) => {
      const { key, record } = await keys.create(
        req.body.name,
        req.body.rateLimitPerMin ?? config.api.defaultRateLimitPerMin,
      );
      return reply.code(201).send({ apiKey: key, ...record });
    },
  );

  app.get('/admin/keys', { schema: { tags: ['admin'], summary: 'API Key 목록', security } }, async () => ({
    keys: await keys.list(),
  }));

  app.delete<{ Params: { id: number } }>(
    '/admin/keys/:id',
    {
      schema: {
        tags: ['admin'],
        summary: 'API Key 폐기',
        security,
        params: { type: 'object', properties: { id: { type: 'integer' } }, required: ['id'] },
      },
    },
    async (req, reply) => {
      const ok = await keys.revoke(req.params.id);
      return ok ? reply.code(204).send() : reply.code(404).send({ error: 'NOT_FOUND' });
    },
  );

  app.get<{ Params: { id: number } }>(
    '/admin/keys/:id/usage',
    {
      schema: {
        tags: ['admin'],
        summary: '최근 7일 일별 호출 수',
        security,
        params: { type: 'object', properties: { id: { type: 'integer' } }, required: ['id'] },
      },
    },
    async (req) => ({ id: req.params.id, usage: await keys.usage(req.params.id) }),
  );
}
