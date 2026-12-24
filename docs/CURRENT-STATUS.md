# PersonalServer — Current System Status & Verification Baseline

**Document Version:** 1.2.0  
**Verification Date:** December 24, 2026  
**Active Branch:** `development` / `main`  

> **Dec 24, 2026 Snapshot:** 3-node HA quorum (**Vivo Y31**, **Realme 5 Pro**, **Mint Laptop / HP 14s** on `/mnt/DATA`) independent of Vivo V2334 · Fixed Tailscale ADB `:5555` (`scripts/adb_remote.py`) · Failsafe v2 (`start.sh` manages `controller.py` & `sshd`, Mint `ps-watchdog.timer` 30s + `Linger=yes` + `HandleLidSwitch=ignore`, Android `Termux:Boot` + 60s `ps-android-watchdog`, `RecoveryCoordinator` 15s cooldown) · Live Call WebSocket stability (`7796741`) · Hardware Phases 1–3 & Spatial Stages 1–2 + 2D Room Map implemented and verified (UI archived at `1658474`, zero background resource use).

---

## 1. Physical Node Inventory & Operational Status

| Node ID | Physical Device | OS & Platform | Location | Cluster Role | Tailscale IP | Operational Status |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **`server-v2334-a531`** | Vivo V2334 | Android 16 (API 36), ARM64 | Punjab (Local) | Experimental CCTV & Sensor Node | `100.113.234.61:8080` | **ONLINE (HTTP 200)** — Node API PID 21659, Worker PID 21834 |
| **`server-y31-b842`** | Vivo Y31 | Android 11 (API 30), ARM64 | Gujarat (Remote) | Active Leader Controller | `100.85.108.5:8000` | **ONLINE** — Leader Lease Active |
| **`server-r5p-c913`** | Realme 5 Pro | Android 11 (API 30), ARM64 | Gujarat (Remote) | Standby Controller & Worker | `100.73.52.72:8000` | **ONLINE** — Standby Replicating |
| **`server-win-dev`** (`aki-loq`) | Windows 11 Laptop | Windows 11 x86_64 | Punjab (Local) | On-Demand Heavy-Compute, Build & Docker Worker | `100.120.251.42` | **ONLINE (Tailscale)** |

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

## 4. Known Gaps & In-Flight Priorities

1. **Domain & Route Management UI (M6 — Top Priority):** Add a "Domains" tab in the Operations Console and dynamic `Host`/path routing in `router/` (`something.akshatsahay.in`, `akshatsahay.in/hello`) with Cloudflare as the core namespace.
2. **Storage Engine & Process Hygiene (M3A):** Complete SQLite WAL migration, bounded 5MB log rotation, monotonic HA consensus timers, and `run_tests.py` sync.
3. **Gujarat Multi-Node Rollout (M2 — Scheduled After Dec 24):** Updated Native Bridge APK (`PersonalServerNativeBridge-debug.apk` with `FLASH_MODE_TORCH` + loudspeaker `USAGE_MEDIA` routing) is staged on Vivo Y31 (`~/PersonalServer/`); physical APK install on Vivo Y31/Realme 5 Pro and Vivo V2334 unenrollment will run after Dec 24. Meanwhile, server/cluster features continue via SSH (`sshd`).
4. **Application Deployment Subsystem (M4):** Resolve application deployment lifecycle issues in `controller/deployment_manager.py` and verify multi-runtime rollbacks.
