"""Desired vs Actual state normalization, node placement, and leader reconciler.

Zero external dependencies. Backward-compatible with existing apps.json records.
"""

import time
from typing import Any, Dict, List, Optional, Tuple

EXCLUDED_DEPLOY_NODES = {"server-v2334-a531"}
MINT_NODE_ID = "server-mint-hp14s"

SIMPLE_STATUS_MAP = {
    "QUEUED": "Queued",
    "PENDING": "Queued",
    "FETCHING_SOURCE": "Building",
    "BUILDING": "Building",
    "BUILDING_IMAGE": "Building",
    "PUSHING_IMAGE": "Building",
    "DEPLOYING": "Deploying",
    "STARTING": "Deploying",
    "HEALTH_CHECK": "Deploying",
    "ACTIVATING": "Deploying",
    "RUNNING": "Live",
    "LIVE": "Live",
    "ACTIVE": "Live",
    "FAILED": "Failed",
    "ERROR": "Failed",
    "ROLLBACK_FAILED": "Failed",
    "STOPPED": "Stopped",
}


def map_simple_status(raw_status: Optional[str]) -> str:
    """Map internal deployment statuses to: Queued, Building, Deploying, Live, Failed (or Stopped)."""
    key = str(raw_status or "").strip().upper()
    return SIMPLE_STATUS_MAP.get(key, "Queued" if not key else "Failed")


def is_stateful_app(app: Dict[str, Any]) -> bool:
    """Return True if app uses a database, persistent volumes, or scheduled jobs."""
    if not isinstance(app, dict):
        return False
    desired = app.get("desired") if isinstance(app.get("desired"), dict) else {}
    if app.get("db_dependent") or desired.get("db_dependent"):
        return True
    if app.get("volumes") or desired.get("volumes"):
        return True
    if app.get("cron") or app.get("scheduled_jobs") or desired.get("scheduled_jobs"):
        return True
    if str(app.get("type") or "").lower() in ("database", "postgres", "postgresql", "stateful"):
        return True
    return False


def can_run_standby(app: Dict[str, Any]) -> bool:
    """Never start a second copy of a stateful app unless explicitly marked multi_instance_safe."""
    if app.get("multi_instance_safe") is True:
        return True
    return not is_stateful_app(app)


def normalize_app_state(app: Dict[str, Any]) -> Dict[str, Any]:
    """Backward-compatibly expose separate 'desired' and 'actual' views for any app record."""
    out = dict(app or {})
    raw_desired = out.get("desired") if isinstance(out.get("desired"), dict) else {}
    raw_actual = out.get("actual") if isinstance(out.get("actual"), dict) else {}
    raw_status = str(out.get("status") or "").strip().upper()
    stopped = (raw_desired.get("status") == "STOPPED") or (raw_status == "STOPPED")

    out["desired"] = {
        "status": "STOPPED" if stopped else "RUNNING",
        "image_ref": raw_desired.get("image_ref") or out.get("image") or "",
        "image_digest": raw_desired.get("image_digest") or out.get("image_digest") or "",
        "commit_sha": raw_desired.get("commit_sha") or out.get("commit_sha") or "",
        "db_dependent": bool(is_stateful_app(out)),
        "standby_enabled": bool(raw_desired.get("standby_enabled", can_run_standby(out))) and can_run_standby(out),
    }
    out["actual"] = {
        "status": raw_actual.get("status") or raw_status or "QUEUED",
        "display_status": map_simple_status(raw_actual.get("status") or raw_status),
        "node_id": raw_actual.get("node_id") or out.get("node_id") or out.get("target_node") or "",
        "port": raw_actual.get("port") if raw_actual.get("port") is not None else out.get("host_port"),
        "image_digest": raw_actual.get("image_digest") or out.get("image_digest") or "",
        "standby_node_id": raw_actual.get("standby_node_id") or "",
        "standby_port": raw_actual.get("standby_port"),
        "last_health_at": raw_actual.get("last_health_at") or "",
    }
    out["display_status"] = out["actual"]["display_status"]
    return out


def select_deploy_node(
    app: Dict[str, Any],
    nodes: List[Dict[str, Any]],
    required_arch: str = "",
    prefer_docker: bool = True,
    exclude_node_ids: Optional[set] = None,
) -> Tuple[Optional[Dict[str, Any]], str]:
    """Choose best eligible node by DB pin, arch, runtime, free RAM, and health."""
    excluded = set(EXCLUDED_DEPLOY_NODES) | set(exclude_node_ids or set())
    stateful = is_stateful_app(app)

    candidates = []
    for n in (nodes or []):
        if not isinstance(n, dict):
            continue
        nid = str(n.get("node_id") or "").strip()
        if not nid or nid in excluded:
            continue
        if (n.get("status") or "").upper() != "ONLINE":
            continue
        if stateful and nid != MINT_NODE_ID:
            continue
        arch = str(n.get("arch") or n.get("architecture") or "").lower()
        if required_arch:
            req = required_arch.lower()
            if req in ("amd64", "x86_64") and arch and arch not in ("amd64", "x86_64"):
                continue
            if req in ("arm64", "aarch64") and arch and arch not in ("arm64", "aarch64"):
                continue
        caps = n.get("capabilities") if isinstance(n.get("capabilities"), dict) else {}
        has_docker = bool(caps.get("docker") or n.get("docker_ready") or nid == MINT_NODE_ID)
        has_udocker = bool(caps.get("udocker") or n.get("udocker_ready"))
        if not (has_docker or has_udocker):
            continue
        free_ram_mb = float(n.get("free_ram_mb") or n.get("memory_available_mb") or 0.0)
        score = (1000.0 if (prefer_docker and has_docker) else 0.0) + free_ram_mb
        candidates.append((score, n))

    if not candidates:
        reason = "Mint HP 14s is required for database/stateful apps and is not eligible/online." if stateful else "No healthy online node matches architecture/runtime requirements."
        return None, reason

    candidates.sort(key=lambda pair: pair[0], reverse=True)
    return candidates[0][1], ""


class AppReconciler:
    """Reconciles desired vs actual app state with exponential backoff and retry cap."""

    def __init__(self, max_retries: int = 5, base_backoff_sec: float = 15.0):
        self.max_retries = max_retries
        self.base_backoff_sec = base_backoff_sec
        self._state: Dict[str, Dict[str, float]] = {}

    def needs_reconcile(self, app: Dict[str, Any], now: Optional[float] = None) -> Tuple[bool, str]:
        """Return (should_act, reason). Never restarts apps stopped on purpose."""
        norm = normalize_app_state(app)
        app_id = str(norm.get("app_id") or "")
        desired = norm["desired"]
        actual = norm["actual"]

        if desired["status"] == "STOPPED":
            return False, "stopped_by_user"

        drift = ""
        if desired["image_digest"] and desired["image_digest"] != actual["image_digest"]:
            drift = "digest_drift"
        elif str(actual["status"]).upper() not in ("RUNNING", "LIVE", "ACTIVE"):
            drift = "not_running"

        if not drift:
            self._state.pop(app_id, None)
            return False, "in_sync"

        tnow = time.monotonic() if now is None else now
        rec = self._state.get(app_id)
        if rec:
            if rec["attempts"] >= self.max_retries:
                return False, "max_retries_exceeded"
            if tnow < rec["next_allowed"]:
                return False, "backoff_active"
        return True, drift

    def record_attempt(self, app_id: str, success: bool, now: Optional[float] = None) -> None:
        if success:
            self._state.pop(app_id, None)
            return
        tnow = time.monotonic() if now is None else now
        rec = self._state.get(app_id) or {"attempts": 0, "next_allowed": 0.0}
        attempts = int(rec["attempts"]) + 1
        delay = min(300.0, self.base_backoff_sec * (2 ** (attempts - 1)))
        self._state[app_id] = {"attempts": attempts, "next_allowed": tnow + delay}


DEPLOY_TIMEOUTS = {
    "build": 600,
    "pull": 180,
    "start": 60,
    "health_check": 15,
}


def check_pre_deploy_gates(
    app: Dict[str, Any],
    node: Dict[str, Any],
    *,
    has_active_leader: bool = True,
    ci_status: str = "success",
    available_arches: Optional[List[str]] = None,
    provided_env: Optional[Dict[str, Any]] = None,
    min_free_ram_mb: float = 128.0,
    max_disk_used_pct: float = 90.0,
) -> Tuple[bool, List[str]]:
    """Refuse deploy if CI failed, arch missing, required env missing, no leader, or disk/RAM too low."""
    reasons: List[str] = []
    if not has_active_leader:
        reasons.append("No active valid leader lease; deploy refused.")
    if str(ci_status or "").strip().lower() in ("failure", "failed", "cancelled", "error"):
        reasons.append(f"CI/tests did not pass (status={ci_status}).")

    node_arch = str(node.get("arch") or node.get("architecture") or "").lower()
    if available_arches is not None and node_arch:
        norm_arches = {str(a).lower().replace("x86_64", "amd64").replace("aarch64", "arm64") for a in available_arches}
        norm_node = node_arch.replace("x86_64", "amd64").replace("aarch64", "arm64")
        if norm_node not in norm_arches:
            reasons.append(f"Image missing for node architecture '{norm_node}' (available: {sorted(norm_arches)}).")

    required_env = list(app.get("required_env") or [])
    env_map = provided_env if provided_env is not None else (app.get("env") or {})
    missing_env = [k for k in required_env if not str(env_map.get(k, "")).strip()]
    if missing_env:
        reasons.append(f"Missing required environment variable(s): {', '.join(missing_env)}.")

    disk_used_pct = float(node.get("disk_used_pct") or 0.0)
    if disk_used_pct >= max_disk_used_pct:
        reasons.append(f"Disk usage too high ({disk_used_pct:.1f}% >= {max_disk_used_pct:.1f}%).")

    free_ram_mb = node.get("free_ram_mb")
    if free_ram_mb is not None and float(free_ram_mb) < min_free_ram_mb:
        reasons.append(f"Free memory too low ({float(free_ram_mb):.0f} MB < {min_free_ram_mb:.0f} MB).")

    return (len(reasons) == 0), reasons


def can_switch_route(health_results: List[bool], min_consecutive: int = 3) -> bool:
    """Require repeated consecutive passing health checks through the router before switching traffic."""
    if len(health_results) < min_consecutive:
        return False
    return all(bool(r) for r in health_results[-min_consecutive:])


class PostDeployWatch:
    """10-minute post-deploy stability watch triggering auto-rollback on repeated crashes/failures.

    Supports optional atomic on-disk persistence (``watch_file``) so active watches
    survive controller restarts and leader changes.
    """

    def __init__(self, watch_window_sec: float = 600.0, max_failures: int = 3, watch_file: Optional[Any] = None):
        from pathlib import Path as _Path
        self.watch_window_sec = watch_window_sec
        self.max_failures = max_failures
        self.watch_file = _Path(watch_file) if watch_file else None
        self._watches: Dict[str, Dict[str, Any]] = {}
        self.load()

    def load(self) -> None:
        if not self.watch_file or not self.watch_file.exists():
            return
        try:
            import json as _json
            data = _json.loads(self.watch_file.read_text(encoding="utf-8"))
            if isinstance(data, dict) and isinstance(data.get("watches"), dict):
                self._watches = data["watches"]
        except Exception:
            pass

    def save(self) -> None:
        if not self.watch_file:
            return
        try:
            import json as _json
            import os as _os
            self.watch_file.parent.mkdir(parents=True, exist_ok=True)
            tmp = self.watch_file.with_suffix(".tmp")
            tmp.write_text(_json.dumps({"watches": self._watches}, indent=2), encoding="utf-8")
            _os.replace(tmp, self.watch_file)
        except Exception:
            pass

    def start_watch(self, app_id: str, new_digest: str, prev_digest: str, now: Optional[float] = None) -> None:
        tnow = time.time() if now is None else now
        self._watches[app_id] = {
            "started_at": tnow,
            "new_digest": new_digest,
            "prev_digest": prev_digest,
            "failures": 0,
        }
        self.save()

    def active_watches(self) -> Dict[str, Dict[str, Any]]:
        self.load()
        return dict(self._watches)

    def record_check(self, app_id: str, healthy: bool, now: Optional[float] = None) -> Tuple[bool, str]:
        """Return (should_rollback, reason)."""
        self.load()
        rec = self._watches.get(app_id)
        if not rec:
            return False, "not_watching"
        tnow = time.time() if now is None else now
        if (tnow - float(rec["started_at"])) > self.watch_window_sec:
            self._watches.pop(app_id, None)
            self.save()
            return False, "watch_completed_healthy"
        if healthy:
            return False, "healthy"
        rec["failures"] = int(rec["failures"]) + 1
        if rec["failures"] >= self.max_failures:
            prev = rec["prev_digest"]
            self._watches.pop(app_id, None)
            self.save()
            return True, f"auto_rollback_to:{prev or 'previous'}"
        self.save()
        return False, f"failure_{rec['failures']}_of_{self.max_failures}"


def compute_prunable_images(
    good_images: List[str],
    in_use_images: List[str],
    rollback_images: List[str],
    keep: int = 3,
) -> List[str]:
    """Keep the last `keep` good images; never return any image in use or needed for rollback."""
    protected = set(good_images[:keep]) | set(in_use_images) | set(rollback_images)
    return [img for img in good_images if img not in protected]


def check_migration_safety(app: Dict[str, Any], backup_verified: bool) -> Tuple[bool, str]:
    """Require a verified DB backup before running migrations; never auto-restore on rollback."""
    if not (app.get("runs_migrations") or (app.get("desired") or {}).get("runs_migrations")):
        return True, "no_migrations"
    if not backup_verified:
        return False, "Refused: verified database backup is required before running migrations."
    return True, "backup_verified"


def get_manual_db_rollback_steps(app_name: str, backup_path: str) -> str:
    """Return manual restore steps because image rollbacks do not undo DB migrations."""
    return (
        f"Image rolled back for '{app_name}', but database schema/data was NOT auto-restored.\n"
        f"If needed, restore manually from verified backup:\n"
        f"  1. Stop '{app_name}' in the dashboard.\n"
        f"  2. Restore DB dump from {backup_path} (e.g. psql \"$DATABASE_URL\" < dump.sql).\n"
        f"  3. Start '{app_name}' and verify health."
    )


def render_maintenance_page(app_name: str) -> str:
    """Clean HTML maintenance page for database-dependent apps when Mint is unreachable."""
    safe = (app_name or "Application").replace("<", "&lt;").replace(">", "&gt;")
    return (
        "<!doctype html><html><head><meta charset='utf-8'>"
        f"<title>{safe} — Maintenance</title>"
        "<style>body{background:#0d1117;color:#c9d1d9;font-family:system-ui,sans-serif;"
        "display:flex;align-items:center;justify-content:center;height:100vh;margin:0;text-align:center}"
        "main{max-width:420px;padding:24px;border:1px solid #30363d;border-radius:8px;background:#161b22}</style>"
        f"</head><body><main><h1>{safe}</h1>"
        "<p>Temporarily unavailable while the primary database node (Mint) is offline.</p>"
        "<p style='font-size:12px;color:#8b949e'>Service resumes automatically once Mint reconnects.</p>"
        "</main></body></html>"
    )

