#!/usr/bin/env bash

# ==============================================================================
# PersonalServer - Service Startup Script
# ==============================================================================

BASE_DIR="$(cd "$(dirname "$0")/.." && pwd)"
RUNTIME_DIR="$BASE_DIR/runtime"
LOGS_DIR="$BASE_DIR/logs"
CONFIG_DIR="$BASE_DIR/config"
SECRETS_DIR="$CONFIG_DIR/secrets"

mkdir -p "$RUNTIME_DIR" "$LOGS_DIR"

rotate_log_if_needed() {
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

rotate_log_if_needed "$LOGS_DIR/node-api.log"
rotate_log_if_needed "$LOGS_DIR/node-worker.log"
rotate_log_if_needed "$LOGS_DIR/cloudflared.log"
rotate_log_if_needed "$LOGS_DIR/app_router.log"
rotate_log_if_needed "$LOGS_DIR/controller.log"

# Auto-snapshot persistent data & secrets outside the git repository
BACKUP_DIR="${HOME:-/tmp}/PersonalServerBackups/latest"
if [ -d "$BASE_DIR/controller/data" ] || [ -d "$SECRETS_DIR" ]; then
    mkdir -p "$BACKUP_DIR/controller_data" "$BACKUP_DIR/secrets" 2>/dev/null || true
    cp -f "$BASE_DIR/controller/data/"*.json "$BACKUP_DIR/controller_data/" 2>/dev/null || true
    cp -f "$SECRETS_DIR/"* "$BACKUP_DIR/secrets/" 2>/dev/null || true
    [ -f "$CONFIG_DIR/node.conf" ] && cp -f "$CONFIG_DIR/node.conf" "$BACKUP_DIR/node.conf" 2>/dev/null || true
fi

NODE_API_PID_FILE="$RUNTIME_DIR/node-api.pid"
NODE_WORKER_PID_FILE="$RUNTIME_DIR/node-worker.pid"
CLOUDFLARED_PID_FILE="$RUNTIME_DIR/cloudflared.pid"
APP_ROUTER_PID_FILE="$RUNTIME_DIR/app-router.pid"
CONTROLLER_PID_FILE="$RUNTIME_DIR/controller.pid"
CONTROLLER_LOG="$LOGS_DIR/controller.log"
CONTROLLER_SCRIPT="$BASE_DIR/controller/controller.py"
NODE_API_LOG="$LOGS_DIR/node-api.log"
NODE_WORKER_LOG="$LOGS_DIR/node-worker.log"
CLOUDFLARED_LOG="$LOGS_DIR/cloudflared.log"
APP_ROUTER_LOG="$LOGS_DIR/app_router.log"
TOKEN_FILE="$SECRETS_DIR/cloudflared.token"
NODE_API_SCRIPT="$BASE_DIR/services/node-api/app.py"
NODE_AGENT_SCRIPT="$BASE_DIR/agent/node-agent.py"
APP_ROUTER_SCRIPT="$BASE_DIR/router/app_router.py"

echo "=========================================="
echo " PersonalServer - Starting Services"
echo "=========================================="

# ------------------------------------------------------------------------------
# 0. Release Update Preflight (Optional & Configurable)
# ------------------------------------------------------------------------------
RELEASE_CONF="$CONFIG_DIR/release.conf"
if [ -f "$RELEASE_CONF" ] && grep -qiE "^AUTO_UPDATE_ON_START=(true|1|yes)" "$RELEASE_CONF" 2>/dev/null; then
    echo -n "Checking release updates... "
    if [ -f "$BASE_DIR/scripts/update.sh" ]; then
        if bash "$BASE_DIR/scripts/update.sh" --preflight >/dev/null 2>&1; then
            echo "preflight OK"
        else
            echo "skipped / offline (continuing startup)"
        fi
    else
        echo "update script not found"
    fi
fi

# Helper: check if a PID is alive and matches expected command pattern
is_pid_running() {
    local pid="$1"
    local pattern="$2"
    if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
        if [ -n "$pattern" ]; then
            if ps -p "$pid" -o args= 2>/dev/null | grep -q "$pattern"; then
                return 0
            fi
            return 1
        fi
        return 0
    fi
    return 1
}

PYTHON_BIN="python3"
command -v python3 >/dev/null 2>&1 || PYTHON_BIN="python"

# Ensure loopback volume is mounted before starting workloads (Linux HDD host)
if [ ! -d "/data/data/com.termux" ] && [ -f "/mnt/DATA/personalserver-docker.img" ]; then
    if ! mountpoint -q /mnt/ps-docker 2>/dev/null; then
        echo "WARN: /mnt/ps-docker is not mounted (run: sudo mount /mnt/ps-docker)"
    fi
fi

# ------------------------------------------------------------------------------
# 1. Start Node API
# ------------------------------------------------------------------------------
echo -n "Starting Node API... "

node_api_running=false
if [ -f "$NODE_API_PID_FILE" ]; then
    stored_pid=$(cat "$NODE_API_PID_FILE" 2>/dev/null)
    if is_pid_running "$stored_pid" "services/node-api/app.py"; then
        echo "already running (PID: $stored_pid)"
        node_api_running=true
    else
        # Stale PID file
        rm -f "$NODE_API_PID_FILE"
    fi
fi

if [ "$node_api_running" = false ]; then
    # Check if a process is already running without PID file
    existing_pid=$(pgrep -f "services/node-api/app.py" | head -n 1)
    if [ -n "$existing_pid" ]; then
        echo "$existing_pid" > "$NODE_API_PID_FILE"
        echo "already running (PID: $existing_pid, PID file recovered)"
        node_api_running=true
    else
        if [ ! -f "$NODE_API_SCRIPT" ]; then
            echo "FAILED (Script missing: $NODE_API_SCRIPT)"
        else
            nohup "$PYTHON_BIN" "$NODE_API_SCRIPT" </dev/null >> "$NODE_API_LOG" 2>&1 &
            new_pid=$!
            echo "$new_pid" > "$NODE_API_PID_FILE"

            # Verify startup
            sleep 1
            if is_pid_running "$new_pid" "services/node-api/app.py"; then
                echo "started (PID: $new_pid)"
                node_api_running=true
            else
                echo "FAILED to start. Check $NODE_API_LOG"
                rm -f "$NODE_API_PID_FILE"
            fi
        fi
    fi
fi

# ------------------------------------------------------------------------------
# 2. Start Cloudflare Tunnel
# ------------------------------------------------------------------------------
echo -n "Starting Cloudflare Tunnel... "

cloudflared_running=false
if [ -f "$CLOUDFLARED_PID_FILE" ]; then
    stored_cf_pid=$(cat "$CLOUDFLARED_PID_FILE" 2>/dev/null)
    if is_pid_running "$stored_cf_pid" "cloudflared"; then
        echo "already running (PID: $stored_cf_pid)"
        cloudflared_running=true
    else
        rm -f "$CLOUDFLARED_PID_FILE"
    fi
fi

if [ "$cloudflared_running" = false ]; then
    existing_cf_pid=$(pgrep -f "cloudflared tunnel" | head -n 1)
    if [ -n "$existing_cf_pid" ]; then
        echo "$existing_cf_pid" > "$CLOUDFLARED_PID_FILE"
        echo "already running (PID: $existing_cf_pid, PID file recovered)"
        cloudflared_running=true
    else
        if ! command -v cloudflared >/dev/null 2>&1; then
            echo "skipped (not installed on worker node)"
            cloudflared_running="not_installed"
        elif [ ! -f "$TOKEN_FILE" ]; then
            echo "skipped (no tunnel token configured for worker node)"
            cloudflared_running="not_configured"
        else
            export GODEBUG="netdns=go"
            if [ -f "/data/data/com.termux/files/usr/etc/tls/cert.pem" ]; then
                export SSL_CERT_FILE="/data/data/com.termux/files/usr/etc/tls/cert.pem"
                export SSL_CERT_DIR="/data/data/com.termux/files/usr/etc/tls"
            elif [ -f "/etc/ssl/certs/ca-certificates.crt" ]; then
                export SSL_CERT_FILE="/etc/ssl/certs/ca-certificates.crt"
            fi
            nohup cloudflared tunnel --no-prechecks run --token-file "$TOKEN_FILE" >> "$CLOUDFLARED_LOG" 2>&1 &
            new_cf_pid=$!
            echo "$new_cf_pid" > "$CLOUDFLARED_PID_FILE"

            sleep 2
            if is_pid_running "$new_cf_pid" "cloudflared"; then
                echo "started (PID: $new_cf_pid)"
                cloudflared_running=true
            else
                echo "FAILED to start. Check $CLOUDFLARED_LOG"
                rm -f "$CLOUDFLARED_PID_FILE"
            fi
        fi
    fi
fi

# ------------------------------------------------------------------------------
# 3. Start Node Worker Daemon
# ------------------------------------------------------------------------------
echo -n "Starting Node Worker... "

node_worker_running=false
if [ -f "$NODE_WORKER_PID_FILE" ]; then
    stored_worker_pid=$(cat "$NODE_WORKER_PID_FILE" 2>/dev/null)
    if is_pid_running "$stored_worker_pid" "agent/node-agent.py work"; then
        echo "already running (PID: $stored_worker_pid)"
        node_worker_running=true
    else
        rm -f "$NODE_WORKER_PID_FILE"
    fi
fi

if [ "$node_worker_running" = false ]; then
    existing_worker_pid=$(pgrep -f "agent/node-agent.py work" | head -n 1)
    if [ -n "$existing_worker_pid" ]; then
        echo "$existing_worker_pid" > "$NODE_WORKER_PID_FILE"
        echo "already running (PID: $existing_worker_pid, PID file recovered)"
        node_worker_running=true
    else
        if [ ! -f "$NODE_AGENT_SCRIPT" ]; then
            echo "FAILED (Script missing: $NODE_AGENT_SCRIPT)"
        else
            nohup "$PYTHON_BIN" "$NODE_AGENT_SCRIPT" work --daemon </dev/null >> "$NODE_WORKER_LOG" 2>&1 &
            new_worker_pid=$!
            echo "$new_worker_pid" > "$NODE_WORKER_PID_FILE"

            sleep 1
            if is_pid_running "$new_worker_pid" "agent/node-agent.py work"; then
                echo "started (PID: $new_worker_pid)"
                node_worker_running=true
            else
                echo "FAILED to start. Check $NODE_WORKER_LOG"
                rm -f "$NODE_WORKER_PID_FILE"
            fi
        fi
    fi
fi

# ------------------------------------------------------------------------------
# 4. Start App Router (M6 / :8088)
# ------------------------------------------------------------------------------
if [ -f "$APP_ROUTER_SCRIPT" ]; then
    echo -n "Starting App Router... "
    if [ -f "$APP_ROUTER_PID_FILE" ] && is_pid_running "$(cat "$APP_ROUTER_PID_FILE" 2>/dev/null)" "router/app_router.py"; then
        echo "already running (PID: $(cat "$APP_ROUTER_PID_FILE"))"
    else
        existing_router_pid=$(pgrep -f "router/app_router.py" | head -n 1)
        if [ -n "$existing_router_pid" ]; then
            echo "$existing_router_pid" > "$APP_ROUTER_PID_FILE"
            echo "already running (PID: $existing_router_pid, PID file recovered)"
        else
            nohup "$PYTHON_BIN" "$APP_ROUTER_SCRIPT" </dev/null >> "$APP_ROUTER_LOG" 2>&1 &
            new_router_pid=$!
            echo "$new_router_pid" > "$APP_ROUTER_PID_FILE"
            sleep 1
            if is_pid_running "$new_router_pid" "router/app_router.py"; then
                echo "started (PID: $new_router_pid)"
            else
                echo "FAILED to start. Check $APP_ROUTER_LOG"
                rm -f "$APP_ROUTER_PID_FILE"
            fi
        fi
    fi
fi

# ------------------------------------------------------------------------------
# 5. Start HA Controller (:8000) — Self-contained cluster survivability
# ------------------------------------------------------------------------------
if [ -f "$CONTROLLER_SCRIPT" ]; then
    echo -n "Starting HA Controller... "
    if [ -f "$CONTROLLER_PID_FILE" ] && is_pid_running "$(cat "$CONTROLLER_PID_FILE" 2>/dev/null)" "controller/controller.py"; then
        echo "already running (PID: $(cat "$CONTROLLER_PID_FILE"))"
    else
        existing_ctrl_pid=$(pgrep -f "[c]ontroller/controller.py" | head -n 1)
        if [ -n "$existing_ctrl_pid" ]; then
            echo "$existing_ctrl_pid" > "$CONTROLLER_PID_FILE"
            echo "already running (PID: $existing_ctrl_pid, PID file recovered)"
        else
            PYTHON_BIN="python3"
            command -v python3 >/dev/null 2>&1 || PYTHON_BIN="python"
            nohup "$PYTHON_BIN" "$CONTROLLER_SCRIPT" start --host 0.0.0.0 --port 8000 --role auto </dev/null >> "$CONTROLLER_LOG" 2>&1 &
            new_ctrl_pid=$!
            echo "$new_ctrl_pid" > "$CONTROLLER_PID_FILE"
            sleep 1
            if is_pid_running "$new_ctrl_pid" "controller/controller.py"; then
                echo "started (PID: $new_ctrl_pid)"
            else
                echo "FAILED to start. Check $CONTROLLER_LOG"
                rm -f "$CONTROLLER_PID_FILE"
            fi
        fi
    fi
fi

# ------------------------------------------------------------------------------
# 6. Ensure Termux SSHD (:8022) on Android nodes
# ------------------------------------------------------------------------------
if [ -d "/data/data/com.termux" ] && command -v sshd >/dev/null 2>&1; then
    echo -n "Starting Termux SSHD... "
    if pgrep -x sshd >/dev/null 2>&1; then
        echo "already running"
    else
        sshd && echo "started" || echo "WARN (failed to start sshd)"
    fi
fi

echo "=========================================="
if [ "$node_api_running" = true ]; then
    echo "PersonalServer services started successfully."
    exit 0
else
    echo "PersonalServer failed to start Node API."
    exit 1
fi
