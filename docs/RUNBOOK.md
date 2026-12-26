# PersonalServer — One-Page Operations Runbook

## 1. No Leader / `503 No active leader lease`
1. Check all 3 controllers:
   ```bash
   for ip in 100.115.49.74 100.85.108.5 100.73.52.72; do
     echo "=== $ip ==="; curl -sS --max-time 4 http://$ip:8000/ha/status | python3 -m json.tool | grep -E "role|term|leader_name|lease_valid"
   done
   ```
2. Check logs for errors: `tail -n 40 logs/controller.log`.
3. Restart a dead/stuck controller (do **not** reboot Mint):
   ```bash
   pkill -f '[c]ontroller/controller.py' || true; sleep 1
   PERSONALSERVER_RECONCILER_MODE=enforce nohup python3 controller/controller.py start --host 0.0.0.0 --port 8000 --role auto </dev/null >> logs/controller.log 2>&1 &
   ```
4. Wait ~15 seconds and verify **1 `leader` + 2 `standby`** sharing the same `term` with `lease_valid: true`.

## 2. Site Down (e.g. `exambuddy`)
1. Check direct port & router on Mint:
   ```bash
   docker ps
   curl -I http://127.0.0.1:18000/
   curl -I http://127.0.0.1:8088/app/exambuddy/
   ```
2. If router `:8088` is down, restart `router/app_router.py`.
3. If container is stopped, check `docker logs <container>` before restarting (`docker start <container>`).
4. If Cloudflare Tunnel is down, run `systemctl --user start ps-watchdog.service` and check `tail -n 30 logs/cloudflared.log`.

## 3. Disk Full (`>= 80%` warn / `>= 90%` uploads & deploys blocked)
1. Inspect space: `df -h /mnt/DATA /mnt/ps-docker && du -sh logs storage/*`.
2. Safe cleanup (never delete user files, volumes, or DBs):
   ```bash
   python3 scripts/storage_hygiene.py
   docker image prune -f
   ```
3. Verify disk drops below `80%` via `bash scripts/audit.sh`.

## 4. Lost Node (Phone Offline or Unreachable)
1. Check Tailscale connectivity from Mint: `tailscale status`.
2. Reconnect wireless ADB from Mint: `adb connect <ip>:5555`.
3. If Termux SSH (`:8022`) answers, run `bash ~/PersonalServer/scripts/failsafe_watchdog.sh`.
4. If unreachable after a reboot, keep the remaining 2 nodes running (2/3 quorum stays healthy) and manually unlock the phone / open Termux + Bridge app once.

## 5. Restore From Encrypted Backup
> Keep `~/.ps_backup.key` stored safely offline. An image rollback does **not** undo database migrations — restore DB dumps manually when needed.
1. Pick backup from `/mnt/DATA/PersonalServer/runtime/backups/*.tar.gz.enc` (copies also live in `~/PersonalServer/runtime/backups/` on both phones).
2. Test restore into a **temporary** directory first:
   ```bash
   mkdir -p /tmp/ps_restore_test
   python3 scripts/restore_node.py --archive <BACKUP_FILE> --key-file ~/.ps_backup.key --dest /tmp/ps_restore_test
   ```
3. Verify restored JSON files are valid before replacing live state, then restart services via `bash scripts/failsafe_watchdog.sh`.
