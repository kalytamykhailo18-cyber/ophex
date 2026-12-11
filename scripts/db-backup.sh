#!/usr/bin/env bash
# Backup automatizado do banco Ophex (Fase 7 §5.6).
#
# Gera um dump comprimido (formato custom do pg_dump) em backups/ e mantém os
# dumps dos últimos RETENTION_DAYS dias (padrão 14). Pensado para rodar em um
# agendador. Exemplo de crontab (diário às 03:15):
#
#   15 3 * * * cd /home/medflow && ./scripts/db-backup.sh >> backups/backup.log 2>&1
#
# A connection string vem de DATABASE_URL (lida do ambiente ou do arquivo .env).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

# Carrega DATABASE_URL do .env se não estiver no ambiente.
if [ -z "${DATABASE_URL:-}" ]; then
  if [ -f .env ]; then
    DATABASE_URL="$(grep -E '^DATABASE_URL=' .env | head -1 | cut -d= -f2- | sed -e 's/^"//' -e 's/"$//' -e "s/^'//" -e "s/'$//")"
  fi
fi
if [ -z "${DATABASE_URL:-}" ]; then
  echo "[backup] ERRO: DATABASE_URL não definido." >&2
  exit 1
fi

RETENTION_DAYS="${RETENTION_DAYS:-14}"
BACKUP_DIR="${BACKUP_DIR:-$ROOT/backups}"
mkdir -p "$BACKUP_DIR"

TS="$(date +%Y%m%d-%H%M%S)"
OUT="$BACKUP_DIR/medflow-$TS.dump"

echo "[backup] $(date -Is) iniciando dump -> $OUT"
# -Fc: formato custom (comprimido, restaurável seletivamente); --no-owner para
# restaurar em qualquer papel. O dump inclui esquema + dados.
pg_dump "$DATABASE_URL" -Fc --no-owner -f "$OUT"

SIZE="$(stat -c%s "$OUT" 2>/dev/null || echo 0)"
echo "[backup] $(date -Is) concluído: $OUT ($SIZE bytes)"

# Retenção: remove dumps mais antigos que RETENTION_DAYS.
find "$BACKUP_DIR" -name 'medflow-*.dump' -type f -mtime +"$RETENTION_DAYS" -print -delete \
  | sed 's/^/[backup] removido (retenção): /' || true

echo "[backup] $(date -Is) ok (retenção: ${RETENTION_DAYS}d)"
