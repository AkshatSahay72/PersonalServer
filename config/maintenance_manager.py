#!/usr/bin/env python3
"""
PersonalServer Staggered Maintenance & Dynamic Role Benchmarking (M3B)
======================================================================
Provides bounded log rotation, 10s-bounded CPU/Docker benchmarking,
dynamic role assignment, isolated error trace extraction, and staggered
maintenance schedule metadata.
"""

import hashlib
import json
import os
import platform
import shutil
import subprocess
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List

from config.structured_logger import rotate_file_if_oversized

BASE_DIR = Path(__file__).resolve().parent.parent
LOGS_DIR = BASE_DIR / "logs"
RUNTIME_DIR = BASE_DIR / "runtime"
MAINT_LOG = LOGS_DIR / "maintenance.log"
ERROR_LOG = LOGS_DIR / "error.log"
BENCHMARK_FILE = RUNTIME_DIR / "benchmark.json"

STAGGERED_SCHEDULE = [
    {"node": "Realme 5 Pro (Gujarat)", "node_id": "server-r5p-c913", "cron_time": "03:30 IST", "interval_gap": "2.5h"},
    {"node": "Vivo Y31 (Gujarat)", "node_id": "server-y31-b842", "cron_time": "06:00 IST", "interval_gap": "2.5h"},
    {"node": "Windows 11 Laptop (aki-loq)", "node_id": "server-win-dev", "cron_time": "08:30 IST", "interval_gap": "2.5h"},
]


def _append_maint_log(tag: str, message: str, node_id: str = "local") -> str:
    LOGS_DIR.mkdir(parents=True, exist_ok=True)
    rotate_file_if_oversized(MAINT_LOG)
    ts = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")
    line = f"[{ts}] [{node_id}] [{tag}] {message}"
    with open(MAINT_LOG, "a", encoding="utf-8") as f:
        f.write(line + "\n")
    return line


def get_git_info() -> Dict[str, Any]:
    branch = "unknown"
    commit = "unknown"
    try:
        branch = subprocess.check_output(
            ["git", "rev-parse", "--abbrev-ref", "HEAD"], cwd=str(BASE_DIR), timeout=3, stderr=subprocess.DEVNULL
        ).decode().strip()
        commit = subprocess.check_output(
            ["git", "rev-parse", "--short", "HEAD"], cwd=str(BASE_DIR), timeout=3, stderr=subprocess.DEVNULL
        ).decode().strip()
    except Exception:
        pass
    return {"branch": branch, "commit": commit}


def check_git_updates() -> Dict[str, Any]:
    info = get_git_info()
    remote_commit = ""
    try:
        out = subprocess.check_output(
            ["git", "ls-remote", "origin", "refs/heads/main"], cwd=str(BASE_DIR), timeout=5, stderr=subprocess.DEVNULL
        ).decode().strip()
        if out:
            remote_commit = out.split()[0][:7]
    except Exception:
        pass
    return {
        "branch": info["branch"],
        "local_commit": info["commit"],
        "remote_main_commit": remote_commit or info["commit"],
        "update_available": bool(remote_commit and info["commit"] != "unknown" and remote_commit != info["commit"]),
    }


def run_dynamic_benchmark(iterations: int = 80000) -> Dict[str, Any]:
    """Runs a quick CPU + capability benchmark to assign dynamic cluster roles."""
    t0 = time.perf_counter()
    acc = b"personalserver-bench"
    for i in range(max(1000, min(500000, iterations))):
        acc = hashlib.sha256(acc).digest()
    cpu_ms = round((time.perf_counter() - t0) * 1000.0, 1)

    is_android = os.path.exists("/data/data/com.termux") or "com.termux" in os.environ.get("PREFIX", "")
    has_docker = (not is_android) and bool(shutil.which("docker"))
    arch = platform.machine() or "unknown"

    if has_docker or arch.lower() in ("x86_64", "amd64"):
        assigned_role = "heavy-compute-worker"
    elif is_android:
        assigned_role = "controller-master / edge-worker"
    else:
        assigned_role = "compute-worker"

    result = {
        "cpu_ms": cpu_ms,
        "arch": arch,
        "platform": "android-termux" if is_android else platform.system().lower(),
        "docker_capable": has_docker,
        "assigned_role": assigned_role,
        "measured_at": datetime.now(timezone.utc).isoformat(),
    }
    RUNTIME_DIR.mkdir(parents=True, exist_ok=True)
    BENCHMARK_FILE.write_text(json.dumps(result, indent=2), encoding="utf-8")
    return result


def load_last_benchmark() -> Dict[str, Any]:
    if BENCHMARK_FILE.exists():
        try:
            return json.loads(BENCHMARK_FILE.read_text(encoding="utf-8"))
        except Exception:
            pass
    return run_dynamic_benchmark(iterations=20000)


def run_maintenance_cycle(node_id: str = "local") -> Dict[str, Any]:
    t0 = time.monotonic()
    events = [_append_maint_log("MAINT_START", "Trigger: manual / staggered_cron", node_id=node_id)]

    rotated = []
    for name in ("node-api.log", "node-worker.log", "cloudflared.log", "app_router.log"):
        p = LOGS_DIR / name
        if rotate_file_if_oversized(p):
            rotated.append(name)
            events.append(_append_maint_log("LOG_ROTATE", f"Rotated {name} (>5MB)", node_id=node_id))

    bench = run_dynamic_benchmark()
    events.append(_append_maint_log(
        "BENCHMARK",
        f"CPU: {bench['cpu_ms']}ms, Docker: {bench['docker_capable']}, Role: {bench['assigned_role']}",
        node_id=node_id,
    ))

    elapsed = round(time.monotonic() - t0, 2)
    events.append(_append_maint_log("MAINT_COMPLETE", f"Status: HEALTHY ({elapsed}s)", node_id=node_id))
    return {"success": True, "rotated": rotated, "benchmark": bench, "events": events, "duration_sec": elapsed}


def get_maintenance_logs(limit: int = 80) -> List[str]:
    if not MAINT_LOG.exists():
        return []
    try:
        lines = MAINT_LOG.read_text(encoding="utf-8", errors="replace").splitlines()
        return lines[-limit:]
    except Exception:
        return []


def get_error_traces(limit: int = 80) -> List[str]:
    traces: List[str] = []
    if ERROR_LOG.exists():
        try:
            traces.extend(ERROR_LOG.read_text(encoding="utf-8", errors="replace").splitlines()[-limit:])
        except Exception:
            pass
    keywords = ("traceback", "error", "exception", "critical", "failed", "unhealthy")
    for fname in ("node-api.log", "node-worker.log", "app_router.log"):
        p = LOGS_DIR / fname
        if not p.exists():
            continue
        try:
            for line in p.read_text(encoding="utf-8", errors="replace").splitlines()[-200:]:
                low = line.lower()
                if any(k in low for k in keywords):
                    traces.append(f"[{fname}] {line}")
        except Exception:
            pass
    return traces[-limit:]


def get_maintenance_status() -> Dict[str, Any]:
    return {
        "git": get_git_info(),
        "schedule": STAGGERED_SCHEDULE,
        "benchmark": load_last_benchmark(),
        "maintenance_logs": get_maintenance_logs(),
        "error_logs": get_error_traces(),
    }
