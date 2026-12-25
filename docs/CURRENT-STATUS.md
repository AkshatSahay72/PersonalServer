# PersonalServer — Current System Status & Verification Baseline

**Document Version:** 1.3.0  
**Verification Date:** December 25, 2026  
**Active Branch:** `development` / `main` (`9e18422`)  

> **Dec 25, 2026 Snapshot:** 3-node HA quorum (**Mint HP 14s** on `/mnt/DATA`, **Vivo Y31**, **Realme 5 Pro**) on `main` @ `9e18422` · **Vivo V2334** (`10BE3G0GNE0007P`) operates in **Alerts only** mode and is excluded from cluster updates, offline warnings, and storage placement · Bridge APK **`v1.2.4 (16)`** (non-debuggable, permanent signing key outside Git, accessibility `Bound` on Y31 & Realme) · Daily encrypted backups + SSH/ADB fallbacks verified · **Storage v2** simplified to unified cluster view (`384.2 GB free`), automatic placement with folder affinity, verified `copy`/`move`/`relocate` (**Change Node** in Properties), and `/storage/replicas` + `/storage/replication` proxying verified live.

---

## 1. Physical Node Inventory & Operational Status

| Node ID | Physical Device | OS & Platform | Location | Cluster Role | Tailscale IP | Operational Status |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **`server-mint-hp14s`** | HP 14s Laptop | Linux Mint x86_64 | Punjab | Primary Node API / Docker (`/mnt/ps-docker`) / Watchdog | `100.115.49.74:8080` | **ONLINE (`HEALTH=200`, `9e18422`)** |
| **`server-5387a86bf36116b1`** | Vivo Y31 | Android 11 (API 30), ARM64 | Gujarat (Remote) | Cluster Node (Bridge `v1.2.4`, Accessibility `Bound`) | `100.85.108.5:8080` | **ONLINE (`HEALTH=200`, `9e18422`)** |
| **`server-95bad5ff01424d4c8d184330d6d2e394`** | Realme 5 Pro | Android 11 (API 30), ARM64 | Gujarat (Remote) | Cluster Node (Bridge `v1.2.4`, Accessibility `Bound`) | `100.73.52.72:8080` | **ONLINE (`HEALTH=200`, `9e18422`)** |
| **`server-win-c03532e6881c`** (`aki-loq`) | Windows 11 Laptop | Windows 11 x86_64 | Punjab (Local) | On-Demand Heavy-Compute, Build & Docker Worker | `100.120.251.42` | **ONLINE (Tailscale)** |
| **`server-v2334-a531`** | Vivo V2334 (`10BE3G0GNE0007P`) | Android 16 (API 36), ARM64 | Punjab (Personal) | **Alerts only** (excluded from node updates, warnings, storage) | USB / Cloudflare Access | **PERSONAL PHONE (Excluded from cluster)** |

---

## 2. Active Software & Build Verification

| Component | Active Version | Verification Evidence |
| :--- | :--- | :--- |
| **Android Native Bridge APK** | `1.1.0` (code `10`) | Built via `gradlew assembleDebug` (3,294,393 bytes). SHA-256: `17F5C3359F76F0068E9FB88C929B8A831BC9FD11F313136AC49FF866AD24B46E`. Features: 30 FPS Camera2 streaming, instant camera flip, two-way duplex audio with volume slider, Tailscale accessibility failsafe, boot auto-start, Termux doctor healer, daily production sync, and custom vector launcher logo. Installed and physically verified on Vivo V2334. |
| **Camera2 720p/480p 30 FPS Video** | Active | Physically tested: 30 FPS Camera2 streaming with 15ms frame wait timeout; instant front/rear flip; clean release to `IDLE`. |
| **Dedicated Session WakeLock** | Active | `PersonalServer:CCTVSessionWakeLock` verified active during streaming sessions in `LiveMediaBridgeManager.java`. |
| **Standalone CCTV Web Viewer** | `1.0.0` | Accessible over Tailscale at `http://100.113.234.61:8080/cctv` and `/camera`. |
| **Universal Node Bootstrapper** | `0.1.0` | `bootstrap/*.sh` modular scripts verified via `tests/unit/test_bootstrapper.py`. |

---

## 3. Verified Test Suite Results

### 3.1 Unit Test Suite (`pytest`)
Ran on November 15, 2026:
- `tests/unit/test_native_android_bridge_lifecycle.py`: **2 passed**
- `tests/unit/test_e07_live_call.py`: **14 passed**
- `tests/unit/test_bootstrapper.py`: **6 passed**
- **Result:** **22 passed in 58.99s** (100% pass rate).

### 3.2 Physical Hardware Integration Test (`test_vivo_cctv_streaming.py`)
Tested directly on live Vivo V2334 hardware (`100.113.234.61:8080`):
- [PASS] Step 1: Start 720p CCTV session (`session_id` returned).
- [PASS] Step 2: Stream active verified (`status: ACTIVE`, `1280x720`, `15 FPS`).
- [PASS] Step 3: Single frame capture verified (390,770 bytes valid JPEG, SOI `\xff\xd8`, EOI `\xff\xd9`).
- [PASS] Step 4: MJPEG multipart boundary stream verified (`--frame` received).
- [PASS] Step 5: Dynamic camera flip to front (`camera_id: "1"`) verified.
- [PASS] Step 6: Stop CCTV session verified.
- [PASS] Step 7: Verified stream and hardware returned to `IDLE` state.
- **Result:** **ALL 7 CHECKS PASSED ON LIVE HARDWARE.**

### 3.3 Milestone M1 Investigation & Black Screen Resolution
Tested directly on live Vivo V2334 hardware (`100.113.234.61:8080`) on November 15, 2026:
- **Physical Sensor Verification:** Validated Camera2 HAL capture: single frame `631,819 bytes` JPEG (`\xff\xd8`), Shannon entropy `7.821 bits/byte` (exceeds theoretical 7.0 visual threshold, confirming crisp physical capture, not blank/black sensor frame).
- **Root Cause 1 (Stream Loop Termination Bug in Proxy):** In `controller/http/node_routes.py`, `handler.send_header("Connection", "close")` set internal `close_connection = True`, prematurely aborting the MJPEG streaming loop on the first iteration (0 bytes sent). Fixed by switching to explicit `stream_active = True` loop with socket error handling.
- **Root Cause 2 (SESSION_ALREADY_ACTIVE Handling):** Re-opening stream or clicking start when session was already running returned HTTP 400 `SESSION_ALREADY_ACTIVE`, causing UI to abort stream display. Handled gracefully across controller, node API, and frontends as HTTP 200 `ACTIVE`.
- **Root Cause 3 (Missing Watchdog Fallback):** Browser image tags don't throw `onerror` on hung or stalled MJPEG streams. Added a 2.5-second watchdog in `live_viewer.html` and `app.js` that automatically engages high-frequency frame polling (`/camera/frame` or `/hardware/live-call/frame`) as a fallback.
- **Physical Stream Verification:** Tested `GET /camera/stream` over Tailscale: HTTP 200 `multipart/x-mixed-replace; boundary=frame` continuous streaming verified (3 frames, 262,144 bytes in 5.14s). All 22 offline unit tests pass.

---

### 3.4 Milestone M3: Thermal Protection & Node Auto-Recovery Completed
Implemented and verified on November 16, 2026:
- **Thermal Protection Engine (`config/node_telemetry.py`):** Added `ThermalProtectionManager` with state machine (`NORMAL` <= 39°C, `WARM` 39.1-41.9°C, `THROTTLED` 42.0-44.9°C, `CRITICAL` >= 45.0°C).
- **Active Throttling & Cutoff (`agent/hardware/live_call.py`):** Proactive stream quality reduction to `360p` / `5 FPS` at 42°C, emergency hardware cutoff at 45°C with hysteresis cooldown lock until battery reaches <= 39°C. Rejects `START_LIVE_CALL` with HTTP 429 `THERMAL_COOLDOWN_ACTIVE` while cooling.
- **Autonomous Process Supervisor (`scripts/node_supervisor.py`):** Zero-dependency daemon providing automated health inspection and detached resurrection of dead daemons (`node-api` :8080, `node-worker`, `node-heartbeat`, `controller`, `app-router`) with anti-churn rate limiting.
- **Test Evidence:** 28/28 unit tests passing (100%) in `tests/unit/test_thermal_protection.py`, `tests/unit/test_node_supervisor.py`, and `tests/unit/test_e07_live_call.py`.

---

### 3.5 Android Companion App & Native Bridge v1.1.0 Final Stabilization
Implemented, compiled, and physically verified on November 17, 2026:
- **Tailscale Accessibility Service (`TailscaleAccessibilityService.java`):** Zero-touch, DPI/resolution-immune tunnel auto-reconnect via Compose hierarchy inspection and parent container ascension.
- **Termux Environment Healer (`TermuxRecoveryManager.java`):** Routes automatic node daemon repair through `bash scripts/doctor.sh fix`.
- **Daily Production Sync (`RecoveryCoordinator.java`):** Checks and pulls the authoritative production branch on app boot and every 24 hours.
- **30 FPS Low-Latency Camera & Audio Duplex (`LiveMediaBridgeManager.java`):** Boosted frame rate to 30 FPS across 720p/480p/360p presets, reduced loop sleep to 15ms, implemented instant camera flip (<150ms), and added two-way duplex audio with volume control.
- **Dedicated Vector Launcher Icon (`ic_launcher.xml`):** Custom server chassis branding with status LEDs.
- **Physical Test Evidence:** Verified on Vivo V2334 (Android 16); SHA-256 `17F5C3359F76F0068E9FB88C929B8A831BC9FD11F313136AC49FF866AD24B46E`.

---

### 3.6 December 2026 Upgrades: WebSocket Live Call, Protected Sharing & `akshatsahay.in`
Implemented and verified in December 2026 (`4e25141` through `639a2f1`):
- **WebSocket Multiplexed Live Call (`common/ws_protocol.py`):** Pure-stdlib RFC 6455 WebSocket endpoint (`/api/nodes/<id>/live-call/ws`) multiplexing `0x01` JPEG video, `0x02`/`0x03` PCM audio, and JSON controls; fixed `429` polling storms, added 250% Listen Boost + speaker volume, 24h CCTV timeout, media socket reconnect, and CPU-fallback thermal thresholds (`62°C / 70°C / 55°C`).
- **Storage, Previews & PIN Sharing (`shared_folder.html`, `storage.js`, `app.py`):** Centered shared folder explorer matching Storage UI, optional 4–18 char PIN/password protection, gallery-style prev/next navigation, live H.264 FFmpeg video transcode fallback, and `.docx`/`.pptx`/`.xlsx`/`.ipynb`/archive previewers.
- **Primary Domain Migration (`639a2f1`):** Updated `config/platform.yaml`, fallbacks, and `tests/unit/test_platform_config.py` from `akshatsahay.space` to **`akshatsahay.in`** (`33 passed in 1.46s`).

---

### 3.7 December 25, 2026: Storage Simplification, Audit Fixes & Cross-Node Relocation
Verified live on `main` @ `9e18422`:
- **Unified Simplified UI (`b7eb45a`, `b92c9e4`, `9e18422`):** Sidebar & mobile start screen limited to **Home**, **Recent**, **Pinned**, **Shared links**, **Trash**; removed `Storage: Auto` dropdown, **Large files**, **App Storage**, **Add shortcut**, and **Nodes** list. Restored row actions (`ZIP`/`Preview`/`Download`, `Share`, `Copy`, `Rename`, `Delete`, `Props`) in cluster mode and added a dedicated **Change Node** row in **Properties**.
- **Automatic Placement & Remote Free Space (`b7eb45a`, `de77f27`):** `_pick_storage_target_node()` excludes `server-v2334-a531` (`10BE3G0GNE0007P`), skips offline/`>= 90%` full nodes, keeps files in existing folders on the same node, and caches multi-chunk `upload_id` targets. Fixed `get_cluster_storage_nodes()` to compute remote `available` from `total - used` (**`384.2 GB free`** combined).
- **Verified Copy, Move & Cross-Node Relocate (`60719bd`, `6f0007f`):** Added `POST /storage/copy`, `POST /storage/move`, and `POST /storage/relocate` with no-overwrite (`409`) and verify-before-delete guarantees. Verified `Mint ↔ Vivo Y31` round-trip relocation live on temporary `ps_reloc_tmp`.
- **Audit Fixes & Cleanup (`4300d51`, `7b82592`, `ef8fe9d`):** Fixed missing `ensure_storage_root`, `BASE_DIR`, and `get_cluster_storage_nodes` bindings in `handle_storage_post`/`handle_storage_delete`; fixed undefined `parsed.query` in `handle_storage_delete`; proxied `/storage/replicas` and `/storage/replication` to holding nodes; revoked leftover share `THB8F4WWZyMQSSfU6bcs_w`; backed up storage metadata (`storage_meta_backup_20261224T235915Z.tar.gz`).
- **Regression Tests:** `tests/storage/test_storage_audit_fixes.py` (**5 passed in 0.20s**).

---

## 4. Known Gaps & Next Planned Phase

1. **All non-M5 milestones implemented & verified:** `M0`, `M1`, `M2`, `M3A` (SQLite WAL `controller/stores/sqlite_store.py`, monotonic HA lease deadlines `config/ha/models.py`, 5 MB log rotation, `failsafe_watchdog.sh`, test runner registration), `M3B`, `M4`, `M6`, and **Storage v2**. Fixed missing `import re` in `services/node-api/hardware_mixin.py` (caught by `scripts/run_tests.py --unit`: 366 → 367 passing, HA suite 33/33 passing, M3A/M3B/M4/M6/storage audit 17/17 passing).
2. **Optional QA follow-ups:**
   - Enable Chrome remote debugging (`chrome://inspect/#remote-debugging`) to run the real-browser Storage check (`1280×800` & `360×800`).
   - Update 3 older offline Java stub test harnesses (`test_e06_a`, `test_e06_b`, `test_native_android_bridge_lifecycle`) for the newly added `AlertsOnlyUI` / `AlertsNotifier` classes.
3. **Hardware Expansion & Edge AI (M5 — Future):** Onboard Raspberry Pi 5 (Ethernet + UPS) as always-on HA anchor, benchmark local SLM inference (`llama.cpp`), and optionally revisit archived ESP32-S3 / mmWave spatial sensing hardware.
