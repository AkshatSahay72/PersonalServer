#!/usr/bin/env bash
# Independent per-service failsafe watchdog for PersonalServer nodes.
# Checks dependencies in order, restarts ONLY what failed continuously
# (short anti-stampede cooldown, no 10-minute lockout), prevents duplicate
# cloudflared/controller processes, rotates logs (5 MB x 3), and records
# runtime/last_repair.json.

set -u

BASE_DIR="$(cd "$(dirname "$0")/.." && pwd)"
RUNTIME_DIR="$BASE_DIR/runtime"
LOGS_DIR="$BASE_DIR/logs"
LOG_FILE="$LOGS_DIR/watchdog.log"
STATE_FILE="$RUNTIME_DIR/watchdog_state.env"
REPAIR_JSON="$RUNTIME_DIR/last_repair.json"
RETRY_COOLDOWN_SEC=15

export PATH="$HOME/.local/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:$PATH"
mkdir -p "$RUNTIME_DIR" "$LOGS_DIR"

PYTHON_BIN="python3"
command -v python3 >/dev/null 2>&1 || PYTHON_BIN="python"

IS_TERMUX=false
[ -d "/data/data/com.termux" ] && IS_TERMUX=true

# Lock to prevent overlapping watchdog runs
LOCK_DIR="$RUNTIME_DIR/.watchdog.lock"
if ! mkdir "$LOCK_DIR" 2>/dev/null; then
    if [ -f "$LOCK_DIR/pid" ]; then
        lpid=$(cat "$LOCK_DIR/pid" 2>/dev/null || echo "")
        if [ -n "$lpid" ] && kill -0 "$lpid" 2>/dev/null; then
            exit 0
        fi
    fi
    rm -rf "$LOCK_DIR"
    mkdir "$LOCK_DIR" 2>/dev/null || exit 0
fi
echo "$$" > "$LOCK_DIR/pid"
trap 'rm -rf "$LOCK_DIR"' EXIT

rotate_log() {
    local f="$1"
    local max_bytes=5242880
    if [ -f "$f" ]; then
        local sz
        sz=$(wc -c < "$f" 2>/dev/null || echo 0)
        if [ "$sz" -ge "$max_bytes" ]; then
            [ -f "$f.3" ] && rm -f "$f.3"
            [ -f "$f.2" ] && mv -f "$f.2" "$f.3"
            [ -f "$f.1" ] && mv -f "$f.1" "$f.2"
            mv -f "$f" "$f.1"
        fi
    fi
}

rotate_log "$LOG_FILE"
rotate_log "$LOGS_DIR/node-api.log"
rotate_log "$LOGS_DIR/node-worker.log"
rotate_log "$LOGS_DIR/cloudflared.log"
rotate_log "$LOGS_DIR/app_router.log"
rotate_log "$LOGS_DIR/controller.log"

log_msg() {
    echo "[$(date -u +%Y-%m-%dT%H:%M:%SZ)] $*" >> "$LOG_FILE"
}

record_repair() {
    local svc="$1"
    local action="$2"
    local result="$3"
    local detail="${4:-}"
    "$PYTHON_BIN" - "$REPAIR_JSON" "$svc" "$action" "$result" "$detail" <<'PYEOF' 2>/dev/null || true
import json, sys, datetime, os
path, svc, action, result, detail = sys.argv[1:6]
data = {
    "timestamp": datetime.datetime.now(datetime.timezone.utc).isoformat(),
    "service": svc,
    "action": action,
    "result": result,
    "detail": detail,
}
tmp = path + ".tmp"
with open(tmp, "w", encoding="utf-8") as f:
    json.dump(data, f, indent=2)
os.replace(tmp, path)
PYEOF
}

get_state_val() {
    local key="$1"
    [ -f "$STATE_FILE" ] || { echo "0"; return; }
    grep -E "^${key}=" "$STATE_FILE" 2>/dev/null | tail -n 1 | cut -d= -f2 || echo "0"
}

set_state_val() {
    local key="$1"
    local val="$2"
    touch "$STATE_FILE"
    if grep -qE "^${key}=" "$STATE_FILE" 2>/dev/null; then
        grep -vE "^${key}=" "$STATE_FILE" > "$STATE_FILE.tmp" || true
        mv -f "$STATE_FILE.tmp" "$STATE_FILE"
    fi
    echo "${key}=${val}" >> "$STATE_FILE"
}

# Always keep retrying with a short anti-stampede cooldown (no 10-min lockout)
can_retry() {
    local svc="$1"
    local now last
    now=$(date +%s)
    last=$(get_state_val "${svc}_last")
    [ -z "$last" ] && last=0
    if [ $((now - last)) -lt "$RETRY_COOLDOWN_SEC" ]; then
        return 1
    fi
    return 0
}

mark_ok() {
    local svc="$1"
    local fails
    fails=$(get_state_val "${svc}_fails")
    if [ "${fails:-0}" -gt 0 ]; then
        set_state_val "${svc}_fails" "0"
        record_repair "$svc" "health_check" "recovered" "Service healthy again"
        log_msg "RECOVERED: $svc is healthy again"
    fi
}

mark_attempt() {
    local svc="$1"
    local ok="$2"
    local detail="${3:-}"
    local now fails
    now=$(date +%s)
    fails=$(get_state_val "${svc}_fails")
    [ -z "$fails" ] && fails=0
    set_state_val "${svc}_last" "$now"
    if [ "$ok" = "true" ]; then
        set_state_val "${svc}_fails" "0"
        record_repair "$svc" "restart" "ok" "$detail"
        log_msg "REPAIRED: $svc restarted ($detail)"
    else
        fails=$((fails + 1))
        set_state_val "${svc}_fails" "$fails"
        record_repair "$svc" "restart" "failed" "$detail (attempt $fails)"
        log_msg "FAILED: $svc restart failed (attempt $fails): $detail"
    fi
}

check_port() {
    local port="$1"
    "$PYTHON_BIN" -c "import socket,sys; s=socket.socket(); s.settimeout(1.5); rc=s.connect_ex(('127.0.0.1',$port)); s.close(); sys.exit(0 if rc==0 else 1)" 2>/dev/null
}

wait_for_port() {
    local port="$1"
    local tries="$2"
    local i=0
    while [ "$i" -lt "$tries" ]; do
        if check_port "$port"; then
            return 0
        fi
        sleep 1
        i=$((i + 1))
    done
    return 1
}

# 1. Dependency: Tailscale (Linux non-Termux)
if [ "$IS_TERMUX" = false ] && command -v tailscale >/dev/null 2>&1; then
    if ! tailscale status >/dev/null 2>&1; then
        log_msg "WARN: tailscale appears down"
        record_repair "tailscale" "check" "down" "Tailscale status non-zero"
    fi
fi

# 2. Dependency: Loopback volume /mnt/ps-docker (Linux HDD host)
if [ "$IS_TERMUX" = false ] && [ -f "/mnt/DATA/personalserver-docker.img" ]; then
    if ! mountpoint -q /mnt/ps-docker 2>/dev/null; then
        log_msg "WARN: /mnt/ps-docker loopback mount is missing"
        record_repair "ps-docker-mount" "check" "down" "Requires mount /mnt/ps-docker"
    else
        mark_ok "ps-docker-mount"
    fi
fi

# 3. Dependency: Docker daemon (Linux non-Termux)
if [ "$IS_TERMUX" = false ] && command -v docker >/dev/null 2>&1; then
    DOCKER_OK=false
    if docker info >/dev/null 2>&1; then
        DOCKER_OK=true
    elif command -v sg >/dev/null 2>&1 && sg docker -c "docker info" >/dev/null 2>&1; then
        DOCKER_OK=true
    elif [ -S /var/run/docker.sock ] && command -v systemctl >/dev/null 2>&1 && systemctl is-active --quiet docker; then
        DOCKER_OK=true
    fi
    if [ "$DOCKER_OK" = false ]; then
        log_msg "WARN: Docker daemon not reachable"
        record_repair "docker" "check" "down" "docker info failed"
    else
        mark_ok "docker"
    fi
fi

# 4. HA Controller (:8000) — never spawn duplicate if process exists; wait up to 12s for bind
if [ -f "$BASE_DIR/controller/controller.py" ]; then
    if pgrep -f "[c]ontroller/controller.py" >/dev/null 2>&1; then
        if check_port 8000; then
            mark_ok "controller"
        fi
    elif can_retry "controller"; then
        nohup "$PYTHON_BIN" "$BASE_DIR/controller/controller.py" start --host 0.0.0.0 --port 8000 --role auto </dev/null >> "$LOGS_DIR/controller.log" 2>&1 &
        echo $! > "$RUNTIME_DIR/controller.pid"
        if wait_for_port 8000 12; then
            mark_ok "controller"
            mark_attempt "controller" "true" "pid $(cat "$RUNTIME_DIR/controller.pid")"
        else
            mark_attempt "controller" "false" "port 8000 not listening after 12s"
        fi
    fi
fi

# 5. Node API (:8080)
if [ -f "$BASE_DIR/services/node-api/app.py" ]; then
    if pgrep -f "[s]ervices/node-api/app.py" >/dev/null 2>&1; then
        if check_port 8080; then
            mark_ok "node_api"
        fi
    elif can_retry "node_api"; then
        nohup "$PYTHON_BIN" "$BASE_DIR/services/node-api/app.py" </dev/null >> "$LOGS_DIR/node-api.log" 2>&1 &
        echo $! > "$RUNTIME_DIR/node-api.pid"
        if wait_for_port 8080 8; then
            mark_attempt "node_api" "true" "pid $(cat "$RUNTIME_DIR/node-api.pid")"
        else
            mark_attempt "node_api" "false" "port 8080 not listening after 8s"
        fi
    fi
fi

# 6. App Router (:8088)
if [ -f "$BASE_DIR/router/app_router.py" ]; then
    if pgrep -f "[r]outer/app_router.py" >/dev/null 2>&1; then
        if check_port 8088; then
            mark_ok "app_router"
        fi
    elif can_retry "app_router"; then
        nohup "$PYTHON_BIN" "$BASE_DIR/router/app_router.py" </dev/null >> "$LOGS_DIR/app_router.log" 2>&1 &
        echo $! > "$RUNTIME_DIR/app-router.pid"
        if wait_for_port 8088 6; then
            mark_attempt "app_router" "true" "pid $(cat "$RUNTIME_DIR/app-router.pid")"
        else
            mark_attempt "app_router" "false" "port 8088 not listening after 6s"
        fi
    fi
fi

# 7. Node Agent worker
if [ -f "$BASE_DIR/agent/node-agent.py" ]; then
    if pgrep -f "[a]gent/node-agent.py work" >/dev/null 2>&1; then
        mark_ok "node_worker"
    elif can_retry "node_worker"; then
        nohup "$PYTHON_BIN" "$BASE_DIR/agent/node-agent.py" work --daemon </dev/null >> "$LOGS_DIR/node-worker.log" 2>&1 &
        echo $! > "$RUNTIME_DIR/node-worker.pid"
        sleep 1
        if pgrep -f "[a]gent/node-agent.py work" >/dev/null 2>&1; then
            mark_attempt "node_worker" "true" "pid $(cat "$RUNTIME_DIR/node-worker.pid")"
        else
            mark_attempt "node_worker" "false" "process exited"
        fi
    fi
fi

# 8. Cloudflare Tunnel (only if token file exists; match full cmdline to prevent duplicates)
TOKEN_FILE="$BASE_DIR/config/secrets/cloudflared.token"
if [ -f "$TOKEN_FILE" ] && command -v cloudflared >/dev/null 2>&1; then
    if pgrep -f "[c]loudflared tunnel" >/dev/null 2>&1; then
        mark_ok "cloudflared"
    elif can_retry "cloudflared"; then
        export GODEBUG="netdns=go"
        if [ -f "/data/data/com.termux/files/usr/etc/tls/cert.pem" ]; then
            export SSL_CERT_FILE="/data/data/com.termux/files/usr/etc/tls/cert.pem"
            export SSL_CERT_DIR="/data/data/com.termux/files/usr/etc/tls"
        elif [ -f "/etc/ssl/certs/ca-certificates.crt" ]; then
            export SSL_CERT_FILE="/etc/ssl/certs/ca-certificates.crt"
        fi
        nohup cloudflared tunnel --no-prechecks run --token-file "$TOKEN_FILE" </dev/null >> "$LOGS_DIR/cloudflared.log" 2>&1 &
        echo $! > "$RUNTIME_DIR/cloudflared.pid"
        sleep 2
        if pgrep -f "[c]loudflared tunnel" >/dev/null 2>&1; then
            mark_attempt "cloudflared" "true" "pid $(cat "$RUNTIME_DIR/cloudflared.pid")"
        else
            mark_attempt "cloudflared" "false" "cloudflared exited"
        fi
    fi
fi

# 9. Termux SSHD (:8022) on Android
if [ "$IS_TERMUX" = true ] && command -v sshd >/dev/null 2>&1; then
    if pgrep -x sshd >/dev/null 2>&1; then
        mark_ok "sshd"
    elif can_retry "sshd"; then
        if sshd >/dev/null 2>&1; then
            mark_attempt "sshd" "true" "started sshd"
        else
            mark_attempt "sshd" "false" "sshd failed to start"
        fi
    fi
fi

# 10. Watchdog-watching-watchdog (keep companion loop/timer alive)
if [ "$IS_TERMUX" = true ]; then
    if ! pgrep -f "[p]s-android-watchdog" >/dev/null 2>&1; then
        nohup bash -c "exec -a ps-android-watchdog bash -c 'while true; do sleep 60; bash \"$BASE_DIR/scripts/failsafe_watchdog.sh\"; done'" </dev/null >> "$LOG_FILE" 2>&1 &
        echo $! > "$RUNTIME_DIR/watchdog_loop.pid"
        log_msg "WATCHDOG_GUARD: respawned ps-android-watchdog loop"
    fi
elif command -v systemctl >/dev/null 2>&1; then
    if ! systemctl --user is-active ps-watchdog.timer >/dev/null 2>&1; then
        systemctl --user start ps-watchdog.timer >/dev/null 2>&1 || true
        log_msg "WATCHDOG_GUARD: started ps-watchdog.timer"
    fi
fi
