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
pg_restore --clean --if-exists --no-owner -d "$TARGET" "$DUMP"
echo "[restore] $(date -Is) concluído."
