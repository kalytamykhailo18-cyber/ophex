#!/usr/bin/env bash
# Driver do "tick" do motor de automação (Fase 5/8). O endpoint
# /api/cron/automations enfileira o que venceu e processa a fila (lembretes,
# retornos, aniversários, sequências, campanhas) e expira as reservas de
# pré-pagamento não pagas (§14.3). O código do motor existe, mas só roda quando
# algo chama o endpoint periodicamente — este script é esse disparador, agendado
# no cron do sistema a cada minuto.
#
# - Lê o token do .env em tempo de execução (rotacionar o segredo não quebra o
#   cron, e o segredo não fica fixado no crontab).
# - flock impede sobreposição de ticks: um tick que passe de 1 min não é
#   disparado em paralelo pelo minuto seguinte (o motor é idempotente, mas sem
#   sobreposição evita trabalho duplicado e disputa de lock à toa).
# - Falha silenciosa no curl nunca "vaza" para o cron (sem e-mail de erro do
#   cron a cada minuto); o resultado vai para o log abaixo.
set -euo pipefail

APP_DIR="/home/ophex"
LOG="${APP_DIR}/automation-tick.log"
PORT="${PORT:-3100}"

# Token do .env (linha AUTOMATION_CRON_TOKEN=...), sem exportar o arquivo inteiro.
TOKEN="$(grep -E '^AUTOMATION_CRON_TOKEN=' "${APP_DIR}/.env" | head -1 | cut -d= -f2-)"
if [ -z "${TOKEN}" ]; then
  echo "$(date -Is) sem AUTOMATION_CRON_TOKEN no .env" >> "${LOG}"
  exit 0
fi

code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 55 \
  -H "x-cron-token: ${TOKEN}" \
  "http://localhost:${PORT}/api/cron/automations" || echo "000")"

# Mantém só as últimas ~500 linhas do log (não deixa crescer sem limite).
echo "$(date -Is) tick http=${code}" >> "${LOG}"
tail -n 500 "${LOG}" > "${LOG}.tmp" 2>/dev/null && mv "${LOG}.tmp" "${LOG}" || true
