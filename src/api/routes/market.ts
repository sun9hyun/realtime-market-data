import type { FastifyInstance } from 'fastify';
import type { Pool, RowDataPacket } from 'mysql2/promise';
import type { Redis } from 'ioredis';
import { rowToCandle } from '../../aggregator/repository.js';
import { INTERVALS, rollup, type Interval } from '../../lib/rollup.js';
import { RedisKeys } from '../../lib/types.js';

const priceSchema = {
  type: 'object',
  properties: {
    symbol: { type: 'string', example: 'KRW-BTC' },
    price: { type: 'number' },
    ts: { type: 'integer', description: '체결 시각 (epoch ms)' },
    source: { type: 'string' },
  },
} as const;

const candleSchema = {
  type: 'object',
  properties: {
    time: { type: 'string', format: 'date-time' },
    openTime: { type: 'integer' },
    open: { type: 'number' },
    high: { type: 'number' },
    low: { type: 'number' },
    close: { type: 'number' },
    volume: { type: 'number' },
    tradeCount: { type: 'integer' },
  },
} as const;

const errorSchema = {
  type: 'object',
  properties: { error: { type: 'string' }, message: { type: 'string' } },
} as const;

export async function marketRoutes(app: FastifyInstance, deps: { redis: Redis; pool: Pool }) {
  const { redis, pool } = deps;
  const security = [{ ApiKeyAuth: [] }];

  app.get(
    '/v1/symbols',
    {
      schema: {
        tags: ['market'],
        summary: '제공 중인 종목 목록',
        security,
        response: { 200: { type: 'object', properties: { symbols: { type: 'array', items: { type: 'string' } } } } },
      },
    },
    async () => {
      const symbols = await redis.smembers(RedisKeys.symbolSet);
      return { symbols: symbols.sort() };
    },
  );

  app.get<{ Params: { symbol: string } }>(
    '/v1/prices/:symbol',
    {
      schema: {
        tags: ['market'],
        summary: '종목 현재가 (Redis 캐시에서 조회)',
        security,
        params: { type: 'object', properties: { symbol: { type: 'string' } }, required: ['symbol'] },
        response: { 200: priceSchema, 404: errorSchema },
      },
    },
    async (req, reply) => {
      const h = await redis.hgetall(RedisKeys.lastPrice(req.params.symbol));
      if (!h.symbol) return reply.code(404).send({ error: 'NOT_FOUND', message: 'unknown symbol' });
      return { symbol: h.symbol, price: Number(h.price), ts: Number(h.ts), source: h.source };
    },
  );

  app.get<{ Querystring: { symbol: string; interval?: Interval; to?: number; limit?: number } }>(
    '/v1/candles',
    {
      schema: {
        tags: ['market'],
        summary: '캔들(봉) 조회 — 1분봉 저장, 상위 봉은 조회 시 합산',
        security,
        querystring: {
          type: 'object',
          required: ['symbol'],
          properties: {
            symbol: { type: 'string', example: 'KRW-BTC' },
            interval: { type: 'string', enum: Object.keys(INTERVALS), default: '1m' },
            to: { type: 'integer', description: '이 시각(epoch ms)까지. 기본값: 현재' },
            limit: { type: 'integer', minimum: 1, maximum: 500, default: 200 },
          },
        },
        response: {
          200: {
            type: 'object',
            properties: {
              symbol: { type: 'string' },
              interval: { type: 'string' },
              candles: { type: 'array', items: candleSchema },
            },
          },
        },
      },
    },
    async (req) => {
      const { symbol, interval = '1m', limit = 200 } = req.query;
      const to = req.query.to ?? Date.now();
      const minutes = INTERVALS[interval];
      const bucketMs = minutes * 60_000;
      // 상위 봉이 중간에 잘리지 않도록 시작 시각을 봉 경계에 맞춘다
      const from = Math.floor(to / bucketMs) * bucketMs - (limit - 1) * bucketMs;

      const [rows] = await pool.execute<RowDataPacket[]>(
        `SELECT * FROM candles_1m
         WHERE symbol = ? AND open_time >= ? AND open_time <= ?
         ORDER BY open_time ASC`,
        [symbol, from, to],
      );
      const candles = rollup(rows.map((r) => rowToCandle(r as never)), minutes).slice(-limit);
      return {
        symbol,
        interval,
        candles: candles.map((c) => ({ ...c, time: new Date(c.openTime).toISOString() })),
      };
    },
  );
}
