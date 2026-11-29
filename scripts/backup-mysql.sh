#!/usr/bin/env bash
# MySQL 백업 (gzip) + 오래된 백업 정리
# cron 예시: 30 3 * * * /opt/infomax-realtime/scripts/backup-mysql.sh >> /var/log/market-backup.log 2>&1
set -euo pipefail

PROJECT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$PROJECT_DIR"
set -a && . ./.env && set +a

BACKUP_DIR="${BACKUP_DIR:-$PROJECT_DIR/backups}"
RETENTION_DAYS="${RETENTION_DAYS:-7}"
TS="$(date +%Y%m%d_%H%M%S)"
OUT="$BACKUP_DIR/${MYSQL_DATABASE}_${TS}.sql.gz"

mkdir -p "$BACKUP_DIR"
echo "[$(date '+%F %T')] backup start → $OUT"

# --single-transaction: 테이블 잠금 없이 일관된 스냅샷 (서비스 중단 없이 백업)
docker compose exec -T mysql sh -c \
  'exec mysqldump --single-transaction --quick --no-tablespaces -u"$MYSQL_USER" -p"$MYSQL_PASSWORD" "$MYSQL_DATABASE"' \
  | gzip > "$OUT.tmp"

# 덤프가 비어 있으면 실패로 간주 (빈 파일로 기존 백업을 대체하지 않도록)
if [ ! -s "$OUT.tmp" ] || ! gzip -t "$OUT.tmp"; then
  rm -f "$OUT.tmp"
  echo "backup FAILED" >&2
  exit 1
fi
mv "$OUT.tmp" "$OUT"

find "$BACKUP_DIR" -name "*.sql.gz" -mtime +"$RETENTION_DAYS" -print -delete
echo "[$(date '+%F %T')] backup done ($(du -h "$OUT" | cut -f1))"
