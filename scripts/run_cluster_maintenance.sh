#!/usr/bin/env bash
# Hourly maintenance runner across all cluster nodes (Mint, Vivo Y31, Realme 5 Pro).
# Runs config.maintenance_manager.run_maintenance_cycle on each node:
#   - rotates oversized (>5MB) daemon logs
#   - runs CPU/Docker/role benchmark
#   - appends timestamped events to each node's logs/maintenance.log
set -u

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
LOG_DIR="$REPO_ROOT/logs"
mkdir -p "$LOG_DIR"

TS="$(date -u '+%Y-%m-%d %H:%M:%S')"
echo "[$TS] [cluster_maintenance] Starting hourly maintenance cycle"

# 1. Local Mint Laptop
if python3 -c "import sys; sys.path.insert(0, '$REPO_ROOT'); from config.maintenance_manager import run_maintenance_cycle; r = run_maintenance_cycle('server-mint-hp14s'); print('MINT:', r['duration_sec'], 's rotated=', r['rotated'])"; then
  echo "[$TS] [server-mint-hp14s] OK"
else
  echo "[$TS] [server-mint-hp14s] FAIL"
fi

# 2. Android Phone Nodes over Tailscale SSH
run_remote_maint() {
  local label="$1"
  local target="$2"
  local node_id="$3"
  local out
  if out=$(ssh -n -o BatchMode=yes -o ConnectTimeout=10 -o StrictHostKeyChecking=accept-new -p 8022 "$target" \
    "cd \$HOME/PersonalServer && python3 -c \"import sys; sys.path.insert(0, '.'); from config.maintenance_manager import run_maintenance_cycle; r = run_maintenance_cycle('$node_id'); print(r['duration_sec'], 's rotated=', r['rotated'])\"" 2>&1); then
    echo "[$TS] [$label] OK: $out"
  else
    echo "[$TS] [$label] FAIL: $out"
  fi
}

run_remote_maint "Vivo Y31" "u0_a244@100.85.108.5" "server-5387a86bf36116b1"
run_remote_maint "Realme 5 Pro" "u0_a266@100.73.52.72" "server-95bad5ff01424d4c8d184330d6d2e394"

echo "[$(date -u '+%Y-%m-%d %H:%M:%S')] [cluster_maintenance] Complete"
