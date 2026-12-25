# PersonalServer — Product Roadmap & Milestone Tracking

**Authoritative Roadmap**  
**Last Updated:** December 25, 2026

---

## Live Status Snapshot (December 25, 2026)
- **Completed & Verified Live (`main` @ `9e18422`):**
  - `M0`, `M1`, `M2` (Mint HP 14s on `/mnt/DATA`, Vivo Y31 & Realme 5 Pro on Bridge `v1.2.4 (16)` non-debuggable APK, accessibility `Bound` on both, 3-node HA quorum independent of personal phone Vivo V2334 / `10BE3G0GNE0007P`).
  - `M3A` (partial: bounded 5 MB log rotation, `failsafe_watchdog.sh` with exponential backoff + self-guard timers, encrypted daily backups `backup_cluster.py` + `restore_node.py` verified on both Y31 & Realme, disk usage guards 80%/90%; SQLite WAL & monotonic HA still optional/planned).
  - `M3B` (Maintenance tab, shared Warnings & Login Activity engine `config/warnings_engine.py`, `AlertsOnlyUI` in `com.personalserver.bridge`, global CF Access RS256 JWT enforcement on `Cf-Ray`/proxied headers, SSH/ADB remote action fallbacks).
  - `M4` (Docker on Mint `/mnt/ps-docker`, udocker on phones, rollback fix, `akshatsahay.in/app/*` routing).
  - `M6` (Domains & Routes UI on `akshatsahay.in`).
  - **Storage v2 Simplification & Audit (Dec 25, 2026):** Unified cluster view (`GET /storage/cluster/list`), simplified sidebar (`Home`, `Recent`, `Pinned`, `Shared links`, `Trash`), automatic placement (`_pick_storage_target_node()` with folder affinity, `< 90%` guard, and personal-phone exclusion), remote free-space calculation (`384.2 GB free` across cluster), verified `POST /storage/copy`, `POST /storage/move`, and cross-node `POST /storage/relocate` (**Change Node** row in Properties), fixed `ensure_storage_root` / `BASE_DIR` / `get_cluster_storage_nodes` / `parsed.query` bugs, and verified `/storage/replicas` & `/storage/replication` proxying (`tests/storage/test_storage_audit_fixes.py`).
  - Live Call WebSocket stability (`7796741`), Remote Tailscale ADB `:5555` (`scripts/adb_remote.py`), Hardware Phases 1–3, and Spatial Stages 1–2 (UI archived, zero background resource use).
- **Next Planned Phase (`M5` & Remaining Hardening):** See [Next Planned Phase & Features](#next-planned-phase--features) below.
- **Details:** See [remote-adb-and-hardware.md](operations/remote-adb-and-hardware.md).

---

## Roadmap Overview

```mermaid
flowchart LR
    DONE["Completed:<br/>M0, M1, M2, M4, M6,<br/>Alerts & Bridge v1.2.4,<br/>Storage v2 & Cross-Node Relocate"] --> NEXT["Next Hardening:<br/>SQLite WAL, Monotonic HA,<br/>Real-Browser & Fault Tests"]
    NEXT --> M5["M5: Hardware Expansion<br/>(Raspberry Pi 5 Anchor,<br/>Wi-Fi CSI / mmWave, Local SLMs)"]
```

---

## Next Planned Phase & Features

### 1. Core Hardening (M3A Completed — Optional Follow-ups)
- **SQLite WAL Storage Engine (ADR-008) — Completed:** `controller/stores/sqlite_store.py` verified (`tests/unit/test_m3a_hygiene_and_sqlite.py`).
- **HA Monotonic Clock Consensus — Completed:** `config/ha/models.py` uses `time.monotonic()` lease deadlines (`tests/ha/test_ha_failover.py`, `test_j6_quorum_consensus.py`, `test_ha_safety_corrections.py`: **33 passed**).
- **Test Suite Hygiene — Completed:** All test files registered in `scripts/run_tests.py` (added `tests/storage/test_storage_audit_fixes.py`); fixed missing `import re` in `services/node-api/hardware_mixin.py` (`test_native_android_microphone.py`: **9 passed**).
- **Remaining Optional QA:**
  - Real browser check of the Storage UI at Desktop (`1280×800`) and Mobile (`360×800`) with console error audit (requires Chrome remote debugging enabled at `chrome://inspect/#remote-debugging`).
  - Update the 3 older offline Java stub test harnesses (`test_e06_a`, `test_e06_b`, `test_native_android_bridge_lifecycle`) to include stubs for `AlertsOnlyUI` / `AlertsNotifier`.
  - Controlled fault-injection tests (offline node, full node `>= 90%`, leader change during upload, share-link expiry rollover).
- **Status:** **Completed (Optional QA Remaining)**

### 2. Milestone M5: Future Hardware Expansion & Edge AI
- **Raspberry Pi 5 HA Anchor:** Onboard a Raspberry Pi 5 on Ethernet + UPS as the central always-on HA cluster anchor using the Universal Bootstrapper (`bootstrap/`).
- **Local SLM / Edge AI Inference:** Benchmark lightweight local SLM inference (e.g. `llama.cpp`) on x86_64 (`aki-loq` / Mint) and Raspberry Pi 5 nodes.
- **Spatial Sensing Hardware (Optional, Currently Archived):** ESP32-S3 Wi-Fi CSI / HLK-LD2450 24 GHz mmWave radar nodes when ready to re-enable the archived 2D Room Map UI.
- **Status:** **Future Exploration**

---

## Completed Milestones & Recent Deliveries

### Milestone M0: Project Intelligence & Documentation Foundation
- **Objective:** Establish a permanent project documentation system, project rules, workflows, and PRD to ensure consistent, autonomous development.
- **Scope:**
  - Repository reconnaissance and technical assessment.
  - Authoritative documentation (`AGENTS.md`, `.agent/rules/`, `.agent/workflows/`, `docs/`).
  - Architecture Decision Records (`docs/DECISIONS.md`) and Requirements Traceability Matrix (`docs/REQUIREMENTS.md`).
- **Status:** **Completed**

### Milestone M1: CCTV & Camera Dashboard Integration
- **Objective:** Embed the live 720p/480p Camera2 video stream and controls directly into the central Operations Dashboard (`server.akshatsahay.in` / `:8080`).
- **Scope:**
  - Live CCTV viewer panel in `services/node-api/static/` with Front/Rear camera flip, resolution selector (`720p`/`480p`/`360p`), and snapshot download.
  - Real-time telemetry overlay and strict on-demand hardware release to `IDLE`.
  - Native Bridge companion APK v1.0.9 / v1.1.0 with battery optimization exemption.
- **Status:** **Completed**

### Live Call / CCTV WebSocket Core, Storage & Domain Migration (Dec 2026)
- **WebSocket Multiplexed Live Call (`common/ws_protocol.py`, `hardware_mixin.py`, `gateway_mixin.py`, `live_call.js`):**
  - Pure-stdlib RFC 6455 WebSocket multiplexing video (`0x01`), two-way PCM audio (`0x02`/`0x03`), and control frames over a single persistent connection, eliminating HTTP `429` storms and toggle disconnects.
  - Added 250% Listen Boost (`GainNode` + `DynamicsCompressorNode`), phone speaker volume slider, CCTV node quick-switch, 24-hour (`86400s`) session timeout, media stream auto-reconnect, and CPU-fallback thermal thresholds (`62°C / 70°C / 55°C`).
- **Storage, Document Preview & Protected Sharing (`shared_folder.html`, `storage.js`, `app.py`):**
  - Unified `shared_folder.html` explorer UI with Storage, centered layout, and optional 4–18 char PIN/password protection + tokenized URLs.
  - Added live H.264 FFmpeg video transcoding fallback for HEVC/unsupported videos, gallery-style prev/next navigation, and Google Classroom-style previewers (`.docx`, `.pptx`, `.xlsx`/`.csv`, `.ipynb`, archives, and Google Viewer).
- **Primary Domain Migration (`config/platform.yaml`):**
  - Migrated canonical platform domain from `akshatsahay.space` to **`akshatsahay.in`** (`server.akshatsahay.in`, `api.akshatsahay.in`).
- **Status:** **Completed**

---

## Remaining Active & Scheduled Milestones

### Milestone M3A: Storage Engine Evolution & Process Hygiene
- **Objective:** Guarantee 100% test suite consistency, multi-process crash-proof database safety, storage exhaustion protection, and clock drift immunity.
- **Scope:**
  - **Thermal Protection & Process Supervision (Done):** Active thermal throttling/cutoff (`node_telemetry.py`) and autonomous detached daemon resurrection (`node_supervisor.py`).
  - **Test Suite Hygiene (To Do):** Register `tests/ha/test_cloudflared_token_sync.py` in `scripts/run_tests.py` and update remaining legacy `tests/routing/` assertions.
  - **Bounded 5MB Log Rotation (To Do):** Implement `RotatingFileHandler(maxBytes=5MB, backupCount=3)` across `app.py`, `node-agent.py`, and `scripts/start.sh` to prevent `ENOSPC` disk saturation.
  - **SQLite WAL Storage Migration (ADR-008) (To Do):** Evolve core persistent stores (`nodes`, `jobs`, `apps`, `leases`) from atomic JSON files to Python's built-in `sqlite3` in WAL mode (`PRAGMA journal_mode=WAL;`).
  - **HA Monotonic Clock Consensus (To Do):** Switch lease duration and heartbeat timers in `config/ha_manager.py` from `time.time()` to `time.monotonic()`.
- **Dependencies:** M1.
- **Status:** **In Progress (Thermal & Supervisor Done; SQLite WAL, Log Rotation & Monotonic HA Pending)**

---

### Milestone M2: Cross-Device Rollout & Freeing Vivo V2334
- **Objective:** Complete production rollout across Gujarat nodes (Vivo Y31 & Realme 5 Pro) and gracefully unenroll Vivo V2334 so the personal daily phone is freed from cluster duty.
- **Scope:**
  - Sync latest `main` (`akshatsahay.in` + WebSocket Live Call) across **Vivo Y31** (`server-y31-b842`) and **Realme 5 Pro** (`server-r5p-c913`).
  - **APK Install Window (After Dec 24):** Install updated Native Bridge APK (`PersonalServerNativeBridge-debug.apk`, already staged on Vivo Y31 at `~/PersonalServer/` with `FLASH_MODE_TORCH` and loudspeaker `USAGE_MEDIA` + `setSpeakerphoneOn(true)`) on Gujarat nodes once physical access is available after Dec 24.
  - Verify Master Controller lease on Vivo Y31 and Standby replication on Realme 5 Pro over Tailscale, plus Termux battery/WakeLock persistence.
  - **Decommission Experimental Node:** Gracefully unenroll Vivo V2334 from cluster duty and stop background daemons.
- **Dependencies:** M3A.
- **Status:** **Deferred to After Dec 24 (APK staged on Vivo Y31; Realme 5 Pro & V2334 Unenrollment Pending)**

---

### Milestone M3B: Cluster Observability & Staggered Maintenance
- **Objective:** Deploy centralized dashboard observability and automated daily staggered maintenance across permanent cluster nodes.
- **Scope:**
  - **Dashboard Maintenance & Logs Tab:** Dedicated Operations Console tab showing `maintenance.log`, isolated `error.log`, cluster git commit status, benchmark scorecards, and one-touch rolling update.
  - **Staggered Rolling Maintenance (>= 2hr Interval):** Daily maintenance across permanent nodes (Realme 5 Pro, Vivo Y31, Windows 11 Laptop `aki-loq`) with rollback on failure.
  - **Dynamic Role Benchmarking:** Automated 10-second benchmark to dynamically tag nodes (`heavy-compute` on `aki-loq` laptop, `controller-master` on Y31, `edge-worker` on R5P).
- **Dependencies:** M2.
- **Status:** **Scheduled**

---

### Milestone M4: Application Deployment Pipeline Reconfiguration
- **Objective:** Audit, reconfigure, and resolve existing bugs in the multi-runtime application deployment subsystem (`controller/deployment_manager.py`).
- **Scope:**
  - Isolate and fix reported deployment failure bugs.
  - Ensure clean atomic rollbacks when health checks fail, powered by SQLite transactional state.
  - Verify container and native Python application deployment across permanent nodes (including Docker workloads on `aki-loq`).
  - Establish automated deployment regression test suite.
- **Dependencies:** M3B.
- **Status:** **Scheduled**

---

### Milestone M5: Future Hardware Expansion & Edge AI
- **Objective:** Expand compute capacity with dedicated Linux/Raspberry Pi hardware and integrate the Windows 11 laptop (`aki-loq`) for heavy-compute and local SLM/AI workloads.
- **Scope:**
  - **Windows 11 Laptop Node (`aki-loq`, `100.120.251.42`, x86_64):** On-demand heavy-compute worker for Docker-containerized apps, FFmpeg media transcoding, Android APK builds, and local LLM/SLM inference.
  - **Raspberry Pi 5 Anchor:** Onboard Raspberry Pi 5 on Ethernet + UPS as central high-availability cluster anchor using Universal Bootstrapper (`bootstrap/`).
  - **Local SLM Inference:** Benchmark lightweight local SLM inference (e.g., `llama.cpp`) on x86_64 (`aki-loq`) and Raspberry Pi 5 nodes.
- **Dependencies:** M4.
- **Status:** **Future Exploration**
