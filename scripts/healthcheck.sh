#!/usr/bin/env bash
# 서비스 헬스체크 + 장애 시 텔레그램 알림 + (선택) 자동 재시작
# cron 예시: * * * * * /opt/infomax-realtime/scripts/healthcheck.sh >> /var/log/market-health.log 2>&1
set -uo pipefail

PROJECT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$PROJECT_DIR"
[ -f .env ] && set -a && . ./.env && set +a

AUTO_RESTART="${AUTO_RESTART:-1}"
STATE_DIR="${STATE_DIR:-/tmp/market-health}"
mkdir -p "$STATE_DIR"

log() { echo "[$(date '+%F %T')] $*"; }

notify() {
  local msg="$1"
  log "ALERT: $msg"
  if [ -n "${TELEGRAM_BOT_TOKEN:-}" ] && [ -n "${TELEGRAM_CHAT_ID:-}" ]; then
    curl -fsS -m 5 "https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage" \
      --data-urlencode "chat_id=${TELEGRAM_CHAT_ID}" \
      --data-urlencode "text=[market-data] $(hostname) ${msg}" >/dev/null || log "telegram send failed"
  fi
}

# 같은 장애로 1분마다 알림이 쏟아지지 않도록: 상태가 바뀔 때만 알림 (정상→장애, 장애→복구)
check() {
  local name="$1" cmd="$2" restart_svc="${3:-}"
  local state_file="$STATE_DIR/$name"
  if eval "$cmd" >/dev/null 2>&1; then
    if [ -f "$state_file" ]; then
      rm -f "$state_file"
      notify "✅ $name 복구됨"
    fi
    return 0
  fi
  if [ ! -f "$state_file" ]; then
    touch "$state_file"
    notify "🚨 $name 비정상"
  fi
  if [ "$AUTO_RESTART" = "1" ] && [ -n "$restart_svc" ]; then
    log "restarting $restart_svc"
    docker compose restart "$restart_svc" >/dev/null 2>&1 || log "restart failed: $restart_svc"
  fi
  return 1
}

FAILED=0
for svc in redis mysql collector aggregator api; do
  check "$svc" "[ \"\$(docker compose ps -q $svc | xargs -r docker inspect -f '{{.State.Running}}')\" = true ]" "$svc" || FAILED=1
done

# API가 떠 있어도 내부 의존성(Redis/MySQL)이 죽으면 503 → 별도 체크
check "api-health" "curl -fsS -m 3 http://localhost:3000/health" || FAILED=1

# 수집기는 프로세스가 살아 있어도 거래소 연결이 끊겨 있을 수 있다 → 컨테이너 내부 /health 확인
# (일시적인 거래소 점검일 수 있으니 자동 재시작은 하지 않고 알림만. 재연결은 수집기가 스스로 한다)
check "collector-source" "docker compose exec -T collector wget -qO- http://localhost:9101/health" || FAILED=1

[ "$FAILED" = 0 ] && log "all healthy"
exit "$FAILED"
