# PersonalServer — Codebase Map & Architecture Index

> **Purpose:** Fast navigation guide for developers and AI agents. Locate any subsystem, class, route, or test in one lookup instead of scanning thousands of lines.

---

## 1. Repository Layout

| Directory | Responsibility | Key Entrypoints / Classes |
| :--- | :--- | :--- |
| `services/node-api/` | Local Node API, Web Operations Console, Storage & Hardware Gateway (`:8080`) | `app.py` (`NodeAPIHandler`), `gateway_mixin.py` (`GatewayMixin`), `storage_mixin.py` (`StorageMixin`), `hardware_mixin.py` (`HardwareMixin`), `static/app.js`, `static/js/{jobs,storage,live_call}.js` |
| `controller/` | Master Controller Plane (`:8000`), Node Registry, Job Lifecycle, App Deployments | `controller.py`, `deployment_manager.py`, `leader_ranking.py`, `http/*.py`, `stores/*.py` |
| `config/` | HA Consensus, Node Telemetry, Cluster Config & Secrets | `ha_manager.py` (`HAManager`), `ha/{models,consensus_mixin,replication_mixin,monitor_mixin}.py`, `node_telemetry.py`, `node.conf`, `controller.json` |
| `agent/` | Node Worker Daemon, Job Executor, Hardware Managers & Platform Runtime | `node-agent.py`, `job_executor.py`, `local_worker.py`, `capability_prober.py`, `hardware/`, `device_runtime/` |
| `scheduler/` | 8-Stage Eligibility & Resource-Aware Workload Scheduler | `scheduler.py` |
| `router/` | Reverse Proxy App Router (`:8088`) | `app_router.py` |
| `scripts/` | Lifecycle & Self-Healing Tooling | `start.sh`, `stop.sh`, `doctor.sh`, `doctor.py` (`DiagnosticEngine`), `doctor_pkg/{utils,checks_mixin,recovery_mixin}.py`, `node_supervisor.py`, `run_tests.py` |
| `android/native-bridge/` | Android Foreground Bridge App (`com.personalserver.bridge` v1.1.0, `:8765`/`:8766`) | `BridgeActivity.java`, `LocalBridgeServer.java`, `RecoveryCoordinator.java`, `LiveMediaBridgeManager.java` |
| `tests/` | Automated Test Suites | `tests/ha/`, `tests/storage/`, `tests/controller/`, `tests/ui/`, `tests/unit/`, `tests/security/` |

---

## 2. Core Runtime Ports & Endpoints

- **`:8080` (`services/node-api/app.py`)** — Public/Tunnel-facing Web Console + `/storage/*` + `/hardware/*` + `/live-camera` + `/api/*` proxy
- **`:8000` (`controller/controller.py`)** — Cluster Controller REST API (`/nodes`, `/register`, `/heartbeat`, `/jobs`, `/apps`, `/ha/*`)
- **`:8088` (`router/app_router.py`)** — Deployed Application Reverse Proxy (`/apps/<name>/*`)
- **`:8765` / `:8766` (`com.personalserver.bridge`)** — Android Native Bridge (Camera2, Audio, WakeLock, Termux `RUN_COMMAND` recovery)
- **`:8022` (Termux `sshd`)** — Mesh SSH over Tailscale (`100.x.y.z`)

---

## 3. Critical Operational Rules

- **Zero External Databases / Heavy Runtimes:** Python 3.9+ stdlib only (`controller/stores/` atomic JSON).
- **Cluster Secrets:** `config/secrets/enrollment.token` MUST match across all nodes; `config/secrets/cloudflared.token` is replicated via HA sync.
- **Termux Go TLS:** `cloudflared` requires `SSL_CERT_FILE=/data/data/com.termux/files/usr/etc/tls/cert.pem` and `--protocol http2`.
- **Cloudflare 100 MB Upload Limit:** Files `> 90 MB` are automatically batched in 90 MB chunks by `services/node-api/static/app.js` and assembled by `StorageMixin` in `services/node-api/`.
