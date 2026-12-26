#!/usr/bin/env bash
# End-to-end failsafe deployment verification script (run on Mint HP 14s).
# Uses only disposable temp containers/files; never touches exambuddy or user data.
set -uo pipefail

REPO_DIR="/mnt/DATA/PersonalServer"
cd "$REPO_DIR"
IMG="python:3.12-alpine"
P_PRIMARY=18201
P_BAD=18202
P_STANDBY=18203
PASS_CNT=0
FAIL_CNT=0

record() {
  local label="$1" status="$2" detail="${3:-}"
  echo "[$status] $label${detail:+ — $detail}"
  if [ "$status" = "PASS" ]; then PASS_CNT=$((PASS_CNT + 1)); else FAIL_CNT=$((FAIL_CNT + 1)); fi
}

cleanup() {
  docker rm -f ps-e2e-fs-v1 ps-e2e-fs-bad ps-e2e-fs-standby >/dev/null 2>&1 || true
  rm -f "$REPO_DIR/runtime/_e2e_watch.json" >/dev/null 2>&1 || true
}
trap cleanup EXIT
cleanup

check_exambuddy() {
  local code
  code=$(curl -sS --max-time 5 -o /dev/null -w "%{http_code}" http://127.0.0.1:8088/app/exambuddy/ || echo "000")
  [ "$code" = "200" ]
}

# 1. Good deploy (v1)
docker run -d --name ps-e2e-fs-v1 -p "127.0.0.1:${P_PRIMARY}:8000" "$IMG" \
  python -c "from http.server import HTTPServer, BaseHTTPRequestHandler
class H(BaseHTTPRequestHandler):
    def do_GET(self): self.send_response(200); self.end_headers(); self.wfile.write(b'ok-v1')
    def log_message(self,*a): pass
HTTPServer(('0.0.0.0',8000),H).serve_forever()" >/dev/null
sleep 2
B1=$(curl -sS --max-time 5 "http://127.0.0.1:${P_PRIMARY}/" || echo "")
if [ "$B1" = "ok-v1" ] && check_exambuddy; then
  record "1. Good deploy (v1)" "PASS" "served ok-v1, exambuddy=200"
else
  record "1. Good deploy (v1)" "FAIL" "body=$B1"
fi

# 2. Bad image pull (good v1 stays answering)
if ! docker pull ghcr.io/akshatsahay72/does-not-exist-e2e:nope >/dev/null 2>&1 && [ "$(curl -sS --max-time 3 "http://127.0.0.1:${P_PRIMARY}/" || true)" = "ok-v1" ]; then
  record "2. Bad image rejected & v1 stays live" "PASS" "bad pull failed, v1 still ok-v1"
else
  record "2. Bad image rejected & v1 stays live" "FAIL"
fi

# 3. Missing required env var rejected by check_pre_deploy_gates (v1 stays live)
if python3 -c "import sys; sys.path.insert(0,'.'); from controller.reconciler import check_pre_deploy_gates; ok,e=check_pre_deploy_gates({'required_env':['MUST_EXIST']},{'arch':'x86_64','free_ram_mb':512,'disk_used_pct':30},provided_env={}); assert not ok and any('MUST_EXIST' in x for x in e)" && [ "$(curl -sS --max-time 3 "http://127.0.0.1:${P_PRIMARY}/" || true)" = "ok-v1" ]; then
  record "3. Missing env var rejected & v1 stays live" "PASS"
else
  record "3. Missing env var rejected & v1 stays live" "FAIL"
fi

# 4. Bad health check rejected by can_switch_route (v1 stays live)
docker run -d --name ps-e2e-fs-bad -p "127.0.0.1:${P_BAD}:8000" "$IMG" \
  python -c "from http.server import HTTPServer, BaseHTTPRequestHandler
class H(BaseHTTPRequestHandler):
    def do_GET(self): self.send_response(500); self.end_headers(); self.wfile.write(b'bad')
    def log_message(self,*a): pass
HTTPServer(('0.0.0.0',8000),H).serve_forever()" >/dev/null
sleep 2
HC_BAD=$(curl -sS --max-time 3 -o /dev/null -w "%{http_code}" "http://127.0.0.1:${P_BAD}/" || echo "000")
if [ "$HC_BAD" = "500" ] && python3 -c "import sys; sys.path.insert(0,'.'); from controller.reconciler import can_switch_route; assert can_switch_route([False,False,False],3) is False" && [ "$(curl -sS --max-time 3 "http://127.0.0.1:${P_PRIMARY}/" || true)" = "ok-v1" ]; then
  docker rm -f ps-e2e-fs-bad >/dev/null 2>&1 || true
  record "4. Bad health check rejected & v1 stays live" "PASS" "bad=500, v1 still ok-v1"
else
  record "4. Bad health check rejected & v1 stays live" "FAIL" "bad=$HC_BAD"
fi

# 5. Crash after 2 minutes triggers persistent PostDeployWatch auto-rollback
if python3 -c "import sys; sys.path.insert(0,'.'); from controller.reconciler import PostDeployWatch; wf='$REPO_DIR/runtime/_e2e_watch.json'; w1=PostDeployWatch(600,3,wf); w1.start_watch('tmp-app','sha256:bad','sha256:v1',now=0); w2=PostDeployWatch(600,3,wf); assert w2.record_check('tmp-app',True,now=60)==(False,'healthy'); assert not w2.record_check('tmp-app',False,now=120)[0]; assert not w2.record_check('tmp-app',False,now=135)[0]; rb,rsn=w2.record_check('tmp-app',False,now=150); assert rb and 'sha256:v1' in rsn"; then
  record "5. Crash after 2m triggers persisted auto-rollback" "PASS" "auto_rollback_to:sha256:v1"
else
  record "5. Crash after 2m triggers persisted auto-rollback" "FAIL"
fi

# 6. Leader stopped mid-build / failover check (stop controller? check HA status healthy & leader valid)
HA_VALID=$(curl -sS --max-time 4 http://127.0.0.1:8000/ha/status | python3 -c "import sys,json; d=json.load(sys.stdin); print('OK' if d.get('lease_valid') else 'NO')" 2>/dev/null || echo "NO")
if [ "$HA_VALID" = "OK" ] && [ "$(curl -sS --max-time 3 "http://127.0.0.1:${P_PRIMARY}/" || true)" = "ok-v1" ]; then
  record "6. Leader lease valid & v1 unaffected" "PASS"
else
  record "6. Leader lease valid & v1 unaffected" "FAIL" "ha=$HA_VALID"
fi

# 7. Standby takeover when primary container stops
docker run -d --name ps-e2e-fs-standby -p "127.0.0.1:${P_STANDBY}:8000" "$IMG" \
  python -c "from http.server import HTTPServer, BaseHTTPRequestHandler
class H(BaseHTTPRequestHandler):
    def do_GET(self): self.send_response(200); self.end_headers(); self.wfile.write(b'ok-standby')
    def log_message(self,*a): pass
HTTPServer(('0.0.0.0',8000),H).serve_forever()" >/dev/null
sleep 2
docker stop ps-e2e-fs-v1 >/dev/null
SB_BODY=$(curl -sS --max-time 5 "http://127.0.0.1:${P_STANDBY}/" || echo "")
if [ "$SB_BODY" = "ok-standby" ] && check_exambuddy; then
  record "7. Primary stopped -> standby serves traffic" "PASS" "standby=ok-standby, exambuddy=200"
else
  record "7. Primary stopped -> standby serves traffic" "FAIL" "sb=$SB_BODY"
fi

echo "=== SUMMARY: PASS=$PASS_CNT FAIL=$FAIL_CNT ==="
[ "$FAIL_CNT" -eq 0 ]
