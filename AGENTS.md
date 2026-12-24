# PersonalServer — Agent Instructions & Operating Rules

> **Primary Instruction File for Antigravity & AI Development Agents**  
> **Status:** Active  
> **System Architecture:** Distributed Edge Computing & Personal Infrastructure Platform  
> **Current Milestone:** `M0 — Project Intelligence & Documentation Foundation` (Transitioning to `M1`)

---

## 1. What PersonalServer Is

PersonalServer is a private, lightweight, zero-external-dependency self-hosted personal infrastructure platform. It transforms heterogeneous personal devices—such as Android smartphones (via Termux), Raspberry Pis, Linux servers, and Windows development PCs—into an autonomous personal server cluster.

### Core Architecture Reality
- **Zero Heavy Runtimes:** Core controller, agent, consensus engine, and storage subsystems run exclusively on the **Python 3.9+ standard library**.
- **Geographically Distributed Topology:** Nodes operate across distant locations (e.g., test node Vivo V2334 in Punjab; active controller Vivo Y31 and worker Realme 5 Pro in Gujarat) connected via **Tailscale WireGuard Mesh** (`100.x.y.z`).
- **External Ingress:** Cloudflare Tunnel + Cloudflare Zero Trust Access (`*.akshatsahay.space`) provides secure operator access from any browser without exposing router ports.
- **Android Native Bridge (`com.personalserver.bridge`):** Java foreground service bridging Android platform capabilities (Camera2 720p streaming, audio, sensors, WakeLock) to unprivileged Termux Python processes over loopback (`:8765`, `:8766`).
- **CCTV Role:** On-demand live video streaming inspection feature within the server ecosystem. **Not** a 24/7 NVR recording appliance; hardware is strictly released to `IDLE` when not in use.

---

## 2. Master Principles & Non-Negotiable Rules

Every agent operating in this repository **must strictly observe** the following rules:

1. **Inspect Before Modifying:** Never assume the state of code, git branches, or physical devices. Always inspect files and verify real runtime processes first.
2. **Never Rewrite Working Code:** Prefer minimal, targeted changes. Do not discard working architecture without a demonstrated failure and user approval.
3. **No Heavy External Dependencies:** Never introduce external databases (PostgreSQL, MySQL, Redis, MongoDB) or heavy message queues into core cluster state. Use Python standard library atomic JSON stores.
4. **No Docker / Containers on Android:** Unrooted Android/Termux does not support kernel cgroups. Never attempt to run Docker daemons on Android. Containerized workloads are scheduled exclusively on Linux/Windows nodes.
5. **No Public Port Forwarding:** Never require opening home router WAN ports or UPnP. All networking must remain behind Tailscale and Cloudflare Zero Trust.
6. **No Cloud Vendor Lock-In:** Core cluster services must never depend on AWS, GCP, or Azure services to function.
7. **Strict Multi-Tier Verification Gate:** Never declare a feature or bug fix "Done" without test evidence:
   - Automated offline tests (`pytest`).
   - Physical device command verification (real PID, listening port, HTTP 200 payload).
   - End-to-end stream or payload confirmation with exact timestamps.
   - Clean git status and commit.
8. **Distinguish Verified Facts vs. Assumptions:** Clearly label what has been proven by physical device output versus what is theoretical.

---

## 3. Repository Structure & Key Locations

```text
PersonalServer/
├── AGENTS.md                                # This authoritative instruction file
├── README.md                                # Public project overview & quickstart
├── pyproject.toml                           # Python project configuration & pytest settings
│
├── .agent/                                  # Machine-readable development policies
│   ├── rules/                               # Rules for context, coding, security, and workflow
│   └── workflows/                           # Standard operational workflows
│
├── docs/                                    # Authoritative Project Documentation
│   ├── PROJECT.md                           # Long-term vision, philosophy, and boundaries
│   ├── PRD.md                               # Master Product Requirements Document
│   ├── ARCHITECTURE.md                      # System architecture, data flows, and subsystem maps
│   ├── ROADMAP.md                           # Milestone tracking (M0 through M5)
│   ├── CURRENT-STATUS.md                    # Verified capabilities, test evidence, known gaps
│   ├── DECISIONS.md                         # Architecture Decision Records (ADRs)
│   ├── REQUIREMENTS.md                      # Traceability matrix (CAM-xxx, NODE-xxx)
│   ├── SECURITY.md                          # Threat model, token handling, network boundaries
│   ├── TEST-PLAN.md                         # Automated, physical, and integration test protocols
│   └── features/                            # Deep-dive feature specifications
│
├── agent/                                   # Node Agent & runtime executors
│   ├── device_runtime/                      # Android & Linux hardware capability providers
│   ├── hardware/                            # Camera, microphone, speaker, live call managers
│   └── node-agent.py                        # Node lifecycle, heartbeats, and metrics reporter
│
├── android/                                 # Android companion applications
│   └── native-bridge/                       # Active companion app (com.personalserver.bridge)
│
├── bootstrap/                               # Universal Node Bootstrapper V0.1 (detect, install, config)
│
├── config/                                  # Configuration, HA manager, platform mappings
│   ├── ha_manager.py                        # Active-Standby consensus & term election
│   ├── node_telemetry.py                    # Battery, CPU thermal, WiFi telemetry
│   └── release.conf                         # Staged release definitions
│
├── controller/                              # Master Controller Plane
│   ├── controller.py                        # REST API, node registry, and state management
│   ├── deployment_manager.py                # Multi-runtime application deployment lifecycle
│   ├── leader_ranking.py                    # HA performance scoring & cooperative handover
│   └── stores/                              # Atomic read-modify-write JSON stores
│
├── router/                                  # Reverse Proxy Router (:8088 / :8080)
├── scheduler/                               # Universal Scheduler (8-stage eligibility pipeline)
├── scripts/                                 # Lifecycle scripts (start.sh, status.sh, doctor.py)
├── services/node-api/                       # Local Node API server & Web Console (:8080)
│   ├── app.py                               # Node API routes & media stream proxy
│   └── static/                              # Web Operations Console & CCTV viewer
│
└── tests/                                   # Test suites (unit, integration, canary, ha)
```

---

## 4. Current Milestone Priorities

1. **M0 — Project Intelligence & Documentation Foundation (Completed):**
   - Established `AGENTS.md`, `.agent/rules/`, `.agent/workflows/`, and `docs/`.
2. **M1 — CCTV & Camera Dashboard Integration (Completed & Stabilized on V2334):**
   - Embedded live 720p/480p Camera2 video feed and controls directly into central Operations Dashboard (`:8080`).
3. **M3A — Storage Engine Evolution & Process Hygiene (Immediate Active Priority):**
   - Register missing test in `scripts/run_tests.py` (restore 100% green test pass rate).
   - Enforce bounded 5MB log rotation across all daemons (prevent disk full `ENOSPC`).
   - Migrate stores (`nodes`, `jobs`, `apps`, `leases`) to built-in `sqlite3` WAL mode (ADR-008).
   - Switch HA consensus leases in `ha_manager.py` to `time.monotonic()`.
4. **M2 — Cross-Device Gujarat Rollout & Free Vivo V2334 (Fast-Tracked Priority):**
   - Deploy finalized Native Bridge APK v1.1.0 to Gujarat nodes (Vivo Y31, Realme 5 Pro).
   - Hand over master controller lease to Vivo Y31 and standby to Realme 5 Pro over Tailscale.
   - Decommission and unenroll Vivo V2334 from cluster duty, freeing the user's personal daily phone!
5. **M3B — Cluster Observability & Staggered Maintenance:**
   - Embed dedicated "Maintenance & Logs" tab in Operations Console (separate audit and error logs).
   - Configure >= 2-hour staggered maintenance cron with 10s dynamic role benchmarking.
6. **M4 — Deployment Pipeline Fixes:**
   - Reconfigure and resolve application deployment bugs in `controller/deployment_manager.py`.
   - Leverage SQLite transactions for atomic rollbacks when health checks fail.
7. **M5 — Future Hardware Expansion (Raspberry Pi 5 / SLMs):**
   - Onboard Raspberry Pi 5 with Ethernet + UPS as central high-availability cluster anchor.

---

## 5. Three-Branch Git Strategy & Node Auto-Sync Policy

The repository operates on exactly **3 standard branches**:

1. **`main` (Production):**
   - The authoritative production branch running on all cluster nodes (Punjab Vivo V2334, Gujarat Vivo Y31, Gujarat Realme 5 Pro).
   - Contains only verified, stable code. Direct commits or unreviewed pushes are forbidden.
   - **Cluster Auto-Sync:** Android companion app (`com.personalserver.bridge` v1.1.0) automatically triggers an update check and pull against `main` on app startup and every 24 hours via `RecoveryCoordinator.java` (`OP_PULL_PRODUCTION`), guaranteeing zero-configuration cluster-wide consistency.
2. **`development` (Staging & Feature Integration):**
   - The primary trunk for day-to-day engineering. All bug fixes, feature milestones (M4, M2), and subsystem updates are developed and verified here.
   - Merged into `main` only after 100% automated test passing and physical node verification.
3. **`experimental` (Research Sandbox & Spikes):**
   - Exploratory sandbox for prototyping new concepts, hardware experiments, or risky architecture spikes without affecting `development` or `main`.
   - Viable features are cleaned up and merged into `development`.

---

## 6. Development Workflow Overview

Every significant feature must follow the 11-stage pipeline:
```text
IDEA ➔ REQUIREMENTS ➔ PRD SPEC ➔ ARCHITECTURE REVIEW ➔ IMPLEMENTATION PLAN
  ➔ USER APPROVAL ➔ IMPLEMENTATION ➔ AUTOMATED TEST ➔ PHYSICAL TEST
    ➔ DOCS UPDATE ➔ RELEASE
```

For bug fixes and small improvements, always isolate the bug with an automated test before applying minimal, targeted code changes.

Refer to:
- `.agent/rules/development-workflow.md`
- `docs/PRD.md`
- `docs/ARCHITECTURE.md`
- `docs/CURRENT-STATUS.md`
