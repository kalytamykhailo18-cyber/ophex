#!/usr/bin/env bash
# Restauração do banco Ophex a partir de um dump do db-backup.sh (Fase 7 §5.6).
#
#   ./scripts/db-restore.sh <arquivo.dump> [DATABASE_URL_destino]
#
# Por segurança, a restauração SOBRESCREVE o banco de destino (pg_restore
# --clean --if-exists). Para evitar apagar o banco de produção por engano, o
# destino precisa ser informado explicitamente OU a variável RESTORE_CONFIRM=yes
# precisa estar definida para restaurar sobre o DATABASE_URL padrão.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

DUMP="${1:-}"
if [ -z "$DUMP" ] || [ ! -f "$DUMP" ]; then
  echo "[restore] ERRO: informe um arquivo de dump existente." >&2
  echo "uso: ./scripts/db-restore.sh <arquivo.dump> [DATABASE_URL_destino]" >&2
  exit 1
fi

TARGET="${2:-}"
if [ -z "$TARGET" ]; then
  if [ -z "${DATABASE_URL:-}" ] && [ -f .env ]; then
    DATABASE_URL="$(grep -E '^DATABASE_URL=' .env | head -1 | cut -d= -f2- | sed -e 's/^"//' -e 's/"$//' -e "s/^'//" -e "s/'$//")"
  fi
  TARGET="${DATABASE_URL:-}"
  if [ "${RESTORE_CONFIRM:-}" != "yes" ]; then
    echo "[restore] Recusado: restaurar sobre o banco padrão exige RESTORE_CONFIRM=yes" >&2
    echo "[restore] (ou passe um DATABASE_URL de destino explícito como 2º argumento)." >&2
    exit 2
  fi
fi
if [ -z "$TARGET" ]; then
  echo "[restore] ERRO: destino não resolvido." >&2
  exit 1
fi

echo "[restore] $(date -Is) restaurando $DUMP -> destino"
# --clean --if-exists: derruba e recria os objetos; --no-owner ignora dono.
#
# Espelha o db-backup.sh: usa pg_restore do host quando houver; senão, quando o
# Postgres roda em contêiner Docker (ophex_pg), executa pg_restore DENTRO do
# contêiner e injeta o dump pelo stdin (docker exec -i). Sem isto, a recuperação
# (metade do §12 "backup e recuperação") não rodava neste ambiente dockerizado.
PG_CONTAINER="${PG_CONTAINER:-ophex_pg}"
if command -v pg_restore >/dev/null 2>&1; then
  pg_restore --clean --if-exists --no-owner -d "$TARGET" "$DUMP"
elif command -v docker >/dev/null 2>&1 && docker ps --format '{{.Names}}' | grep -qx "$PG_CONTAINER"; then
  _rest="${TARGET#*://}"
  _creds="${_rest%%@*}"
  _hostdb="${_rest#*@}"
  PGUSER="${_creds%%:*}"
  PGPASS="${_creds#*:}"
  PGDB="${_hostdb##*/}"; PGDB="${PGDB%%\?*}"
  echo "[restore] host sem pg_restore; usando docker exec $PG_CONTAINER"
  docker exec -i -e PGPASSWORD="$PGPASS" "$PG_CONTAINER" \
    pg_restore --clean --if-exists --no-owner -U "$PGUSER" -d "$PGDB" < "$DUMP"
else
  echo "[restore] ERRO: pg_restore indisponível (nem no host, nem no contêiner '$PG_CONTAINER')." >&2
  exit 1
fi
echo "[restore] $(date -Is) concluído."
