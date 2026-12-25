# Code Module Map (Token-Saving Index)

Quick reference showing **where each subsystem lives** so you can open the exact small file directly instead of scanning monoliths.

## Node API (`services/node-api/`)
- `app.py` — HTTP server entrypoint, global `check_auth()`, `get_cluster_storage_nodes()`, route dispatch.
- `storage_mixin.py` — Thin HTTP route adapter for `/storage/*` and `/share/*` (delegates core logic to `storage_pkg/`).
- `storage_pkg/` — Modular OOP storage services (named `storage_pkg` to avoid colliding with runtime `storage/` data dir):
  - `storage_pkg/placement.py` — `StoragePlacementService` (node eligibility, free space, disk guard `< 90%`, folder affinity, personal-phone exclusion).
  - `storage_pkg/transfers.py` — `StorageTransferService` (verified local copy/move with no-overwrite and verify-before-delete).
- `storage_features.py` — Trash (`.ps_trash/`), Recent, Pinned, App Storage scan cache.
- `hardware_mixin.py` — Camera, microphone, speaker, and WebSocket live-call routes.

## Frontend (`services/node-api/static/`)
- `index.html` — Operations Console layout & cache-busted script tags.
- `js/storage.js` — Unified cluster Storage Explorer, chunked uploader, preview, share modal, copy/rename/delete/props.
- `js/storage_v2.js` — Simplified Quick Access (`Home`, `Recent`, `Pinned`, `Shared links`, `Trash`), mobile layout, Properties **Change Node** (`relocateItemToNode`) & 2-copy replication.
- `js/warnings.js`, `js/maintenance.js`, `js/domains.js`, `js/jobs.js`, `js/live_call.js`, `js/hardware.js`.

## Controller & Stores (`controller/` & `config/`)
- `controller/stores/sqlite_store.py` — Stdlib `sqlite3` WAL persistence engine (ADR-008).
- `config/ha/models.py` — `LeaderLease` with `time.monotonic()` lease deadlines.
- `config/warnings_engine.py` — Shared warnings, login activity, and CF Access RS256 JWT verification (`curl` fallback + 6h JWKS cache).
- `config/remote_actions.py` — Allowlisted remote actions with SSH/ADB fallbacks (excludes `server-v2334-a531`).

## Operations & Scripts (`scripts/`)
- `scripts/failsafe_watchdog.sh` — Per-service self-recovery watchdog with exponential backoff & log rotation.
- `scripts/backup_cluster.py` / `scripts/restore_node.py` — Encrypted daily backups & restore.
- `scripts/adb_remote.py` — Wireless Tailscale ADB pairing, hardening, and repair.
- `scripts/run_tests.py` — Unified test runner (`--unit`, `--integration`, `--all`, `--lint`).
