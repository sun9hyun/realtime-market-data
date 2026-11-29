import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Redis } from 'ioredis';
import type { Pool, ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { RedisKeys } from '../lib/types.js';

export interface ApiKeyRecord {
  id: number;
  name: string;
  prefix: string;
  rateLimitPerMin: number;
}

interface ApiKeyRow extends RowDataPacket {
  id: number;
  name: string;
  prefix: string;
  rate_limit_per_min: number;
}

export function hashKey(rawKey: string): string {
  return createHash('sha256').update(rawKey).digest('hex');
}

export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

const CACHE_TTL_MS = 60_000;

/**
 * API Key 관리
 * - DB에는 원본 키가 아닌 SHA-256 해시만 저장 (DB가 유출돼도 키는 안전)
 * - 매 요청마다 DB를 조회하지 않도록 60초 메모리 캐시
 */
export class ApiKeyService {
  private readonly cache = new Map<string, { record: ApiKeyRecord | null; expiresAt: number }>();

  constructor(
    private readonly pool: Pool,
    private readonly redis: Redis,
  ) {}

  async create(name: string, rateLimitPerMin: number): Promise<{ key: string; record: ApiKeyRecord }> {
    const key = `imx_${randomBytes(24).toString('hex')}`;
    const prefix = key.slice(0, 12);
    const [res] = await this.pool.execute<ResultSetHeader>(
      'INSERT INTO api_keys (name, key_hash, prefix, rate_limit_per_min) VALUES (?, ?, ?, ?)',
      [name, hashKey(key), prefix, rateLimitPerMin],
    );
    return { key, record: { id: res.insertId, name, prefix, rateLimitPerMin } };
  }

  async list() {
    const [rows] = await this.pool.query<RowDataPacket[]>(
      'SELECT id, name, prefix, rate_limit_per_min, created_at, revoked_at FROM api_keys ORDER BY id',
    );
    return rows;
  }

  async revoke(id: number): Promise<boolean> {
    const [res] = await this.pool.execute<ResultSetHeader>(
      'UPDATE api_keys SET revoked_at = NOW() WHERE id = ? AND revoked_at IS NULL',
      [id],
    );
    this.cache.clear();
    return res.affectedRows > 0;
  }

  async verify(rawKey: string | undefined): Promise<ApiKeyRecord | null> {
    if (!rawKey || !rawKey.startsWith('imx_')) return null;
    const h = hashKey(rawKey);
    const cached = this.cache.get(h);
    if (cached && cached.expiresAt > Date.now()) return cached.record;

    const [rows] = await this.pool.execute<ApiKeyRow[]>(
      'SELECT id, name, prefix, rate_limit_per_min FROM api_keys WHERE key_hash = ? AND revoked_at IS NULL',
      [h],
    );
    const row = rows[0];
    const record = row
      ? { id: row.id, name: row.name, prefix: row.prefix, rateLimitPerMin: row.rate_limit_per_min }
      : null;
    this.cache.set(h, { record, expiresAt: Date.now() + CACHE_TTL_MS });
    return record;
  }

  /**
   * 고정 윈도(1분) Rate Limit + 일별 사용량 집계를 Redis 왕복 1번으로 처리.
   * 여러 API 서버 인스턴스가 떠 있어도 Redis에서 카운트하므로 한도가 공유된다.
   */
  async consume(record: ApiKeyRecord, now = Date.now()) {
    const minute = Math.floor(now / 60_000);
    const day = new Date(now).toISOString().slice(0, 10).replaceAll('-', '');
    const rlKey = RedisKeys.rateLimit(record.id, minute);
    const usageKey = RedisKeys.usage(record.id, day);
    const results = await this.redis
      .multi()
      .incr(rlKey)
      .expire(rlKey, 70)
      .incr(usageKey)
      .expire(usageKey, 60 * 60 * 24 * 40)
      .exec();
    const count = Number(results?.[0]?.[1] ?? 0);
    return {
      allowed: count <= record.rateLimitPerMin,
      limit: record.rateLimitPerMin,
      remaining: Math.max(0, record.rateLimitPerMin - count),
      resetAt: (minute + 1) * 60, // epoch seconds
    };
  }

  async usage(id: number, days = 7) {
    const keys: string[] = [];
    const labels: string[] = [];
    for (let i = 0; i < days; i++) {
      const d = new Date(Date.now() - i * 86_400_000).toISOString().slice(0, 10).replaceAll('-', '');
      labels.push(d);
      keys.push(RedisKeys.usage(id, d));
    }
    const values = await this.redis.mget(...keys);
    return labels.map((date, i) => ({ date, requests: Number(values[i] ?? 0) }));
  }
}
