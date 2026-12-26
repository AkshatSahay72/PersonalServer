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
