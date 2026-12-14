#!/bin/bash
set -e

echo "🚀 [Deploy] Pulling latest changes from main..."
git pull origin main

echo " [Deploy] Installing dependencies..."
npm install

echo "🔨 [Deploy] Building client bundle..."
npm run build

APP_NAME="medicalbilling"

if [ -z "${PORT:-}" ] && [ -f .env ]; then
  ENV_PORT=$(grep -E '^PORT=' .env | tail -n1 | cut -d'=' -f2 | tr -d '"' | tr -d "'" | tr -d '\r')
  if [ -n "${ENV_PORT}" ]; then
    export PORT="${ENV_PORT}"
  fi
fi
export PORT=${PORT:-5024}

echo "🔄 [Deploy] Reloading PM2 process on port ${PORT}..."
pm2 reload "${APP_NAME}" --update-env 2>/dev/null || pm2 start ecosystem.config.cjs --update-env

echo "⏳ [Deploy] Verifying server health..."
for i in {1..15}; do
  if curl -s "http://127.0.0.1:${PORT}/api/health" | grep -q '"ok":true'; then
    echo "✅ [Deploy] Server is live and healthy on port ${PORT}! No 502 Bad Gateway."
    exit 0
  fi
  sleep 1
done

echo "⚠️ [Deploy] Server took longer than expected to start. Please check 'pm2 logs ${APP_NAME}'."
exit 1
