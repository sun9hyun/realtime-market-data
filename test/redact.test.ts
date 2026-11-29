import { describe, expect, it } from 'vitest';
import { redactUrl } from '../src/api/redact.js';

describe('redactUrl', () => {
  it('쿼리의 API Key는 앞 12자만 남기고 가린다', () => {
    const url = '/v1/stream?apiKey=imx_efd3f32dc30df1b217a1a78a4fe712efacf851bd1cb85128&symbols=KRW-BTC';
    const out = redactUrl(url);
    expect(out).toContain('apiKey=imx_efd3f32d***');
    expect(out).not.toContain('1bd1cb85128');
    expect(out).toContain('symbols=KRW-BTC');
  });

  it('민감한 파라미터가 없으면 그대로 둔다', () => {
    expect(redactUrl('/v1/candles?symbol=KRW-BTC&limit=10')).toBe('/v1/candles?symbol=KRW-BTC&limit=10');
    expect(redactUrl('/health')).toBe('/health');
  });

  it('짧은 값은 통째로 가린다', () => {
    expect(redactUrl('/x?token=abc')).toBe('/x?token=***');
  });
});
