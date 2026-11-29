// 로그에 비밀값이 남지 않도록 URL의 민감한 쿼리 파라미터를 가린다.
// (브라우저 WebSocket은 헤더를 못 붙여서 API Key가 ?apiKey= 로 들어온다)
const SENSITIVE = new Set(['apikey', 'api_key', 'token', 'key']);

export function redactUrl(url: string): string {
  const q = url.indexOf('?');
  if (q === -1) return url;
  const params = new URLSearchParams(url.slice(q + 1));
  let changed = false;
  for (const name of [...params.keys()]) {
    if (SENSITIVE.has(name.toLowerCase())) {
      const v = params.get(name) ?? '';
      // 앞부분 12자(식별용 prefix)만 남긴다 → 어떤 고객인지 추적은 가능, 키 자체는 노출 안 됨
      params.set(name, v.length > 12 ? `${v.slice(0, 12)}***` : '***');
      changed = true;
    }
  }
  return changed ? `${url.slice(0, q)}?${params.toString()}` : url;
}
