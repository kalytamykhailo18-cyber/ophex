#!/usr/bin/env bash
# Backup automatizado do banco Ophex (Fase 7 §5.6).
#
# Gera um dump comprimido (formato custom do pg_dump) em backups/ e mantém os
# dumps dos últimos RETENTION_DAYS dias (padrão 14). Pensado para rodar em um
# agendador. Exemplo de crontab (diário às 03:15):
#
#   15 3 * * * cd /home/ophex && ./scripts/db-backup.sh >> backups/backup.log 2>&1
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
#
# Dois caminhos: (1) pg_dump no host (instalação tradicional); (2) quando o host
# NÃO tem pg_dump mas o Postgres roda em contêiner Docker (este ambiente:
# ophex_pg postgres:16-alpine), executa o pg_dump DENTRO do contêiner e transmite
# o dump para o arquivo no host. Sem o fallback, o backup falhava silenciosamente
# ("pg_dump: command not found") e nenhum backup regular era gerado.
PG_CONTAINER="${PG_CONTAINER:-ophex_pg}"
if command -v pg_dump >/dev/null 2>&1; then
  pg_dump "$DATABASE_URL" -Fc --no-owner -f "$OUT"
elif command -v docker >/dev/null 2>&1 && docker ps --format '{{.Names}}' | grep -qx "$PG_CONTAINER"; then
  # Extrai usuário/senha/banco da DATABASE_URL (postgres://user:pass@host:port/db?params).
  _rest="${DATABASE_URL#*://}"
  _creds="${_rest%%@*}"
  _hostdb="${_rest#*@}"
  PGUSER="${_creds%%:*}"
  PGPASS="${_creds#*:}"
  PGDB="${_hostdb##*/}"; PGDB="${PGDB%%\?*}"
  # Dentro do contêiner o banco é alcançado pelo socket/localhost local; o dump
  # vai para o stdout (-Fc sem -f) e é gravado no arquivo do host.
  echo "[backup] host sem pg_dump; usando docker exec $PG_CONTAINER"
  docker exec -e PGPASSWORD="$PGPASS" "$PG_CONTAINER" \
    pg_dump -U "$PGUSER" -d "$PGDB" -Fc --no-owner > "$OUT"
else
  echo "[backup] ERRO: pg_dump indisponível (nem no host, nem no contêiner '$PG_CONTAINER')." >&2
  rm -f "$OUT"
  exit 1
fi

SIZE="$(stat -c%s "$OUT" 2>/dev/null || echo 0)"
echo "[backup] $(date -Is) concluído: $OUT ($SIZE bytes)"

# Retenção: remove dumps mais antigos que RETENTION_DAYS.
find "$BACKUP_DIR" -name 'medflow-*.dump' -type f -mtime +"$RETENTION_DAYS" -print -delete \
  | sed 's/^/[backup] removido (retenção): /' || true

echo "[backup] $(date -Is) ok (retenção: ${RETENTION_DAYS}d)"
