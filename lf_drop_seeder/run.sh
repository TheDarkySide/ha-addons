#!/usr/bin/env bash
set -euo pipefail

OPTIONS_FILE="/data/options.json"

if [ -f "$OPTIONS_FILE" ]; then
  export SEEDER_ID="$(node -e "console.log(JSON.parse(require('fs').readFileSync('$OPTIONS_FILE','utf8')).seeder_id || 'mvd-01-thinkcentre')")"
  export EDGE_URL="$(node -e "console.log(JSON.parse(require('fs').readFileSync('$OPTIONS_FILE','utf8')).edge_url || 'https://drop.lfnetwork.net')")"
  export PUBLIC_UPLOAD_URL="$(node -e "console.log(JSON.parse(require('fs').readFileSync('$OPTIONS_FILE','utf8')).public_upload_url || 'https://drop-seed.lfnetwork.net')")"
  export SHARED_SECRET="$(node -e "console.log(JSON.parse(require('fs').readFileSync('$OPTIONS_FILE','utf8')).shared_secret || '')")"
  export PORT="$(node -e "console.log(JSON.parse(require('fs').readFileSync('$OPTIONS_FILE','utf8')).port || 8790)")"
  export DATA_DIR="$(node -e "console.log(JSON.parse(require('fs').readFileSync('$OPTIONS_FILE','utf8')).data_dir || '/share/lf-drop')")"
  export STUN_SERVERS="$(node -e "console.log(JSON.parse(require('fs').readFileSync('$OPTIONS_FILE','utf8')).stun_servers || '')")"
  export TURN_URL="$(node -e "console.log(JSON.parse(require('fs').readFileSync('$OPTIONS_FILE','utf8')).turn_url || '')")"
  export TURN_USERNAME="$(node -e "console.log(JSON.parse(require('fs').readFileSync('$OPTIONS_FILE','utf8')).turn_username || '')")"
  export TURN_CREDENTIAL="$(node -e "console.log(JSON.parse(require('fs').readFileSync('$OPTIONS_FILE','utf8')).turn_credential || '')")"
  export ENABLE_HTTP_FALLBACK="$(node -e "console.log(String(JSON.parse(require('fs').readFileSync('$OPTIONS_FILE','utf8')).enable_http_fallback !== false))")"
  export ALLOWED_ORIGINS="$EDGE_URL"
fi

mkdir -p "$DATA_DIR"
exec node /app/apps/seeder/dist/index.js
