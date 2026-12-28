# PersonalServer — Incident Log & Failsafe Registry

> **Last updated:** 2026-12-28 (cluster synced on `main` @ `f253f31`)  
> **Scope:** Mint HP 14s (`server-mint-hp14s`), Vivo Y31 (`server-5387a86bf36116b1`), Realme 5 Pro (`server-95bad5ff01424d4c8d184330d6d2e394`), and personal phone Alerts-only client (`10BE3G0GNE0007P`, excluded from cluster duty).

This document records every issue encountered, its verified root cause, whether an automated failsafe is now applied, and the exact evidence/data proving the fix.

---

## Summary Table

| # | Area | Issue | Failsafe Applied? | Automation / Guard | Commit |
| --- | --- | --- | --- | --- | --- |
| 1 | Daily audit & alerts | `audit.sh` not scheduled; missing phone, standby, and backup-age checks | **Yes** | Daily cron `15 4 * * *` on Mint with `--alert` → `warnings.json` (`audit:daily`) → PS Alerts | `abb1cd3` |
| 2 | Daily encrypted backups | `03:15` cron only copied to Realme on port `22` (missed `-P 8022` and Y31), failing `exit 255` | **Yes** | `--ssh-port 8022`, `-o BatchMode=yes`, both phones in cron, **3x retry with 5s/10s backoff** | `abb1cd3`, `f253f31` |
| 3 | Mint watchdog killing own services | `ps-watchdog.service` (`Type=oneshot`, default `KillMode=control-group`) sent `SIGTERM` to restarted `cloudflared` and `controller` | **Yes** | `KillMode=process` on `ps-watchdog.service` + `daemon-reload` | `c1f6b90` |
| 4 | Watchdog retry lockout & slow binds | 5-retry / 10-minute lockout stopped recovery; `sleep 2` falsely marked `controller` failed | **Yes** | Continuous retry with `15s` cooldown; port wait loops (`12s`/`8s`/`6s`) | `c1f6b90` |
| 5 | Duplicate `cloudflared` processes | `pgrep -x cloudflared` missed Termux tunnels (4 duplicates on Realme) | **Yes** | `pgrep -f "[c]loudflared tunnel"` in `failsafe_watchdog.sh` | `c1f6b90` |
| 6 | `exambuddy` `HTTP 504` via `:8088` | Mint (follower) hairpinned `/app/exambuddy/` through leader Realme, which couldn't reach localhost-bound `127.0.0.1:18000` | **Yes** *(partial)* | Follower `app_router.py` serves local `RUNNING` apps directly from `127.0.0.1:<port>` | `f850986` |
| 7 | Storage share links `404` | Plain `/share/<path>` without `?node=` checked Mint disk instead of `shares.json` owning node | **Yes** | Lookup owning `node_id` from `shares.json` before path check; proxy automatically | `61bb970` |
| 8 | Storage share node mismatch & duplicates | `"Vivo Y31"` vs `"server-5387a86bf36116b1"` broke toggles and created duplicate active `Resume` shares; shadowed `/storage/shares` route | **Yes** | `_node_aliases()` / `_node_matches()` in `shares_store.py`; removed duplicate route | `61bb970` |
| 9 | Storage share token lost & stale toggle | Standby `POST`/`DELETE` wrote locally and got wiped by leader `/ha/sync` (`Ah-mj0xaENVXU369lJtAGQ`); `GET /storage/share` returned stale local state | **Yes** | Forward `POST`, `DELETE`, and `GET /storage/share` to active HA leader + token miss fallback; `storage.js?v=1.9.8` toggle lock | `0658e7f`, `a0a6b24` |
| 10 | Remote action `401` (`>24h`) | Freshness gate forced re-auth daily | **Yes** | Extended freshness gate `86400s` (24h) → `604800s` (7d); verified CF JWT still required | `c9c5f23` |
| 11 | Personal phone `Sign in` loop | Explicit `Sign in` reused stale `CF_Authorization` cookie; `v1.2.5` `/logout` hit `"No Access cookie found"` | **Yes** | `v1.2.6` expires only `CF_Authorization` on explicit tap and loads `/api/mobile/alerts` directly | `0be23de` |
| 12 | Mobile `doctor_fix` report unreadable | Raw white JSON dialog with ANSI escape codes | **Yes** | `v1.2.7` dark scrollable mobile cards, strips ANSI & ASCII rulers | `5d0bb80` |
| 13 | Vivo Y31 force-stops by `com.vivo.abe` | Vivo's App Behavior Engine force-stopped `com.termux` 8 times (`reason=10 subreason=21`) | **Yes** *(OS-level mitigation)* | `ps-adb-repair.timer` every 10 min on Mint: whitelist + appops + phantom killer off + `wifi_sleep_policy=2` + auto-restarts Bridge & Termux | `f253f31` |
| 14 | Tailscale `always_on_vpn_app` missing | Android didn't auto-reconnect Tailscale on Y31 or Realme after drops | **Yes** | `adb_remote.py` enforces `always_on_vpn_app=com.tailscale.ipn` (`lockdown=0`) + Tailscale whitelist/appops | `f253f31` |
| 15 | Accessibility duplicate entries | Both `/TailscaleAccessibilityService` and `/.TailscaleAccessibilityService` accumulated | **Yes** | `_merge_accessibility_services()` deduplicates cleanly, preserves other apps | `f253f31` |
| 16 | Realme `:8765` Bridge IPC hung (`504`) | `BridgeService` listener stopped responding after 3d 10h uptime | **Yes** | Bridge `v1.2.8` adds 60s `selfHealHandler` that rebinds `:8765` and refreshes 30m WakeLock | `f253f31` |
| 17 | Realme Camera2 `CAMERA_DISABLED` | ColorOS blocked camera/mic when `BridgeService` restarted while screen was locked (`mIsShowing=true`) | **No** *(Android OS rule)* | Unlock phone once and open Bridge app if restarted after reboot | — |
| 18 | Personal phone (`V2334`) lag & camera crashes | Old Termux cluster stack ran (`controller.py` 8h 27m CPU, `Thermal Status: 2`); 25-day uptime (`load avg 55.2`); Extended RAM swap (`5/8 GB`); `Link to Windows` (40.6h CPU); 84% disk full | **Partial** *(user device)* | Stopped old Termux processes (no uninstall/wipe); remaining tuning is manual on personal phone | — |

---

## Verified Data & Evidence

### Cluster Health Scorecard (`scripts/audit.sh --alert` on Mint)
```text
[PASS] HA leader lease                        leader 1579 True
[PASS] Node API                               HTTP 200
[PASS] App Router                             HTTP 200
[PASS] Phone node healthy (Vivo Y31)          API=200 HA=standby 1579 True
[PASS] Phone node healthy (Realme 5 Pro)      API=200 HA=standby 1579 True
[PASS] Auth blocks Cf-Ray without JWT         HTTP 401
[PASS] No secrets tracked in Git              clean
[PASS] Disk usage                             39%
[PASS] Log directory size                     17 MB
[PASS] Backup <26h (Mint)                     ps-backup-daily-20261227T214501Z.tar.gz.enc (12h old)
[PASS] Backup <26h (Vivo Y31)                 ps-backup-daily-20261227T214501Z.tar.gz.enc (0h old)
[PASS] Backup <26h (Realme 5 Pro)             ps-backup-daily-20261227T214501Z.tar.gz.enc (1h old)
[PASS] Live site: exambuddy                   HTTP 200
[PASS] Standby app copies answering           0 standby app copies configured
=== AUDIT SUMMARY: PASS=14 WARN=0 FAIL=0 ===
```

### Active Automation Schedules (Mint HP 14s)
- **Cron `15 3 * * *`:** `scripts/backup_cluster.py --tier daily --key-file /home/arnav/.ps_backup.key --verify-restore --ssh-port 8022 --copy-to u0_a244@100.85.108.5:PersonalServer/runtime/backups/ --copy-to u0_a266@100.73.52.72:PersonalServer/runtime/backups/`
- **Cron `15 4 * * *`:** `scripts/audit.sh --alert >> logs/audit.log 2>&1`
- **`systemd --user ps-watchdog.timer`:** every `30s` (`KillMode=process`) → `scripts/failsafe_watchdog.sh`
- **`systemd --user ps-adb-repair.timer`:** every `10min` (`KillMode=process`) → `scripts/adb_remote.py repair`
- **Android `ps-android-watchdog`:** every `60s` on Vivo Y31 and Realme 5 Pro → `scripts/failsafe_watchdog.sh`

### Key Measured Proofs
- **Backup verification (`ps-backup-daily-20261226T082501Z.tar.gz.enc`):** `561,856 bytes`, SHA-256 `eee6e2a1051cc694bd538eba78cd3902fd156ce9823f33bc908551520a6f6cd2`, `verify_restore: ok=true (21/21 JSON valid)`, matched on both Y31 and Realme.
- **Forced audit alert test:** `AUDIT_FORCE_FAIL=1` raised `audit:daily` (`critical`, `active`, exit `1`); clean rerun resolved it (`resolved`, exit `0`).
- **Deploy failsafe suite (`scripts/e2e_failsafe.sh`):** `PASS=7 FAIL=0` (good deploy, bad image, missing env var, bad health check, crash auto-rollback, valid leader lease, standby takeover; `exambuddy` remained HTTP `200`).
- **Storage share verification:**
  - All 5 pre-existing active shares went from `404 File not found` → `200` on plain `/share/<path>` across Mint, Y31, and Realme.
  - Standby toggle test (`0ms` delay): `POST ON → GET shared=True → DELETE OFF → GET shared=False`.
  - Unit tests: `pytest tests/storage/test_share_node_resolution.py tests/storage/test_storage_audit_fixes.py` → `7 passed`.
- **Self-heal unit tests:** `pytest tests/unit/test_adb_remote_self_heal.py` → `1 passed`.
- **Bridge `v1.2.8` rollout (cluster nodes only):**
  - Vivo Y31: `versionCode=20 (1.2.8)`, `processes_alive=true`, `:8765 pong`, `100%` battery, `27.9°C`.
  - Realme 5 Pro: `versionCode=20 (1.2.8)`, `processes_alive=true`, `:8765 pong`, `100%` battery, `26.9°C`; first `ps-adb-repair.timer` run automatically set `always_on_vpn_app=com.tailscale.ipn`.
- **Realme Camera2 live capture (unlocked):** `captured_frames: 42`, `audio_chunks_sent: 64` in `3s`, zero `CAMERA_DISABLED` or `AudioFlinger` errors.
- **Vivo Y31 `com.vivo.abe` history (`exit-info`):** 8 force-stops (`Dec 26 12:46, 12:56, 14:06, 15:21, 18:01, 18:06; Dec 27 20:17; Dec 28 15:03`), all `description=stop com.termux due to stop by com.vivo.abe`.
- **Personal phone (`V2334`) scan (snapshot before stopping Termux):** `up 25d 17h`, `load avg 21.83/54.47/55.20`, `Thermal Status: 2 (SKIN 43.0°C, CPU 57.1°C)`, `MemAvailable 1.32 GB / 7.6 GB`, `Swap 5.0 / 8.0 GB`, `/data 189/226 GB (84%)`, `App Cache 9.5 GB`. After stopping Termux: CPU idle jumped `110% → 453%`.

---

## Remaining Manual / Optional Items
1. **Vivo Y31:** Keep **Sleep standby optimization** OFF and **Suspend execution for cached apps** Disabled.
2. **Realme 5 Pro:** If `BridgeService` ever restarts after a reboot, unlock once and open **PersonalServer Native Bridge** so ColorOS grants Camera2/Mic access.
3. **`exambuddy` cross-node binding:** Rebind to `0.0.0.0:18000` on next redeploy (currently `127.0.0.1:18000` works on Mint `:8088` only).
4. **Cleanup:** Review/acknowledge 10 older `login:device:*` warnings; toggle `Resume` share OFF→ON once to collapse duplicate entries; decide on pre-existing local edit in `services/node-api/storage_features.py`.
5. **Personal phone (`V2334`, untouched):** Reboot once, disable Extended RAM, clear Camera internal cache in Settings, remove `~/.termux/boot/start-personalserver.sh` (or disable `Termux:Boot`), optionally restrict `Link to Windows` (`com.microsoft.appmanager`) and free storage below 80%.
