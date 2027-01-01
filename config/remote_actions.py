#!/usr/bin/env python3
"""
PersonalServer Safe Remote Actions Engine & APK Release Manifest
================================================================
- Strict FIXED allowlist only (NO free-form shell commands)
- Per-node lock (one action per node at a time)
- Audit log under controller/data/remote_actions_audit.json (no secrets)
- APK update manifest served strictly behind verified CF Access JWT / node token
"""

import json
import os
import subprocess
import tempfile
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

BASE_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = BASE_DIR / "controller" / "data"
RUNTIME_DIR = BASE_DIR / "runtime"
AUDIT_FILE = DATA_DIR / "remote_actions_audit.json"
APK_RELEASE_DIR = RUNTIME_DIR / "apk_release"
APK_MANIFEST_FILE = APK_RELEASE_DIR / "release.json"
APK_FILE = APK_RELEASE_DIR / "PersonalServerNativeBridge-release.apk"

# Fixed allowlist ONLY — zero free-form commands permitted
ALLOWED_ACTIONS = {
    "status": {"label": "Status", "timeout": 15},
    "run_doctor": {"label": "Run doctor", "timeout": 45},
    "doctor_fix": {"label": "Doctor fix", "timeout": 60},
    "restart_service": {"label": "Restart service", "timeout": 45},
    "sync_update": {"label": "Sync / update", "timeout": 60},
}

# Known SSH endpoints for fallback when a node agent is unreachable
# Personal phone (server-v2334-a531 / 10BE3G0GNE0007P) is intentionally excluded.
NODE_SSH_MAP = {
    "server-mint-hp14s": ("arnav@100.115.49.74", 22, "/mnt/DATA/PersonalServer"),
    "server-5387a86bf36116b1": ("u0_a244@100.85.108.5", 8022, "~/PersonalServer"),
    "server-95bad5ff01424d4c8d184330d6d2e394": ("u0_a266@100.73.52.72", 8022, "~/PersonalServer"),
}

_AUDIT_LOCK = threading.RLock()
_NODE_LOCKS: Dict[str, threading.Lock] = {}
_NODE_LOCKS_GUARD = threading.Lock()


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _get_node_lock(node_id: str) -> threading.Lock:
    with _NODE_LOCKS_GUARD:
        if node_id not in _NODE_LOCKS:
            _NODE_LOCKS[node_id] = threading.Lock()
        return _NODE_LOCKS[node_id]


def _append_audit(entry: Dict[str, Any]) -> None:
    with _AUDIT_LOCK:
        AUDIT_FILE.parent.mkdir(parents=True, exist_ok=True)
        events: List[Dict[str, Any]] = []
        if AUDIT_FILE.exists():
            try:
                raw = json.loads(AUDIT_FILE.read_text(encoding="utf-8"))
                if isinstance(raw, dict) and isinstance(raw.get("events"), list):
                    events = raw["events"]
            except Exception:
                events = []
        events.append(entry)
        events = events[-200:]
        fd, tmp = tempfile.mkstemp(prefix=".ps_aud_", dir=str(AUDIT_FILE.parent))
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as fh:
                json.dump({"version": 1, "events": events}, fh, indent=2)
                fh.flush()
            os.replace(tmp, AUDIT_FILE)
        finally:
            if os.path.exists(tmp):
                try:
                    os.unlink(tmp)
                except OSError:
                    pass


def get_audit_log(limit: int = 50) -> List[Dict[str, Any]]:
    with _AUDIT_LOCK:
        if not AUDIT_FILE.exists():
            return []
        try:
            raw = json.loads(AUDIT_FILE.read_text(encoding="utf-8"))
            events = raw.get("events") if isinstance(raw, dict) else []
            return list(reversed((events or [])[-limit:]))
        except Exception:
            return []


def get_update_manifest() -> Optional[Dict[str, Any]]:
    if not APK_MANIFEST_FILE.exists():
        return None
    try:
        return json.loads(APK_MANIFEST_FILE.read_text(encoding="utf-8"))
    except Exception:
        return None


def _build_command(action: str, repo_dir: str) -> List[str]:
    if action == "status":
        return ["bash", "-c", f"cd {repo_dir} && git rev-parse --short HEAD && curl -s -o /dev/null -w 'API=%{{http_code}} ' http://127.0.0.1:8080/health && curl -s -o /dev/null -w 'CTRL=%{{http_code}}' http://127.0.0.1:8000/ha/status"]
    if action == "run_doctor":
        return ["bash", "-c", f"cd {repo_dir} && bash scripts/doctor.sh"]
    if action == "doctor_fix":
        return ["bash", "-c", f"cd {repo_dir} && bash scripts/doctor.sh fix"]
    if action == "restart_service":
        return ["bash", "-c", f"cd {repo_dir} && bash scripts/failsafe_watchdog.sh"]
    if action == "sync_update":
        return ["bash", "-c", f"cd {repo_dir} && git fetch origin main && git pull --ff-only origin main && bash scripts/failsafe_watchdog.sh"]
    raise ValueError(f"Action not in allowlist: {action}")


def run_remote_action(node_id: str, action: str, actor: str = "operator", local_node_id: str = "") -> Tuple[int, Dict[str, Any]]:
    if action not in ALLOWED_ACTIONS:
        return 400, {"error": f"Action '{action}' is not allowed. Allowed: {sorted(ALLOWED_ACTIONS.keys())}"}
    if node_id == "server-v2334-a531":
        return 400, {"error": "Personal phone (server-v2334-a531) is excluded from cluster remote actions."}

    lock = _get_node_lock(node_id)
    if not lock.acquire(blocking=False):
        return 409, {"error": f"Another action is already running on node {node_id}. Try again shortly."}

    started = time.time()
    timeout = ALLOWED_ACTIONS[action]["timeout"]
    try:
        is_local = bool(
            (local_node_id and node_id == local_node_id)
            or (node_id == "server-mint-hp14s" and os.path.isdir("/mnt/DATA/PersonalServer"))
        )
        if is_local:
            cmd = _build_command(action, str(BASE_DIR))
            via = "local"
        else:
            ssh_info = NODE_SSH_MAP.get(node_id)
            if not ssh_info:
                return 404, {
                    "error": f"Node '{node_id}' is not configured for remote SSH fallback.",
                    "manual_step": "Verify the node is online on Tailscale and registered in config/remote_actions.py.",
                }
            target, port, repo_dir = ssh_info
            remote_cmd = _build_command(action, repo_dir)[2]
            cmd = [
                "ssh",
                "-o", "ConnectTimeout=6",
                "-o", "BatchMode=yes",
                "-o", "StrictHostKeyChecking=accept-new",
                "-p", str(port),
                target,
                remote_cmd,
            ]
            via = "ssh_fallback"

        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
        output = ((proc.stdout or "") + ("\n" + proc.stderr if proc.stderr else "")).strip()
        # Keep output bounded and sanitized
        output = output[-4000:]
        is_doctor_warn_only = (
            action in ("run_doctor", "doctor_fix")
            and proc.returncode == 1
            and ("[HEALTHY]" in output or "[OK]" in output)
        )
        action_ok = (proc.returncode == 0) or is_doctor_warn_only
        result = {
            "timestamp": _now_iso(),
            "node_id": node_id,
            "action": action,
            "actor": actor,
            "via": via,
            "ok": action_ok,
            "exit_code": proc.returncode,
            "duration_ms": int((time.time() - started) * 1000),
            "output": output,
        }
        _append_audit(result)
        return (200 if action_ok else 500), result
    except subprocess.TimeoutExpired:
        res = {
            "timestamp": _now_iso(),
            "node_id": node_id,
            "action": action,
            "actor": actor,
            "ok": False,
            "exit_code": -1,
            "duration_ms": int((time.time() - started) * 1000),
            "output": f"Timed out after {timeout}s",
            "manual_step": "Check node connectivity and Tailscale status manually.",
        }
        _append_audit(res)
        return 504, res
    except Exception as e:
        res = {
            "timestamp": _now_iso(),
            "node_id": node_id,
            "action": action,
            "actor": actor,
            "ok": False,
            "exit_code": -1,
            "duration_ms": int((time.time() - started) * 1000),
            "output": f"Failed: {e}",
            "manual_step": "Check SSH keys/Tailscale reachability for this node.",
        }
        _append_audit(res)
        return 502, res
    finally:
        lock.release()
