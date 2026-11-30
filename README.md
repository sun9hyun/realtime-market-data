# Realtime Market Data Platform

실시간 시세를 **수집 → 가공 → 배포**하고, 외부 고객사에 **API Key 기반 REST / WebSocket API**로 제공하는 백엔드 플랫폼입니다.
수집 소스가 끊기거나 DB가 죽어도 **데이터를 잃지 않고 스스로 복구**하는 것을 목표로 설계했습니다.

- **Stack**: TypeScript (Node.js 22), Fastify, Redis (Streams · Pub/Sub), MySQL 8, Docker Compose, Prometheus, Grafana
- **Source**: 업비트 실시간 체결 WebSocket (+ 로컬 개발·부하 테스트용 시뮬레이터)

---

## 데모 화면

![실시간 시세 데모 화면 - 1분봉 캔들 차트와 종목별 실시간 시세 표](docs/images/demo.png)

`http://localhost:3000` 데모 페이지입니다. 과거 봉은 REST `/v1/candles`로 불러오고, 이후 체결은 WebSocket `/v1/stream`으로 받아 마지막 봉과 시세 표에 실시간으로 반영합니다.
위 화면은 로컬에서 시뮬레이터 소스(`COLLECTOR_SOURCE=simulator`)로 실행해 캡처했기 때문에 가격은 실제 시세가 아닙니다.

---

## 아키텍처

```
 ┌──────────────┐    ┌───────────────┐
 │ Upbit WS     │    │ Simulator     │   ← MarketSource 인터페이스 (소스 추가 시 이것만 구현)
 └──────┬───────┘    └──────┬────────┘
        └─────────┬─────────┘
          ┌───────▼────────┐  · 재연결 (지수 백오프 + 지터) · 하트비트 · REST 백필
          │   Collector    │  · 체결번호 기반 중복 제거 · 20ms 마이크로 배칭
          └───────┬────────┘
     ┌────────────┼──────────────────────────┐
     │ XADD       │ PUBLISH                  │ HSET
┌────▼─────────┐ ┌▼───────────────┐  ┌───────▼────────┐
│ Redis Stream │ │ Redis Pub/Sub  │  │ 현재가 캐시     │
│ (유실 없이)    │ │ (지연 최소)      │  │ last:{symbol}  │
└────┬─────────┘ └┬───────────────┘  └───────┬────────┘
     │ XREADGROUP │ SUBSCRIBE                │
┌────▼─────────┐ ┌▼────────────────────────────▼──┐
│  Aggregator  │ │            API (Fastify)        │
│ 틱 → 1분봉     │ │ REST /v1/*   WS /v1/stream      │
│ DB 반영 후 ACK │ │ API Key 인증 · Rate Limit · 사용량 │
└────┬─────────┘ └┬────────────────────────────────┘
┌────▼──────┐     │
│  MySQL    │◄────┘ 캔들 조회 (5m/15m/60m은 조회 시 합산)
└───────────┘

Prometheus ← /metrics (collector :9101, aggregator :9102, api :9103 — 모두 내부 전용) → Grafana
```

| 프로세스 | 역할 | 코드 |
|---|---|---|
| collector | 거래소 연결, 정규화, 중복 제거, Redis 발행 | `src/collector` |
| aggregator | Stream 소비, 1분봉 집계, MySQL upsert | `src/aggregator` |
| api | 고객사 REST/WS API, 인증, Rate Limit, 운영자 API | `src/api` |

세 프로세스는 같은 Docker 이미지를 쓰고 실행 명령만 다릅니다. **각각 독립적으로 죽고 재시작**할 수 있습니다.

---

## 실행

### Docker Compose (서버 배포)

```bash
cp .env.example .env          # 비밀번호, ADMIN_TOKEN 수정
docker compose up -d --build
docker compose ps

# 고객사 API Key 발급
curl -X POST localhost:3000/admin/keys \
  -H "X-Admin-Token: $ADMIN_TOKEN" -H "Content-Type: application/json" \
  -d '{"name":"고객사A","rateLimitPerMin":300}'
```

- 데모 페이지: http://localhost:3000 (API Key 입력 후 실시간 캔들 차트와 시세 표 확인. 과거 봉은 REST, 이후 체결은 WebSocket으로 마지막 봉에 반영)
- API 문서 (Swagger): http://localhost:3000/docs
- Grafana: http://localhost:3001 (서버에서는 `ssh -L 3001:localhost:3001 user@server`로 접속)

### 로컬 개발

```bash
npm install
# Redis, MySQL 실행 후 sql/init.sql 적용
COLLECTOR_SOURCE=simulator LOG_PRETTY=1 npm run dev:collector
LOG_PRETTY=1 npm run dev:aggregator
LOG_PRETTY=1 npm run dev:api
npm test
```

---

## API

모든 `/v1` 요청에 `X-API-Key` 헤더가 필요합니다. 응답 헤더로 `X-RateLimit-Limit / Remaining / Reset`을 내려주고, 한도를 넘으면 `429` + `Retry-After`를 반환합니다.

| Method | Path | 설명 |
|---|---|---|
| GET | `/v1/symbols` | 제공 종목 목록 |
| GET | `/v1/prices/:symbol` | 현재가 (Redis 캐시, DB 조회 없음) |
| GET | `/v1/candles?symbol=KRW-BTC&interval=5m&limit=200` | 캔들 (1m/5m/15m/60m) |
| WS | `/v1/stream?apiKey=...&symbols=KRW-BTC,KRW-ETH` | 실시간 체결 스트림 |
| GET | `/health` | Redis/MySQL 연결 상태 (인증 없음) |
| POST/GET/DELETE | `/admin/keys`, `/admin/keys/:id/usage` | 운영자용 키 발급·폐기·사용량 (`X-Admin-Token`) |

**WebSocket 프로토콜**

```jsonc
// client → server
{"op": "subscribe",   "symbols": ["KRW-SOL"]}
{"op": "unsubscribe", "symbols": ["KRW-BTC"]}
// server → client
{"type": "subscribed", "symbols": ["KRW-ETH", "KRW-SOL"]}
{"type": "ticks", "data": [{"symbol":"KRW-ETH","price":5000000,"volume":0.12,"side":"BID","ts":1764...}]}
```

---

## 설계 결정

**1. Redis Stream과 Pub/Sub을 용도별로 나눴습니다**
- 집계는 틱이 하나라도 빠지면 거래량·고저가가 틀어지므로 **Stream + Consumer Group**(at-least-once)으로 처리합니다.
- 실시간 배포는 늦게 도착한 데이터보다 최신 데이터가 중요하므로 **Pub/Sub**(at-most-once, 저지연)으로 처리합니다.

**2. DB에 반영한 다음에 ACK합니다**
Aggregator는 `읽기 → 집계 → MySQL upsert → XACK` 순서로 처리합니다. 중간에 죽으면 ACK되지 않은 메시지가 pending 목록에 남고, 재시작할 때 그것부터 다시 처리합니다. DB가 죽어 있는 동안에는 새 메시지를 읽지 않아서 데이터가 Redis Stream에 안전하게 쌓입니다(백프레셔).

**3. 수집기는 스스로 복구합니다**
- 재연결할 때 지수 백오프에 지터를 더해서, 거래소 장애 후 재연결 요청이 한꺼번에 몰리지 않게 했습니다.
- 60초 동안 아무 메시지가 없으면 half-open(죽었는데 끊긴 줄 모르는) 연결로 보고 강제로 재연결합니다.
- 재연결 후에는 끊겨 있던 구간을 REST로 **백필**하고, 실시간 데이터와 겹치는 부분은 체결번호로 **중복 제거**합니다.

**4. 틱마다 Redis 왕복하지 않습니다**
20ms 동안 들어온 틱을 모아서 pipeline 한 번으로 보냅니다(마이크로 배칭). 체결이 몰리는 구간에도 Redis 왕복 횟수가 일정하게 유지됩니다.

**5. 느린 클라이언트로부터 서버를 보호합니다**
WebSocket 송신 버퍼가 일정 크기를 넘으면 그 클라이언트에 보낼 메시지는 버리고, 계속 밀리면 `1013`으로 연결을 끊습니다. 느린 고객사 하나 때문에 서버 메모리가 터져서 전체 고객이 영향받는 일을 막습니다.

**6. 고객사 API 보안과 운영**
- DB에는 API Key의 SHA-256 해시만 저장합니다. 원본 키는 발급할 때 한 번만 보여줍니다.
- Rate Limit과 일별 사용량을 Redis에서 집계해서, API 서버를 여러 대로 늘려도 한도가 공유됩니다.

**7. DB에는 1분봉만 저장합니다**
5분·15분·60분봉은 조회할 때 1분봉을 합산합니다. 저장 구조와 집계 로직이 단순해지고, 봉 종류를 추가해도 데이터를 다시 만들 필요가 없습니다.

---

## 장애 테스트

시뮬레이터(심볼 4개 × 초당 20틱) 환경에서 실행한 결과입니다. 검증 기준은 **Redis Stream의 전체 틱 수와 DB 1분봉의 `trade_count` 합계가 같은지**입니다.

| 시나리오 | 결과 |
|---|---|
| Aggregator를 `kill -9`로 강제 종료 (미처리 408건이 쌓인 상태) → 재시작 | 틱 9,384건 = trade_count 합계 9,384 ✅ 유실·중복 없음 |
| 수집 중에 MySQL 중단 (약 12초) → 재기동 | `/health`가 `degraded` 표시, `aggregator_db_errors_total` 증가, 복구 후 10,568건 = 10,568 ✅ |
| 잘못된 API Key로 WebSocket 연결 | 업그레이드 전에 `401`로 거절 ✅ |
| Rate Limit 5회/분 키로 연속 호출 | 6번째 요청에 `429` ✅ |

---

## 운영

- `scripts/healthcheck.sh`: 매분 실행합니다. 컨테이너 상태, `/health`, 수집기의 거래소 연결을 확인하고, **상태가 바뀔 때만** 텔레그램으로 알립니다(알림 폭주 방지). 죽은 컨테이너는 자동으로 재시작합니다.
- `scripts/backup-mysql.sh`: `--single-transaction`으로 서비스를 멈추지 않고 백업합니다. 덤프 결과를 검증하고, 7일이 지난 백업은 삭제합니다.
- `scripts/crontab.example`: 헬스체크, 백업, 90일 지난 데이터 정리 스케줄입니다.
- `monitoring/prometheus/alerts.yml`: 소스 연결 끊김, 수신 0건, 집계 지연, 지연 p99, 5xx 비율에 대한 알림 규칙입니다.

**주요 지표 (Grafana 쿼리)**

```promql
sum(rate(collector_ticks_received_total[1m])) by (symbol)                    # 초당 수신 틱
histogram_quantile(0.99, sum(rate(collector_tick_lag_ms_bucket[1m])) by (le))  # 수신 지연 p99
histogram_quantile(0.99, sum(rate(api_ws_end_to_end_lag_ms_bucket[1m])) by (le)) # 체결→고객 송신 p99
aggregator_pending_messages                                                   # 집계 밀림
api_ws_clients                                                                # 동시 접속
sum(rate(api_http_requests_total{status=~"5.."}[5m]))                         # API 에러
```

---

## 보안

공개 저장소 기준으로 점검하고 반영한 내용입니다.

- **비밀값은 저장소에 없습니다.** 비밀번호와 토큰은 `.env`로만 주입하고 `.env`는 `.gitignore`에 들어 있습니다. `.env.example`의 값은 모두 `change-me` 견본입니다.
- **API Key는 해시로만 저장하고 로그에서도 가립니다.** WebSocket은 키가 URL 쿼리로 들어오므로, 요청 로그에는 앞 12자(식별용)만 남깁니다.
- **외부에 열리는 포트는 API(3000) 하나입니다.** Redis·MySQL은 Docker 내부 네트워크에만 있고, Prometheus·Grafana는 `127.0.0.1`에만 열립니다. 각 서비스의 `/metrics`도 내부 포트로만 제공합니다.
- **남용 방지:** 키별 Rate Limit, 키당 WebSocket 동시 연결 수 제한(기본 5), 클라이언트 메시지 크기 제한(4KB), 운영자 토큰 비교는 timing-safe 비교를 씁니다.
- **에러 응답에 내부 정보를 싣지 않습니다.** 5xx 응답은 일반 메시지만 내려주고 상세 내용은 서버 로그에만 남깁니다.
- 컨테이너는 root가 아닌 `node` 사용자로 실행합니다.

**배포 전 체크리스트**

- [ ] `.env`의 `ADMIN_TOKEN`을 `openssl rand -hex 32` 값으로 변경 (기본값이면 API 시작 시 경고 로그가 남습니다)
- [ ] `MYSQL_ROOT_PASSWORD`, `MYSQL_PASSWORD`, `GRAFANA_PASSWORD` 변경
- [ ] 데모용 API Key는 Rate Limit을 낮게 발급하고, 끝나면 `DELETE /admin/keys/:id`로 폐기
- [ ] 외부 공개 시 nginx 등으로 HTTPS 적용 (그 경우에만 `TRUST_PROXY=true`)

---

## 알려진 한계와 개선 계획

- [ ] **DB 반영과 ACK 사이에 죽는 경우**: 그 배치가 다시 처리되면서 해당 분봉의 거래량이 중복 집계될 수 있습니다. 분봉마다 마지막으로 반영한 Stream ID를 함께 저장하면 멱등하게 만들 수 있습니다.
- [ ] **수집기가 한 대뿐입니다(단일 장애점)**: 두 대를 띄우고 Redis 락으로 리더를 선출하는 방식(active-standby)을 검토 중입니다.
- [ ] **WebSocket 재접속 시 빈 구간**: Pub/Sub 특성상 끊겨 있던 동안의 데이터는 받지 못합니다. 구독할 때 현재가 스냅샷을 먼저 보내도록 개선할 예정입니다.
- [ ] **Rate Limit이 고정 윈도 방식**이라 분이 바뀌는 경계에서 순간적으로 한도의 2배까지 허용됩니다. 슬라이딩 윈도(Redis sorted set)로 바꿀 수 있습니다.
- [ ] 한국투자증권 Open API로 **국내 주식** 체결 데이터 연동 (장 운영시간, 동시호가, 휴장일 처리 포함)
- [ ] k6로 WebSocket 동시접속 **부하 테스트** 후 병목 개선 (전후 수치 기록)
- [ ] Next.js 대시보드 (실시간 차트, 고객사 사용량 화면)
- [ ] Grafana 대시보드 JSON 프로비저닝, Alertmanager로 Slack/Telegram 연동
- [ ] GitHub Actions CI (테스트, 이미지 빌드)
