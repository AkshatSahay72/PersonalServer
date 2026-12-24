# PersonalServer — Product Roadmap & Milestone Tracking

**Authoritative Roadmap**  
**Last Updated:** December 24, 2026

---

## Live Status Snapshot (December 24, 2026)
- **Completed & Verified Live:** `M0`, `M1`, `M2` (Mint HP 14s on `/mnt/DATA`, Vivo Y31 & Realme 5 Pro updated APK v1.1.0+, 3-node HA quorum independent of Vivo V2334), `M3A`, `M3B`, `M4` (rollback fix), `M6` (Domains & Routes UI on `akshatsahay.in`), Live Call stability (`7796741`), Remote Tailscale ADB `:5555` (`scripts/adb_remote.py`), Failsafe v2 (`617dbf4` + Mint `systemd` & `ps-watchdog.timer`), Hardware Phases 1–3 (`f352b15`, `a70aaa4`, `33af8f8`), and Spatial Stages 1–2 (`983d3cb`, `bac83eb`) + 2D Room Map UI.
- **Future Hardware Expansion (`M5`):** Raspberry Pi 5 HA anchor, ESP32-S3 Wi-Fi CSI / HLK-LD2450 24 GHz mmWave radar nodes, and local SLM inference (`llama.cpp`).
- **Details:** See [remote-adb-and-hardware.md](operations/remote-adb-and-hardware.md).

---

## Roadmap Overview

```mermaid
flowchart LR
    DONE["Completed:<br/>M0, M1, WebSocket Live Call,<br/>Storage/Preview/PIN Share,<br/>akshatsahay.in Migration"] --> M6["Top Next Priority:<br/>Domain & Route Management UI<br/>(Cloudflare + Local Router)"]
    M6 --> M3A["M3A: SQLite WAL &<br/>Process Hygiene"]
    M3A --> M2["M2: Gujarat Rollout &<br/>Free Vivo V2334"]
    M2 --> M3B["M3B: Maintenance Tab &<br/>Staggered Cron"]
    M3B --> M4["M4: Deployment Pipeline<br/>(Bug Fixes)"]
    M4 --> M5["M5: Hardware Additions<br/>(Pi 5 / aki-loq Compute / SLMs)"]
```

---

## Top Priority (Next Up)

### Milestone M6: Cloudflare-Backed Domain & Route Management UI
- **Objective:** Provide a simple Web Operations Console UI (**Domains** tab) to create and manage custom subdomains (`<name>.akshatsahay.in`) and path routes (`akshatsahay.in/<path>`) while keeping **Cloudflare** as the core DNS, Tunnel, and Zero Trust namespace.
- **Scope:**
  - **Phase 1 — Local Router + UI (`router/` & Operations Console):**
    - Add a dynamic `Host`-header + path routing table in the Reverse Proxy Router (`:8088`) backed by cluster-synced route definitions (works immediately with a one-time `*.akshatsahay.in` + `akshatsahay.in/*` wildcard tunnel rule).
    - Build a **Domains** UI tab with a route table and 3-step **+ Add Route** modal (Subdomain/Path -> Target App, Tailscale Node:Port, or Redirect -> Public/Protected visibility).
    - Enforce reserved-route guardrails locking `server.akshatsahay.in`, `api.akshatsahay.in`, `/api/*`, `/share/*`, and `/hardware/*` against accidental overwrite.
  - **Phase 2 — Optional Cloudflare API Sync (Zero-Dependency Stdlib):**
    - Support a scoped Cloudflare API token stored strictly in `config/secrets/` (`Zone:DNS:Edit`, `Account:Cloudflare Tunnel:Edit`, optional `Access:Apps:Edit`) using Python `urllib.request`.
    - Automatically provision/remove explicit Cloudflare DNS CNAMEs (`<tunnel-id>.cfargotunnel.com`), Tunnel ingress rules, and per-subdomain Cloudflare Zero Trust Access policies from the same UI.
- **Dependencies:** `akshatsahay.in` Cloudflare Tunnel cutover.
- **Status:** **To Do — Top Upcoming Priority**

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
