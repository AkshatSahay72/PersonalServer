#!/usr/bin/env bash
# Read-only PersonalServer stability audit. Prints PASS / WARN / FAIL per check.
# Safe to run daily via cron without touching live data or services.
# Usage: bash scripts/audit.sh [--alert]
set -uo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SEND_ALERT=0
SEND_REPORT=0
for arg in "$@"; do
  if [ "$arg" = "--alert" ]; then
    SEND_ALERT=1
  elif [ "$arg" = "--report" ]; then
    SEND_REPORT=1
  fi
done

PASS=0
WARN=0
FAIL=0
ISSUES=""
BACKUP_MAX_AGE_SEC=$((26 * 3600))

report() {
  local level="$1" name="$2" detail="$3"
  printf "[%-4s] %-38s %s\n" "$level" "$name" "$detail"
  case "$level" in
    PASS) PASS=$((PASS + 1)) ;;
    WARN)
      WARN=$((WARN + 1))
      ISSUES="${ISSUES}WARN ${name}: ${detail}; "
      ;;
    FAIL)
      FAIL=$((FAIL + 1))
      ISSUES="${ISSUES}FAIL ${name}: ${detail}; "
      ;;
  esac
}

check_backup_age_local() {
  local label="$1" dir="$2"
  local latest mtime now age_sec age_h
  if [ ! -d "$dir" ]; then
    report FAIL "Backup <26h ($label)" "directory missing: $dir"
    return
  fi
  latest=$(ls -t "$dir"/*.enc 2>/dev/null | head -n 1 || true)
  if [ -z "$latest" ]; then
    report FAIL "Backup <26h ($label)" "no .enc backup found"
    return
  fi
  mtime=$(stat -c %Y "$latest" 2>/dev/null || echo 0)
  now=$(date +%s)
  age_sec=$((now - mtime))
  age_h=$((age_sec / 3600))
  if [ "$mtime" -le 0 ]; then
    report FAIL "Backup <26h ($label)" "could not stat $(basename "$latest")"
  elif [ "$age_sec" -gt "$BACKUP_MAX_AGE_SEC" ]; then
    report FAIL "Backup <26h ($label)" "$(basename "$latest") is ${age_h}h old (>26h)"
  else
    report PASS "Backup <26h ($label)" "$(basename "$latest") (${age_h}h old)"
  fi
}

check_backup_age_remote() {
  local label="$1" target="$2" port="$3" remote_dir="$4"
  local out latest mtime now age_sec age_h
  out=$(ssh -n -o BatchMode=yes -o ConnectTimeout=6 -p "$port" "$target" \
    "f=\$(ls -t $remote_dir/*.enc 2>/dev/null | head -n 1); [ -n \"\$f\" ] && printf '%s %s\n' \"\$(stat -c %Y \"\$f\")\" \"\$(basename \"\$f\")\" || echo MISSING" \
    2>/dev/null || echo "SSH_ERROR")
  if [ "$out" = "SSH_ERROR" ] || [ -z "$out" ]; then
    report FAIL "Backup <26h ($label)" "SSH unreachable ($target:$port)"
    return
  fi
  if [ "$out" = "MISSING" ]; then
    report FAIL "Backup <26h ($label)" "no .enc backup found in $remote_dir"
    return
  fi
  mtime=$(printf '%s' "$out" | awk '{print $1}')
  latest=$(printf '%s' "$out" | awk '{print $2}')
  now=$(date +%s)
  age_sec=$((now - mtime))
  age_h=$((age_sec / 3600))
  if [ "${mtime:-0}" -le 0 ]; then
    report FAIL "Backup <26h ($label)" "unparseable timestamp for $latest"
  elif [ "$age_sec" -gt "$BACKUP_MAX_AGE_SEC" ]; then
    report FAIL "Backup <26h ($label)" "$latest is ${age_h}h old (>26h)"
  else
    report PASS "Backup <26h ($label)" "$latest (${age_h}h old)"
  fi
}

check_phone_node() {
  local label="$1" ip="$2"
  local api_code ha_json ha_line
  api_code=$(curl -sS --max-time 5 -o /dev/null -w "%{http_code}" "http://${ip}:8080/health" 2>/dev/null || echo "000")
  ha_json=$(curl -sS --max-time 5 "http://${ip}:8000/ha/status" 2>/dev/null || echo "")
  ha_line=""
  if [ -n "$ha_json" ]; then
    ha_line=$(printf '%s' "$ha_json" | python3 -c "import sys,json; d=json.load(sys.stdin); print(d.get('role'), d.get('term'), d.get('lease_valid'))" 2>/dev/null || echo "")
  fi
  if [ "$api_code" = "200" ] && printf '%s' "$ha_line" | grep -q "True$"; then
    report PASS "Phone node healthy ($label)" "API=200 HA=${ha_line}"
  else
    report FAIL "Phone node healthy ($label)" "API=${api_code} HA=${ha_line:-unreachable}"
  fi
}

# 1. HA Leader & Lease (local controller)
HA_JSON=$(curl -sS --max-time 4 http://127.0.0.1:8000/ha/status 2>/dev/null || echo "")
if [ -n "$HA_JSON" ]; then
  HA_LINE=$(printf '%s' "$HA_JSON" | python3 -c "import sys,json; d=json.load(sys.stdin); print(d.get('role'), d.get('term'), d.get('lease_valid'))" 2>/dev/null || echo "")
  if printf '%s' "$HA_LINE" | grep -q "True$"; then
    report PASS "HA leader lease" "$HA_LINE"
  else
    report FAIL "HA leader lease" "${HA_LINE:-unparseable}"
  fi
else
  report FAIL "HA leader lease" "controller :8000 unreachable"
fi

# 2. Core HTTP Services
for item in "Node API:http://127.0.0.1:8080/health" "App Router:http://127.0.0.1:8088/health"; do
  name="${item%%:*}"; url="${item#*:}"
  code=$(curl -sS --max-time 4 -o /dev/null -w "%{http_code}" "$url" 2>/dev/null || echo "000")
  if [ "$code" = "200" ]; then report PASS "$name" "HTTP 200"; else report FAIL "$name" "HTTP $code"; fi
done

# 3. Phone nodes healthy (Vivo Y31, Realme 5 Pro)
check_phone_node "Vivo Y31" "100.85.108.5"
check_phone_node "Realme 5 Pro" "100.73.52.72"

# 4. Security: public Cf-Ray without JWT must be 401
SEC_CODE=$(curl -sS --max-time 4 -o /dev/null -w "%{http_code}" -H "Cf-Ray: audit" http://127.0.0.1:8080/storage/cluster/list 2>/dev/null || echo "000")
if [ "$SEC_CODE" = "401" ]; then report PASS "Auth blocks Cf-Ray without JWT" "HTTP 401"; else report FAIL "Auth blocks Cf-Ray without JWT" "HTTP $SEC_CODE"; fi

# 5. Tracked secrets check
SECRETS_HIT=$(cd "$REPO_DIR" && git ls-files | grep -iE "secrets/|.*\.key$|\.env$" | grep -v "\.example" || true)
if [ -z "$SECRETS_HIT" ]; then report PASS "No secrets tracked in Git" "clean"; else report FAIL "No secrets tracked in Git" "$SECRETS_HIT"; fi

# 6. Disk usage (WARN >= 80%, FAIL >= 90%)
DISK_PCT=$(df -P "$REPO_DIR" | awk 'NR==2 {gsub(/%/,"",$5); print $5}')
if [ "${DISK_PCT:-0}" -ge 90 ]; then report FAIL "Disk usage" "${DISK_PCT}% (>= 90%)"
elif [ "${DISK_PCT:-0}" -ge 80 ]; then report WARN "Disk usage" "${DISK_PCT}% (>= 80%)"
else report PASS "Disk usage" "${DISK_PCT}%"
fi

# 7. Log directory size (WARN > 100M, FAIL > 250M)
if [ -d "$REPO_DIR/logs" ]; then
  LOG_MB=$(du -sm "$REPO_DIR/logs" 2>/dev/null | awk '{print $1}')
  if [ "${LOG_MB:-0}" -gt 250 ]; then report FAIL "Log directory size" "${LOG_MB} MB"
  elif [ "${LOG_MB:-0}" -gt 100 ]; then report WARN "Log directory size" "${LOG_MB} MB"
  else report PASS "Log directory size" "${LOG_MB} MB"
  fi
fi

# 8. Newest encrypted backup < 26 hours old on all three nodes
check_backup_age_local "Mint" "$REPO_DIR/runtime/backups"
check_backup_age_remote "Vivo Y31" "u0_a244@100.85.108.5" "8022" "~/PersonalServer/runtime/backups"
check_backup_age_remote "Realme 5 Pro" "u0_a266@100.73.52.72" "8022" "~/PersonalServer/runtime/backups"

# 9. Live site check (exambuddy via router)
if curl -sS --max-time 4 -o /dev/null -w "%{http_code}" http://127.0.0.1:8088/app/exambuddy/ 2>/dev/null | grep -q "^200$"; then
  report PASS "Live site: exambuddy" "HTTP 200"
else
  report WARN "Live site: exambuddy" "not 200 via :8088"
fi

# 10. Standby app copies answering
STANDBY_OUT=$(python3 - "$REPO_DIR/controller/data/apps.json" << 'PY'
import json, pathlib, sys, urllib.request
p = pathlib.Path(sys.argv[1])
if not p.exists():
    print("PASS|no apps.json")
    raise SystemExit(0)
data = json.loads(p.read_text(encoding="utf-8"))
apps = data.get("apps", data) if isinstance(data, dict) else data
if isinstance(apps, dict):
    apps = list(apps.values())
node_ips = {
    "server-mint-hp14s": "100.115.49.74",
    "server-5387a86bf36116b1": "100.85.108.5",
    "server-95bad5ff01424d4c8d184330d6d2e394": "100.73.52.72",
}
checked = 0
bad = []
for a in apps:
    if not isinstance(a, dict):
        continue
    if str(a.get("status", "")).upper() != "RUNNING":
        continue
    sb = a.get("standby") if isinstance(a.get("standby"), dict) else {}
    sb_node = a.get("standby_node_id") or a.get("standby_node") or sb.get("node_id") or sb.get("node")
    sb_port = a.get("standby_port") or sb.get("port")
    if not sb_node or not sb_port:
        continue
    checked += 1
    ip = node_ips.get(str(sb_node), str(sb_node))
    url = f"http://{ip}:{sb_port}/"
    try:
        with urllib.request.urlopen(url, timeout=4) as r:
            code = r.getcode()
        if code < 200 or code >= 400:
            bad.append(f"{a.get('name', a.get('app_id'))}@{sb_node}:{sb_port}=HTTP{code}")
    except Exception as e:
        bad.append(f"{a.get('name', a.get('app_id'))}@{sb_node}:{sb_port}=ERR({e})")
if bad:
    print("FAIL|" + ", ".join(bad))
elif checked == 0:
    print("PASS|0 standby app copies configured")
else:
    print(f"PASS|{checked} standby app cop{'y' if checked == 1 else 'ies'} answering")
PY
)
SB_LEVEL="${STANDBY_OUT%%|*}"
SB_DETAIL="${STANDBY_OUT#*|}"
report "${SB_LEVEL:-WARN}" "Standby app copies answering" "${SB_DETAIL:-unknown}"

# 11. Optional forced failure hook for alert pipeline verification
if [ "${AUDIT_FORCE_FAIL:-0}" = "1" ]; then
  report FAIL "Forced test failure" "AUDIT_FORCE_FAIL=1"
fi

echo "=== AUDIT SUMMARY: PASS=$PASS WARN=$WARN FAIL=$FAIL ==="

# Send FAIL or WARN to PS Alerts (warnings_engine.py -> /api/mobile/alerts)
if [ "$SEND_ALERT" -eq 1 ]; then
  if [ "$FAIL" -gt 0 ] || [ "$WARN" -gt 0 ]; then
    SEV="warning"
    if [ "$FAIL" -gt 0 ]; then SEV="critical"; fi
    SUMMARY="Daily audit: PASS=$PASS WARN=$WARN FAIL=$FAIL. ${ISSUES}"
    SUMMARY="${SUMMARY:0:450}"
    (cd "$REPO_DIR" && AUDIT_SEV="$SEV" AUDIT_SUMMARY="$SUMMARY" python3 - << 'PY'
import os
from config.warnings_engine import upsert_warning
upsert_warning(
    key="audit:daily",
    severity=os.environ["AUDIT_SEV"],
    summary=os.environ["AUDIT_SUMMARY"],
    node="cluster",
    manual_step="Run 'bash scripts/audit.sh' on Mint and review failed/warned checks.",
    category="audit",
)
print("[ALERT] Raised warning audit:daily (" + os.environ["AUDIT_SEV"] + ")")
PY
    ) || echo "[ALERT] ERROR: failed to upsert warning audit:daily"
  else
    (cd "$REPO_DIR" && python3 - << 'PY'
from config.warnings_engine import resolve_warning
res = resolve_warning("audit:daily")
if res:
    print("[ALERT] Resolved warning audit:daily")
PY
    ) || true
  fi
fi

# Optional maintenance report notification (sent to PS Alerts even when healthy)
if [ "$SEND_REPORT" -eq 1 ]; then
  REPORT_SUM="Maintenance report ($(date '+%d %b %H:%M')): PASS=$PASS WARN=$WARN FAIL=$FAIL"
  if [ -n "$ISSUES" ]; then REPORT_SUM="${REPORT_SUM}. ${ISSUES}"; fi
  REPORT_SUM="${REPORT_SUM:0:450}"
  REPORT_SEV="info"
  if [ "$FAIL" -gt 0 ]; then REPORT_SEV="critical"; elif [ "$WARN" -gt 0 ]; then REPORT_SEV="warning"; fi
  (cd "$REPO_DIR" && R_SEV="$REPORT_SEV" R_SUM="$REPORT_SUM" python3 - << 'PY'
import os
from config.warnings_engine import upsert_warning
upsert_warning(
    key="maint:report",
    severity=os.environ["R_SEV"],
    summary=os.environ["R_SUM"],
    node="cluster",
    manual_step="View full details in Maintenance or run bash scripts/audit.sh.",
    category="maintenance",
)
print("[REPORT] Updated maint:report (" + os.environ["R_SEV"] + ")")
PY
  ) || true
fi

[ "$FAIL" -eq 0 ]
