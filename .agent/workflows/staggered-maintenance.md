# Workflow: Staggered Rolling Maintenance & Centralized Updates

This workflow orchestrates daily automated maintenance, health diagnostics, log rotation, and stable code updates across heterogeneous cluster nodes without causing simultaneous downtime or cluster-wide failure.

---

## 1. Core Principles

1. **Zero Simultaneous Downtime (Staggered Execution):** Nodes must never run maintenance, restarts, or updates concurrently. Maintenance windows are staggered across distinct time slots or dynamically offset using a deterministic hash of the Node ID.
2. **Canary Validation Gate:** Updates (`git pull origin main`) roll out to an experimental/canary node first. Only if the canary reports `HEALTHY` for a verification window does the rollout proceed to controller and standby nodes.
3. **Structured Audit Trail:** Every maintenance run must record a chronological JSON/plain-text audit log detailing operations performed, disk space reclaimed, services restarted, and pre/post health verification.
4. **Autonomous Rollback on Failure:** If a service fails to return to `HEALTHY` after an update, the maintenance engine automatically rolls back to the previous stable git commit and restores working state.

---

## 2. Staggered Node Schedule Matrix (Minimum 2-Hour Interval)

Each node is assigned an isolated maintenance window with **at least a 2-hour interval** between executions, ensuring no overlapping resource contention or cascading cluster downtime:

| Node ID | Device | Current Role | Scheduled Window | Gap Before Next | Notes |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **`server-v2334-a531`** | Vivo V2334 | Canary / On-Demand CCTV | **01:00 – 01:30** | **2.5 hours** | Temporary device; decommissioned once M2 verified. |
| **`server-r5p-c913`** | Realme 5 Pro | Standby Controller / Worker | **03:30 – 04:00** | **2.0 hours** | Permanent mobile edge node. |
| **`server-y31-b842`** | Vivo Y31 | Active Master Controller | **06:00 – 06:30** | **2.0 hours** | Always updates last so Standby is ready. |
| **`server-win-dev`** | Windows 11 PC | Build & Heavy Worker | **08:30 – 09:00** | — | High-performance compute & container host. |

---

## 3. Maintenance Execution Sequence (Per Node)

When the scheduled maintenance trigger fires on a node, it executes the following 6-phase pipeline:

```mermaid
flowchart TD
    START["1. Pre-Check Phase<br/>Verify Node Healthy & Battery > 20%"] --> AUDIT_START["Record START Event in maintenance.log"]
    AUDIT_START --> LOG_PRUNE["2. Storage Maintenance<br/>Rotate Logs > 5MB & Clear Stale Sockets"]
    
    LOG_PRUNE --> BENCHMARK["3. Dynamic Capability Benchmark<br/>(CPU math, Docker cgroups, RAM bandwidth)"]
    BENCHMARK --> ASSIGN_ROLE["Update Dynamic Role Score & Capabilities"]
    
    ASSIGN_ROLE --> UPDATE_CHECK{"4. Update Check<br/>Pull Stable 'main'?"}
    
    UPDATE_CHECK -- Yes --> GIT_PULL["Git Fetch & Pull (Fast-Forward Only)<br/>Record Previous SHA"]
    GIT_PULL --> POST_PULL_VERIFY{"Unit Tests &<br/>Syntax Check Pass?"}
    POST_PULL_VERIFY -- No --> ROLLBACK["Git Reset --hard Previous SHA<br/>Log UPDATE_FAILED"]
    ROLLBACK --> DOCTOR_FIX
    POST_PULL_VERIFY -- Yes --> RESTART_SERVICES["Rolling Restart of Services"]
    RESTART_SERVICES --> DOCTOR_FIX
    
    UPDATE_CHECK -- No --> DOCTOR_FIX["5. Self-Healing Phase<br/>Run scripts/doctor.sh fix"]
    
    DOCTOR_FIX --> HEALTH_GATE{"6. Post-Verification Gate<br/>HTTP /health == 200 OK?"}
    HEALTH_GATE -- Passed --> AUDIT_SUCCESS["Log SUCCESS to maintenance.log<br/>Report Telemetry to Controller"]
    HEALTH_GATE -- Failed --> ALARM["Log CRITICAL_FAILURE<br/>Trigger Dashboard Alert"]
```

---

## 4. Dynamic Capability & Performance Benchmark Phase

To ensure tasks are routed to hardware best suited to execute them, nodes run a lightweight (10-second) performance test during maintenance only:

1. **CPU Compute Benchmark:** Computes a fixed-iteration floating-point and integer math benchmark (measuring execution duration in milliseconds).
2. **Docker / Container Availability Check:** Tests for Docker socket and kernel cgroups (`docker info` or `cgroup` filesystem check).
   - Evaluates: `true` on Windows PC & Linux; `false` on unrooted Android.
3. **Memory & I/O Latency:** Measures RAM allocation speed and local storage write throughput.
4. **Hardware Sensing Check:** Verifies Camera2 HAL and AudioRecord availability via `LocalBridgeServer` (:8765).

### Dynamic Role Scoring Output:
Based on the benchmark result, the node updates its profile in the cluster:
* **`heavy-compute`** (Docker: YES, CPU duration < 500ms) ➔ Assigned containerized applications & compilation jobs.
* **`controller-master`** (Network stability > 99%, Uptime score high) ➔ Eligible for leader election.
* **`edge-worker`** (CPU duration 500ms–2500ms, Docker: NO) ➔ Lightweight Python microservices & scheduled jobs.
* **`sensor-cctv`** (Camera2: YES) ➔ Available for on-demand live vision streaming.

---

## 4. Maintenance Audit Log Format

All actions are appended to `storage/logs/maintenance.log` (and reported to the Controller in the next heartbeat) using structured format:

```text
[2026-11-18 03:05:12] [server-v2334-a531] [MAINT_START] Trigger: daily_cron (slot 03:00)
[2026-11-18 03:05:13] [server-v2334-a531] [LOG_ROTATE] Truncated node-api.log (8.4MB -> 1.0MB). Reclaimed 7.4MB.
[2026-11-18 03:05:15] [server-v2334-a531] [GIT_UPDATE] Updating 335f3e5..fde9655 (branch: main). Fast-forward OK.
[2026-11-18 03:05:18] [server-v2334-a531] [DOCTOR_FIX] Stale PID cleaned (PID 2145). Resurrected node-worker.
[2026-11-18 03:05:22] [server-v2334-a531] [HEALTH_CHECK] Node API (:8080) OK, Worker OK, Tailscale (100.113.234.61) OK.
[2026-11-18 03:05:23] [server-v2334-a531] [MAINT_COMPLETE] Status: HEALTHY. Duration: 11.2s.
```

---

## 5. Centralized One-Touch Update Orchestration

From the central Controller UI or CLI, an operator can trigger or preview a rolling cluster update:

```bash
# Preview update status across all nodes
python controller/cli.py cluster check-updates

# Trigger rolling update across cluster (staggered sequentially)
python controller/cli.py cluster rolling-update --branch main --wait-between 180
```
