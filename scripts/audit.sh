#!/usr/bin/env bash
# Read-only PersonalServer stability audit. Prints PASS / WARN / FAIL per check.
# Safe to run daily via cron (e.g. 04:00) without touching live data or services.
set -uo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PASS=0
WARN=0
FAIL=0

report() {
  local level="$1" name="$2" detail="$3"
  printf "[%-4s] %-34s %s\n" "$level" "$name" "$detail"
  case "$level" in
    PASS) PASS=$((PASS + 1)) ;;
    WARN) WARN=$((WARN + 1)) ;;
    FAIL) FAIL=$((FAIL + 1)) ;;
  esac
}

# 1. HA Leader & Lease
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

# 3. Security: public Cf-Ray without JWT must be 401
SEC_CODE=$(curl -sS --max-time 4 -o /dev/null -w "%{http_code}" -H "Cf-Ray: audit" http://127.0.0.1:8080/storage/cluster/list 2>/dev/null || echo "000")
if [ "$SEC_CODE" = "401" ]; then report PASS "Auth blocks Cf-Ray without JWT" "HTTP 401"; else report FAIL "Auth blocks Cf-Ray without JWT" "HTTP $SEC_CODE"; fi

# 4. Tracked secrets check
SECRETS_HIT=$(cd "$REPO_DIR" && git ls-files | grep -iE "secrets/|.*\.key$|\.env$" | grep -v "\.example" || true)
if [ -z "$SECRETS_HIT" ]; then report PASS "No secrets tracked in Git" "clean"; else report FAIL "No secrets tracked in Git" "$SECRETS_HIT"; fi

# 5. Disk usage (WARN >= 80%, FAIL >= 90%)
DISK_PCT=$(df -P "$REPO_DIR" | awk 'NR==2 {gsub(/%/,"",$5); print $5}')
if [ "${DISK_PCT:-0}" -ge 90 ]; then report FAIL "Disk usage" "${DISK_PCT}% (>= 90%)"
elif [ "${DISK_PCT:-0}" -ge 80 ]; then report WARN "Disk usage" "${DISK_PCT}% (>= 80%)"
else report PASS "Disk usage" "${DISK_PCT}%"
fi

# 6. Log directory size (WARN > 100M, FAIL > 250M)
if [ -d "$REPO_DIR/logs" ]; then
  LOG_MB=$(du -sm "$REPO_DIR/logs" 2>/dev/null | awk '{print $1}')
  if [ "${LOG_MB:-0}" -gt 250 ]; then report FAIL "Log directory size" "${LOG_MB} MB"
  elif [ "${LOG_MB:-0}" -gt 100 ]; then report WARN "Log directory size" "${LOG_MB} MB"
  else report PASS "Log directory size" "${LOG_MB} MB"
  fi
fi

# 7. Recent backup presence (Mint)
if [ -d "$REPO_DIR/runtime/backups" ]; then
  LATEST_BK=$(ls -t "$REPO_DIR/runtime/backups/"*.enc 2>/dev/null | head -n 1 || true)
  if [ -n "$LATEST_BK" ]; then report PASS "Encrypted backup present" "$(basename "$LATEST_BK")"
  else report WARN "Encrypted backup present" "no .enc backup found"
  fi
fi

# 8. Live site check (exambuddy if present in router)
if curl -sS --max-time 4 -o /dev/null -w "%{http_code}" http://127.0.0.1:8088/app/exambuddy/ 2>/dev/null | grep -q "^200$"; then
  report PASS "Live site: exambuddy" "HTTP 200"
else
  report WARN "Live site: exambuddy" "not 200 via :8088"
fi

echo "=== AUDIT SUMMARY: PASS=$PASS WARN=$WARN FAIL=$FAIL ==="
[ "$FAIL" -eq 0 ]
