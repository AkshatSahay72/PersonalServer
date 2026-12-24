#!/usr/bin/env bash
# Independent local failsafe watchdog for PersonalServer nodes.
# Checks core local services and restarts any missing component via start.sh.

BASE_DIR="$(cd "$(dirname "$0")/.." && pwd)"
export PATH="$HOME/.local/bin:$PATH"

needs_start=false

if ! pgrep -f "[s]ervices/node-api/app.py" >/dev/null 2>&1; then
    needs_start=true
fi
if ! pgrep -f "[c]ontroller/controller.py" >/dev/null 2>&1; then
    needs_start=true
fi
if ! pgrep -f "[r]outer/app_router.py" >/dev/null 2>&1; then
    needs_start=true
fi
if [ -f "$BASE_DIR/config/secrets/cloudflared.token" ] && command -v cloudflared >/dev/null 2>&1; then
    if ! pgrep -x cloudflared >/dev/null 2>&1; then
        needs_start=true
    fi
fi
if [ -d "/data/data/com.termux" ] && command -v sshd >/dev/null 2>&1; then
    if ! pgrep -x sshd >/dev/null 2>&1; then
        sshd >/dev/null 2>&1 || true
    fi
fi

if [ "$needs_start" = true ]; then
    echo "[$(date -u +%Y-%m-%dT%H:%M:%SZ)] failsafe_watchdog: restarting missing services" >> "$BASE_DIR/logs/watchdog.log"
    bash "$BASE_DIR/scripts/start.sh" >> "$BASE_DIR/logs/watchdog.log" 2>&1
fi
