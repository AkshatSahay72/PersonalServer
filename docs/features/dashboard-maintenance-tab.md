# Feature: Operations Dashboard — Maintenance, Logs & Updates Tab

**Subsystem:** Web Operations Interface (:8080) & Central Controller Management  
**Status:** Authoritative Architectural Specification  
**Current Milestone:** M3 (Node Health, Self-Healing & Observability)  

---

## 1. Overview & Purpose

The Operations Dashboard (`server.akshatsahay.space` / `http://<node-ip>:8080`) serves as the single pane of glass for managing the PersonalServer cluster. To eliminate the need for manual SSH sessions or terminal inspection on mobile devices, this feature introduces a dedicated **"Maintenance & Logs"** tab within the interface.

This tab provides operators with complete visibility into daily maintenance actions, real-time error traces, cluster-wide git versions, dynamic hardware benchmarks, and a centralized one-touch rolling update trigger.

---

## 2. Dashboard Interface Architecture

The tab is organized into four distinct panels:

```text
+------------------------------------------------------------------------------------------+
|  PERSONALSERVER OPERATIONS CONSOLE                                                       |
|  [ Nodes ]  [ CCTV Live ]  [ Deployments ]  [ ★ Maintenance & Logs ]  [ Settings ]       |
+------------------------------------------------------------------------------------------+
|                                                                                          |
|  [PANEL 1: CLUSTER UPDATE & VERSION MATRIX]                                              |
|  +---------------------+-------------------+---------------------+---------------------+  |
|  | Node: Vivo Y31      | Node: Realme 5 Pro| Node: Vivo V2334    | Node: Windows Dev   |  |
|  | Role: Controller    | Role: Standby/Work| Role: Canary/CCTV   | Role: Heavy Compute |  |
|  | Branch: main        | Branch: main      | Branch: main        | Branch: main        |  |
|  | Commit: 335f3e5     | Commit: 335f3e5   | Commit: 335f3e5     | Commit: 335f3e5     |  |
|  | Last Maint: 06:14   | Last Maint: 03:42 | Last Maint: 01:11   | Last Maint: 08:35   |  |
|  +---------------------+-------------------+---------------------+---------------------+  |
|  [ Check for Updates ]   [ Trigger Rolling Update (Canary-First) ]                       |
|                                                                                          |
|------------------------------------------------------------------------------------------|
|                                                                                          |
|  [PANEL 2: DYNAMIC HARDWARE BENCHMARKS & ROLES]                                          |
|  +-----------------+------------------+------------------+-------------------------------+
|  | Node            | CPU Benchmark    | Docker Capable   | Assigned Dynamic Role         |
|  +-----------------+------------------+------------------+-------------------------------+
|  | Vivo Y31        | 1,420 ms (Octa)  | NO (Unrooted)    | controller-master             |
|  | Realme 5 Pro    | 1,280 ms (SD712) | NO (Unrooted)    | edge-worker                   |
|  | Vivo V2334      | 890 ms (Dimens)  | NO (Unrooted)    | sensor-cctv                   |
|  | Windows 11 PC   | 112 ms (x86_64)  | YES (cgroups v2) | heavy-compute-worker          |
|  +-----------------+------------------+------------------+-------------------------------+
|                                                                                          |
|------------------------------------------------------------------------------------------|
|                                                                                          |
|  [PANEL 3 & 4: LOG VIEWER TABS]                                                          |
|  [ View: Maintenance Audit Log ]   [ View: Error Traces (error.log) ]                    |
|  +------------------------------------------------------------------------------------+  |
|  | [2026-11-18 01:05:12] [server-v2334-a531] [MAINT_START] Trigger: daily_cron (slot) |  |
|  | [2026-11-18 01:05:13] [server-v2334-a531] [LOG_ROTATE] Truncated node-api.log      |  |
|  | [2026-11-18 01:05:14] [server-v2334-a531] [BENCHMARK] CPU: 890ms, Docker: false   |  |
|  | [2026-11-18 01:05:16] [server-v2334-a531] [DOCTOR_FIX] All services verified OK.   |  |
|  | [2026-11-18 01:05:18] [server-v2334-a531] [MAINT_COMPLETE] Status: HEALTHY (11.2s) |  |
|  +------------------------------------------------------------------------------------+  |
+------------------------------------------------------------------------------------------+
```

---

## 3. Subsystem Breakdown

### 3.1 Maintenance Audit Stream (`maintenance.log`)
* Aggregates and renders historical maintenance execution logs across all cluster nodes.
* Color-codes log tags:
  - `[MAINT_START]`, `[MAINT_COMPLETE]` ➔ Cyan / Green
  - `[LOG_ROTATE]` ➔ Blue (showing megabytes freed)
  - `[BENCHMARK]` ➔ Purple (performance score and capability flags)
  - `[DOCTOR_FIX]` ➔ Amber (repaired PIDs, restarted services)
  - `[CRITICAL_FAILURE]` ➔ Red (with diagnostic recommendations)

### 3.2 Dedicated Error Trace Panel (`error.log`)
* Filters and isolates uncaught exceptions, HTTP 500 errors, process crashes, and failed network calls.
* Prevents operators from having to dig through verbose informational logs to find real failures.

### 3.3 Centralized Rolling Update Trigger
* **"Check for Updates":** Contacts GitHub remote or upstream controller git mirror to query the latest commit hash on `main`.
* **"Trigger Rolling Update":** Dispatches sequential canary-first updates across nodes. Live progress indicators display:
  `Canary (Punjab) [Updating...] -> Standby (Gujarat) [Pending] -> Master (Gujarat) [Pending]`

### 3.4 Dynamic Benchmark Matrix
* Visualizes the results of the 10-second performance test run during maintenance.
* Shows how the scheduler ranks each device's compute power, Docker ability, and hardware capabilities.

---

## 4. API Endpoints

The web interface queries the following endpoints on the Master Controller (:8000) or local Node API (:8080):

* `GET /api/maintenance/overview`: Returns cluster git versions, last maintenance timestamps, and dynamic role assignments.
* `GET /api/maintenance/logs?type=maintenance&limit=100`: Streams or pages chronological maintenance audit records.
* `GET /api/maintenance/logs?type=error&limit=100`: Streams filtered error events.
* `POST /api/maintenance/update`: Initiates a rolling canary-first cluster update across nodes.
