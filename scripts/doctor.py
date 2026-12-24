#!/usr/bin/env python3
"""
PersonalServer Unified Diagnostic Engine
========================================
Comprehensive, read-only diagnostic CLI for PersonalServer nodes and controller hosts.
Detects local platform, verifies processes, ports, endpoints, Tailscale, SSH,
Cloudflare Tunnel, and logs, producing actionable reports with zero side-effects.

Usage:
  python scripts/doctor.py                # Run diagnostics and print summary
  python scripts/doctor.py --json         # Machine-readable JSON output
  python scripts/doctor.py --save-report  # Save sanitized report to runtime/reports/
  python scripts/doctor.py -v             # Verbose check details

Exit codes:
  0: HEALTHY               (All applicable components operational)
  1: DEGRADED              (System operational with warnings/degraded elements)
  2: NEEDS MANUAL ACTION   (Critical failure requiring user intervention)
"""

import os
import sys
import json
import time
import re
import shutil
import socket
import platform
import argparse
import subprocess
from pathlib import Path
from datetime import datetime, timezone
from typing import Dict, Any, List, Optional, Tuple

BASE_DIR = Path(__file__).resolve().parent.parent
if str(BASE_DIR) not in sys.path:
    sys.path.insert(0, str(BASE_DIR))

# Ensure ~/.local/bin is searchable so cloudflared and user tools are found
_local_bin = str(Path.home() / ".local" / "bin")
if _local_bin not in os.environ.get("PATH", "").split(os.pathsep):
    os.environ["PATH"] = _local_bin + os.pathsep + os.environ.get("PATH", "")

# Ensure agent directory is in sys.path for importing node-agent if needed
AGENT_DIR = BASE_DIR / "agent"
if str(AGENT_DIR) not in sys.path:
    sys.path.insert(0, str(AGENT_DIR))

# Safe import of structured logger redaction
try:
    from config.structured_logger import redact_sensitive_text, redact_sensitive_data
except Exception:
    def redact_sensitive_text(text: Any) -> str:
        return str(text) if text is not None else ""
    def redact_sensitive_data(val: Any) -> Any:
        return val

# Common directories and files
RUNTIME_DIR = BASE_DIR / "runtime"
LOGS_DIR = BASE_DIR / "logs"
CONFIG_DIR = BASE_DIR / "config"
SECRETS_DIR = CONFIG_DIR / "secrets"
REPORTS_DIR = RUNTIME_DIR / "reports"

NODE_JSON = CONFIG_DIR / "node.json"
NODE_CONF = CONFIG_DIR / "node.conf"
CONTROLLER_JSON = CONFIG_DIR / "controller.json"

NODE_API_PID_FILE = RUNTIME_DIR / "node-api.pid"
NODE_WORKER_PID_FILE = RUNTIME_DIR / "node-worker.pid"
CLOUDFLARED_PID_FILE = RUNTIME_DIR / "cloudflared.pid"
CONTROLLER_PID_FILE = RUNTIME_DIR / "controller.pid"
ROUTER_PID_FILE = RUNTIME_DIR / "app-router.pid"
WATCHDOG_PID_FILE = RUNTIME_DIR / "watchdog.pid"
RECOVERY_LOCK_FILE = RUNTIME_DIR / "recovery.lock"
RECOVERY_STATE_FILE = RUNTIME_DIR / "recovery_state.json"

NODE_API_LOG = LOGS_DIR / "node-api.log"
NODE_WORKER_LOG = LOGS_DIR / "node-worker.log"
CLOUDFLARED_LOG = LOGS_DIR / "cloudflared.log"
CONTROLLER_LOG = LOGS_DIR / "controller.log"
ROUTER_LOG = LOGS_DIR / "app-router.log"
WATCHDOG_LOG = LOGS_DIR / "watchdog.log"

STATUS_HEALTHY = "HEALTHY"
STATUS_RECOVERED = "RECOVERED"
STATUS_DEGRADED = "DEGRADED"
STATUS_ACTION = "NEEDS MANUAL ACTION"

MAX_RECOVERY_ATTEMPTS = 3
RECOVERY_WINDOW_SECONDS = 600


# ==============================================================================
# Helper Utilities
# ==============================================================================


if str(BASE_DIR) not in sys.path:
    sys.path.insert(0, str(BASE_DIR))

from scripts.doctor_pkg import (
    CircuitBreaker,
    DoctorChecksMixin,
    DoctorRecoveryMixin,
    RecoveryLock,
    check_process_alive,
    check_tcp_port,
    find_untracked_process,
    http_get_json,
    inspect_pid_file,
    is_termux_environment,
    run_cmd_safe,
    safe_terminate_process,
    spawn_background_process,
)


class DiagnosticEngine(DoctorChecksMixin, DoctorRecoveryMixin):
    """Unified PersonalServer Diagnostic & Self-Healing Engine."""

    def _doc(self):
        """Returns the scripts.doctor module so mixins honor unittest.mock patches."""
        return sys.modules[__name__]

    def __init__(self, base_dir: Path = BASE_DIR):
        self.base_dir = base_dir
        self.timestamp = datetime.now(timezone.utc).isoformat()
        self.results: Dict[str, Any] = {}
        self.summary_status = STATUS_HEALTHY
        self.manual_actions: List[str] = []
        self.warnings: List[str] = []



def format_text_report(res: Dict[str, Any]) -> str:
    """Formats a human-readable text diagnostic report."""
    env = res.get("environment", {})
    summary = res.get("summary", {})
    status = summary.get("status", STATUS_HEALTHY)
    services = res.get("services", {})
    resources = res.get("resources", {}).get("details", {})

    lines = []
    lines.append("=" * 65)
    lines.append(" PersonalServer Diagnostic Report")
    lines.append("=" * 65)
    lines.append(f"Timestamp:     {res.get('timestamp')}")
    lines.append(f"Host / Node:   {env.get('hostname')} ({env.get('node_id', 'unknown')})")
    lines.append(f"Platform:      {env.get('platform')} ({env.get('architecture')})")
    lines.append(f"Overall State: {status}")
    lines.append("-" * 65)
    lines.append(f"{'SERVICE':<22} | {'STATE':<14} | {'DETAILS'}")
    lines.append("-" * 65)

    for s_name, s_data in services.items():
        st = s_data.get("status", STATUS_HEALTHY)
        label = s_name.replace("_", " ").title()
        proc = s_data.get("process", {})
        proc_st = proc.get("status", "STOPPED")
        pid = proc.get("pid")

        if s_name == "node_api":
            if proc_st in ("RUNNING", "RUNNING_UNTRACKED"):
                h_code = s_data.get("health_response", {}).get("http_status")
                h_str = "OK" if h_code == 200 else f"HTTP {h_code}"
                detail = f"Running (PID: {pid}), Health: {h_str}"
            elif proc_st == "STALE_PID_FILE":
                detail = f"Stale PID ({pid}), Stopped"
            else:
                detail = "Stopped (Port 8080)"
        elif s_name == "cloudflare_tunnel":
            if proc_st in ("RUNNING", "RUNNING_UNTRACKED"):
                detail = f"Running (PID: {pid}), State: {s_data.get('connection_state')}"
            elif proc_st == "STALE_PID_FILE":
                detail = f"Stale PID ({pid}), Stopped"
            else:
                detail = "Stopped"
        elif s_name == "node_worker":
            if proc_st in ("RUNNING", "RUNNING_UNTRACKED"):
                detail = f"Running (PID: {pid}), Registered: {'Yes' if s_data.get('registered') else 'No'}"
            elif proc_st == "STALE_PID_FILE":
                detail = f"Stale PID ({pid}), Stopped"
            else:
                detail = "Stopped"
        elif s_name == "ssh":
            detail = f"Port: {s_data.get('port')}, Listening: {s_data.get('listening')}"
        elif s_name == "tailscale":
            ip = s_data.get("tailscale_ip") or "No IP"
            detail = f"{s_data.get('backend_state')}, IP: {ip}, Peers: {s_data.get('peers_count', 0)}"
        elif s_name == "controller_router":
            ctrl = s_data.get("controller", {})
            router = s_data.get("app_router", {})
            detail = f"Ctrl: {ctrl.get('http_status') or 'Offline'}, Router: {'Active' if router.get('listening') else 'Offline'}"
        else:
            detail = s_data.get("message", "")

        lines.append(f"{label:<22} | {st:<14} | {detail}")

    lines.append("-" * 65)
    disk = resources.get("disk", {})
    if disk:
        lines.append(f"Storage:       {disk.get('free_gb')} GB free ({disk.get('used_pct')}% used of {disk.get('total_gb')} GB)")
    mem = resources.get("memory", {})
    if mem:
        lines.append(f"Memory:        {mem.get('available_mb')} MB available ({mem.get('used_pct')}% used)")

    recovery = res.get("recovery")
    if recovery:
        lines.append("\n" + "=" * 65)
        mode_label = "DRY RUN RECOVERY PLAN" if recovery.get("dry_run") else "RECOVERY ACTIONS EXECUTED"
        lines.append(f" {mode_label}")
        lines.append("=" * 65)
        for act in recovery.get("actions", []):
            st_marker = "[OK]" if act.get("success") else ("[DRY RUN]" if recovery.get("dry_run") else "[FAILED]")
            lines.append(f"{st_marker:<10} | {act.get('service'):<20} | {act.get('message')}")
        if recovery.get("error"):
            lines.append(f"Lock/State Error: {recovery.get('error')}")

    warnings = summary.get("warnings", [])
    actions = summary.get("manual_actions", [])

    if warnings:
        lines.append("\nWarnings:")
        for w in warnings:
            lines.append(f"  * {w}")

    if actions:
        lines.append("\nRequired Actions:")
        for idx, act in enumerate(actions, 1):
            lines.append(f"  {idx}. {act}")

    lines.append("=" * 65)
    return "\n".join(lines)


def print_terminal_summary(res: Dict[str, Any], verbose: bool = False) -> None:
    """Prints a clean, concise, human-readable terminal status summary."""
    env = res.get("environment", {})
    summary = res.get("summary", {})
    status = summary.get("status", STATUS_HEALTHY)
    services = res.get("services", {})
    resources = res.get("resources", {}).get("details", {})

    status_color = {
        STATUS_HEALTHY: "\033[92m[HEALTHY]\033[0m",
        STATUS_RECOVERED: "\033[92m[RECOVERED]\033[0m",
        STATUS_DEGRADED: "\033[93m[DEGRADED]\033[0m",
        STATUS_ACTION: "\033[91m[NEEDS MANUAL ACTION]\033[0m",
    }.get(status, f"[{status}]")

    print("\n" + "=" * 65)
    print(" PersonalServer Diagnostic Engine (Doctor)")
    print("=" * 65)
    print(f"Host / Node:   {env.get('hostname')} ({env.get('node_id', 'unknown')})")
    print(f"Platform:      {env.get('platform')} ({env.get('architecture')})")
    print(f"Overall State: {status_color}")
    print("-" * 65)

    print(f"{'SERVICE':<22} | {'STATE':<14} | {'DETAILS'}")
    print("-" * 65)

    for s_name, s_data in services.items():
        st = s_data.get("status", STATUS_HEALTHY)
        label = s_name.replace("_", " ").title()

        st_fmt = {
            STATUS_HEALTHY: "\033[92mOK\033[0m",
            STATUS_RECOVERED: "\033[92mRECOVERED\033[0m",
            STATUS_DEGRADED: "\033[93mDEGRADED\033[0m",
            STATUS_ACTION: "\033[91mACTION\033[0m",
        }.get(st, st)

        proc = s_data.get("process", {})
        proc_st = proc.get("status", "STOPPED")
        pid = proc.get("pid")

        if s_name == "node_api":
            if proc_st in ("RUNNING", "RUNNING_UNTRACKED"):
                h_code = s_data.get("health_response", {}).get("http_status")
                h_str = "OK" if h_code == 200 else f"HTTP {h_code}"
                detail = f"Running (PID: {pid}), Health: {h_str}"
            elif proc_st == "STALE_PID_FILE":
                detail = f"Stale PID ({pid}), Stopped"
            else:
                detail = "Stopped (Port 8080)"
        elif s_name == "cloudflare_tunnel":
            if proc_st in ("RUNNING", "RUNNING_UNTRACKED"):
                detail = f"Running (PID: {pid}), State: {s_data.get('connection_state')}"
            elif proc_st == "STALE_PID_FILE":
                detail = f"Stale PID ({pid}), Stopped"
            else:
                detail = "Stopped"
        elif s_name == "node_worker":
            if proc_st in ("RUNNING", "RUNNING_UNTRACKED"):
                detail = f"Running (PID: {pid}), Reg: {'Yes' if s_data.get('registered') else 'No'}"
            elif proc_st == "STALE_PID_FILE":
                detail = f"Stale PID ({pid}), Stopped"
            else:
                detail = "Stopped"
        elif s_name == "ssh":
            detail = f"Port: {s_data.get('port')}, Listening: {s_data.get('listening')}"
        elif s_name == "tailscale":
            ip = s_data.get("tailscale_ip") or "No IP"
            detail = f"{s_data.get('backend_state')}, IP: {ip}, Peers: {s_data.get('peers_count', 0)}"
        elif s_name == "controller_router":
            ctrl = s_data.get("controller", {})
            router = s_data.get("app_router", {})
            detail = f"Ctrl: {ctrl.get('http_status') or 'Offline'}, Router: {'Active' if router.get('listening') else 'Offline'}"
        else:
            detail = s_data.get("message", "")

        print(f"{label:<22} | {st_fmt:<23} | {detail}")

    # Resources
    print("-" * 65)
    disk = resources.get("disk", {})
    if disk:
        print(f"Storage:       {disk.get('free_gb')} GB free ({disk.get('used_pct')}% used of {disk.get('total_gb')} GB)")
    mem = resources.get("memory", {})
    if mem:
        print(f"Memory:        {mem.get('available_mb')} MB available ({mem.get('used_pct')}% used)")

    # Recovery Details (if present)
    recovery = res.get("recovery")
    if recovery:
        print("\n" + "=" * 65)
        mode_label = "DRY RUN RECOVERY PLAN" if recovery.get("dry_run") else "RECOVERY ACTIONS EXECUTED"
        print(f" \033[96m{mode_label}\033[0m")
        print("=" * 65)
        for act in recovery.get("actions", []):
            if recovery.get("dry_run"):
                st_color = "\033[93m[DRY RUN]\033[0m"
            elif act.get("success"):
                st_color = "\033[92m[OK]\033[0m"
            else:
                st_color = "\033[91m[FAILED]\033[0m"
            print(f"{st_color:<18} | {act.get('service'):<20} | {act.get('message')}")
        if recovery.get("error"):
            print(f"\033[91mLock/State Error: {recovery.get('error')}\033[0m")
        print("-" * 65)

    # Warnings & Actions
    warnings = summary.get("warnings", [])
    actions = summary.get("manual_actions", [])

    if warnings:
        print("\n\033[93mWarnings:\033[0m")
        for w in warnings:
            print(f"  * {w}")

    if actions:
        print("\n\033[91mRequired Actions:\033[0m")
        for idx, act in enumerate(actions, 1):
            print(f"  {idx}. {act}")

    print("=" * 65 + "\n")


# ==============================================================================
# CLI Main
# ==============================================================================

def main() -> int:
    parser = argparse.ArgumentParser(
        description="PersonalServer Unified Diagnostic & Recovery Engine",
        formatter_class=argparse.RawDescriptionHelpFormatter
    )
    parser.add_argument("--json", action="store_true", help="Output machine-readable JSON report")
    parser.add_argument("--save-report", action="store_true", help="Save sanitized report to runtime/reports/")
    parser.add_argument("-v", "--verbose", action="store_true", help="Display verbose diagnostic logging")
    parser.add_argument("--repair", action="store_true", help="Perform safe, targeted self-healing recovery")
    parser.add_argument("--dry-run", action="store_true", help="Simulate recovery actions with zero side-effects")
    parser.add_argument("--watchdog", action="store_true", help="Run bounded local monitoring with circuit-breaker self-healing")
    parser.add_argument("--interval", type=int, default=60, help="Watchdog interval in seconds (default: 60)")
    parser.add_argument("--iterations", type=int, default=None, help="Limit watchdog to N cycles (default: run until stopped)")
    parser.add_argument("--stop-watchdog", action="store_true", help="Safely stop running watchdog instance")

    args = parser.parse_args()

    engine = DiagnosticEngine(base_dir=BASE_DIR)

    # 1. Stop Watchdog requested
    if args.stop_watchdog:
        ok, msg = engine.stop_watchdog()
        if args.json:
            print(json.dumps({"success": ok, "message": msg}, indent=2))
        else:
            print(f"[+] {msg}")
        return 0 if ok else 1

    # 2. Watchdog mode requested
    if args.watchdog:
        return engine.run_watchdog(interval=args.interval, iterations=args.iterations)

    # 3. Repair mode requested
    if args.repair:
        engine.repair(dry_run=args.dry_run)
        results = engine.results

        if args.save_report:
            report_path = engine.save_report()
            if not args.json:
                print(f"[+] Detailed recovery report saved to: {report_path.relative_to(BASE_DIR)}")

        if args.json:
            sanitized = redact_sensitive_data(results)
            print(json.dumps(sanitized, indent=2))
        else:
            print_terminal_summary(results, verbose=args.verbose)

        status = results.get("summary", {}).get("status", STATUS_HEALTHY)
        if status in (STATUS_HEALTHY, STATUS_RECOVERED):
            return 0
        elif status == STATUS_DEGRADED:
            return 1
        else:
            return 2

    # 4. Standard diagnostic mode
    results = engine.run_all()

    if args.save_report:
        report_path = engine.save_report()
        if not args.json:
            print(f"[+] Detailed report saved to: {report_path.relative_to(BASE_DIR)}")

    if args.json:
        sanitized = redact_sensitive_data(results)
        print(json.dumps(sanitized, indent=2))
    else:
        print_terminal_summary(results, verbose=args.verbose)

    status = results.get("summary", {}).get("status", STATUS_HEALTHY)
    if status in (STATUS_HEALTHY, STATUS_RECOVERED):
        return 0
    elif status == STATUS_DEGRADED:
        return 1
    else:
        return 2


if __name__ == "__main__":
    sys.exit(main())

