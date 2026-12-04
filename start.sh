#!/usr/bin/env bash
# Start Avatar Studio for sandbox preview. Windows users: start-avatar-studio.bat.
cd "$(dirname "$0")" || exit 1

if [ -f /usr/local/lib/workshop-devguard.sh ]; then
    source /usr/local/lib/workshop-devguard.sh
    devguard_acquire "${APP_PORT:-3001}"
fi

PORT="${APP_PORT:-8788}" exec node server.js
