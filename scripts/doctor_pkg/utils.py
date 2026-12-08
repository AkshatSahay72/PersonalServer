"""
PersonalServer Doctor — Process, Port & Circuit-Breaker Utilities
==================================================================
Provides cross-platform process inspection, safe termination, background
spawning, ``RecoveryLock``, and ``CircuitBreaker``.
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

BASE_DIR = Path(__file__).resolve().parent.parent.parent
if str(BASE_DIR) not in sys.path:
    sys.path.insert(0, str(BASE_DIR))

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

def run_cmd_safe(cmd: List[str], timeout: float = 3.0) -> str:
    """Run command safely with strict timeout and no shell interpretation."""
    try:
        extra_kwargs = {}
        if sys.platform == "win32":
            extra_kwargs["creationflags"] = subprocess.CREATE_NO_WINDOW
        res = subprocess.run(
            cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            text=True,
            timeout=timeout,
            check=False,
            **extra_kwargs
        )
        return res.stdout.strip()
    except Exception:
        return ""


def check_tcp_port(host: str, port: int, timeout: float = 1.5) -> bool:
    """Checks if a TCP port is open and listening."""
    try:
        with socket.create_connection((host, port), timeout=timeout):
            return True
    except Exception:
        return False


def is_termux_environment() -> bool:
    """Detects whether code is running within the Android Termux environment."""
    if "com.termux" in os.environ.get("PREFIX", ""):
        return True
    if os.environ.get("ANDROID_ROOT"):
        return True
    return os.path.exists("/data/data/com.termux")


def http_get_json(url: str, timeout: float = 2.5) -> Tuple[int, Optional[Dict[str, Any]], str]:
    """Issues a simple HTTP GET request and attempts to decode JSON."""
    import urllib.request
    import urllib.error

    req = urllib.request.Request(url, headers={"User-Agent": "PersonalServerDoctor/1.0"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            status = resp.status
            body = resp.read().decode("utf-8", errors="replace")
            try:
                data = json.loads(body)
                return status, data, body
            except Exception:
                return status, None, body
    except urllib.error.HTTPError as e:
        body = e.read().decode("utf-8", errors="replace") if hasattr(e, "read") else ""
        return e.code, None, body
    except Exception as e:
        return 0, None, str(e)


probe_http_endpoint = http_get_json


# ==============================================================================
# Process Inspection
# ==============================================================================

def check_process_alive(pid_int: int, pattern: Optional[str] = None) -> bool:
    """
    Cross-platform process liveness and command-line pattern matching.
    Reuses node-agent Win32/CIM query on Windows or os.kill/ps on Linux/Termux.
    """

    if pid_int <= 0:
        return False

    if sys.platform == "win32":
        try:
            # Delegate to node-agent Windows API implementation
            import importlib.util
            agent_script = BASE_DIR / "agent" / "node-agent.py"
            if agent_script.exists():
                spec = importlib.util.spec_from_file_location("node_agent_doc", str(agent_script))
                if spec and spec.loader:
                    mod = importlib.util.module_from_spec(spec)
                    spec.loader.exec_module(mod)
                    return mod._is_pid_alive_windows(pid_int, pattern=pattern)
        except Exception:
            pass

        # Built-in Windows fallback via tasklist/PowerShell
        try:
            cmd = ["powershell", "-NoProfile", "-NonInteractive", "-Command",
                   f"(Get-CimInstance Win32_Process -Filter 'ProcessId={pid_int}').CommandLine"]
            out = run_cmd_safe(cmd, timeout=3.0)
            if not out:
                return False
            if pattern:
                return pattern.lower().replace("\\", "/") in out.lower().replace("\\", "/")
            return True
        except Exception:
            return False

    # POSIX / Termux
    try:
        os.kill(pid_int, 0)
    except OSError:
        return False

    if pattern:
        args = run_cmd_safe(["ps", "-p", str(pid_int), "-o", "args="], timeout=2.0)
        return pattern in args

    return True


is_pid_alive = check_process_alive


def inspect_pid_file(pid_path: Path, pattern: str) -> Dict[str, Any]:
    """Inspects a PID file, validates its integer content, and tests process liveness."""
    doc_mod = sys.modules.get("scripts.doctor")
    _find_untracked = doc_mod.find_untracked_process if doc_mod else find_untracked_process
    _check_alive = doc_mod.check_process_alive if doc_mod else check_process_alive

    if not pid_path.exists():
        # Check if process is running untracked
        untracked_pid = _find_untracked(pattern)
        if untracked_pid:
            return {
                "status": "RUNNING_UNTRACKED",
                "pid": untracked_pid,
                "pid_file": str(pid_path.relative_to(BASE_DIR)),
                "message": f"Process running without PID file (PID: {untracked_pid})"
            }
        return {
            "status": "STOPPED",
            "pid": None,
            "pid_file": str(pid_path.relative_to(BASE_DIR)),
            "message": "Service stopped (PID file missing)"
        }

    try:
        raw = pid_path.read_text(encoding="utf-8").strip()
        pid = int(raw)
    except Exception:
        return {
            "status": "INVALID_PID_FILE",
            "pid": None,
            "pid_file": str(pid_path.relative_to(BASE_DIR)),
            "message": f"Corrupt PID file at {pid_path.name}"
        }

    if _check_alive(pid, pattern=pattern):
        return {
            "status": "RUNNING",
            "pid": pid,
            "pid_file": str(pid_path.relative_to(BASE_DIR)),
            "message": f"Process running (PID: {pid})"
        }
    else:
        # Check if running under another PID
        alt_pid = _find_untracked(pattern)
        if alt_pid:
            return {
                "status": "STALE_PID_FILE",
                "pid": pid,
                "actual_pid": alt_pid,
                "pid_file": str(pid_path.relative_to(BASE_DIR)),
                "message": f"Stale PID file (PID {pid} dead, but process alive at PID {alt_pid})"
            }
        return {
            "status": "STALE_PID_FILE",
            "pid": pid,
            "pid_file": str(pid_path.relative_to(BASE_DIR)),
            "message": f"Stale PID file (Process {pid} is dead)"
        }


def find_untracked_process(pattern: str) -> Optional[int]:
    """Finds an untracked process PID matching command pattern."""
    if sys.platform == "win32":
        try:
            pat_norm = pattern.lower().replace("\\", "/")
            cmd = ["powershell", "-NoProfile", "-NonInteractive", "-Command",
                   f"Get-CimInstance Win32_Process | Where-Object {{ $_.CommandLine -like '*{pat_norm}*' }} | Select-Object -ExpandProperty ProcessId -First 1"]
            res = run_cmd_safe(cmd, timeout=3.0)
            if res and res.isdigit():
                return int(res)
        except Exception:
            pass
        return None

    # POSIX / Termux
    out = run_cmd_safe(["pgrep", "-f", pattern], timeout=2.0)
    for line in out.splitlines():
        line = line.strip()
        if line.isdigit():
            p = int(line)
            if p != os.getpid():
                return p
    return None


# ==============================================================================
# Recovery Locking, Circuit Breaker & Process Management
# ==============================================================================

class RecoveryLock:
    """Guarantees mutually exclusive recovery and watchdog operations."""

    def __init__(self, lock_file: Path = RECOVERY_LOCK_FILE):
        self.lock_file = lock_file
        self.acquired = False

    def acquire(self) -> Tuple[bool, str]:
        if self.lock_file.exists():
            try:
                data = json.loads(self.lock_file.read_text(encoding="utf-8"))
                pid = data.get("pid")
                if pid and check_process_alive(pid):
                    return False, f"Recovery already in progress by PID {pid} (since {data.get('time', 'unknown')})"
            except Exception:
                pass
            # Stale lock file, remove it safely
            try:
                self.lock_file.unlink(missing_ok=True)
            except Exception:
                pass

        try:
            self.lock_file.parent.mkdir(parents=True, exist_ok=True)
            payload = {
                "pid": os.getpid(),
                "time": datetime.now(timezone.utc).isoformat(),
                "args": sys.argv
            }
            self.lock_file.write_text(json.dumps(payload, indent=2), encoding="utf-8")
            self.acquired = True
            return True, "Lock acquired"
        except Exception as e:
            return False, f"Failed to acquire recovery lock: {e}"

    def release(self):
        if self.acquired and self.lock_file.exists():
            try:
                self.lock_file.unlink(missing_ok=True)
            except Exception:
                pass
            self.acquired = False

    def __enter__(self):
        ok, msg = self.acquire()
        if not ok:
            raise RuntimeError(msg)
        return self

    def __exit__(self, exc_type, exc_val, exc_tb):
        self.release()


class CircuitBreaker:
    """Bounds recovery attempts and trips if a service fails repeated restarts."""

    def __init__(
        self,
        state_file: Path = RECOVERY_STATE_FILE,
        max_attempts: int = MAX_RECOVERY_ATTEMPTS,
        window_sec: int = RECOVERY_WINDOW_SECONDS
    ):
        self.state_file = state_file
        self.max_attempts = max_attempts
        self.window_sec = window_sec
        self.state = self._load()

    def _load(self) -> Dict[str, Any]:
        if self.state_file.exists():
            try:
                return json.loads(self.state_file.read_text(encoding="utf-8"))
            except Exception:
                pass
        return {"services": {}}

    def _save(self):
        try:
            self.state_file.parent.mkdir(parents=True, exist_ok=True)
            self.state_file.write_text(json.dumps(self.state, indent=2), encoding="utf-8")
        except Exception:
            pass

    def can_attempt(self, service: str) -> Tuple[bool, int, str]:
        svc_data = self.state.setdefault("services", {}).get(service, {})
        count = svc_data.get("count", 0)
        last_attempt = svc_data.get("last_attempt", 0)
        now = time.time()

        if (now - last_attempt) > self.window_sec:
            # Window expired, reset counter
            self.state.setdefault("services", {})[service] = {
                "count": 0,
                "last_attempt": now,
                "tripped": False
            }
            self._save()
            return True, 0, "Window clear"

        if count >= self.max_attempts:
            return False, count, f"Circuit breaker tripped: {count} failed recovery attempts within {self.window_sec}s"
        return True, count, f"Attempts: {count}/{self.max_attempts}"

    def record_attempt(self, service: str, success: bool):
        svc_data = self.state.setdefault("services", {}).setdefault(service, {"count": 0, "last_attempt": 0, "tripped": False})
        now = time.time()
        svc_data["last_attempt"] = now
        if success:
            svc_data["count"] = 0
            svc_data["tripped"] = False
        else:
            svc_data["count"] = svc_data.get("count", 0) + 1
            if svc_data["count"] >= self.max_attempts:
                svc_data["tripped"] = True
        self._save()

    def reset(self, service: Optional[str] = None):
        if service:
            self.state.setdefault("services", {}).pop(service, None)
        else:
            self.state = {"services": {}}
        self._save()


def safe_terminate_process(pid_int: int, pattern: str, timeout: float = 5.0) -> bool:
    """
    Terminates a process safely after verifying its command-line identity.
    Sends SIGTERM/graceful termination first, then SIGKILL only if confirmed matching.
    """
    if pid_int <= 0:
        return True
    if not check_process_alive(pid_int, pattern):
        return True  # Already dead or not matching

    if sys.platform == "win32":
        try:
            # Graceful termination first
            subprocess.run(
                ["taskkill", "/PID", str(pid_int)],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                check=False
            )
            start_t = time.time()
            while time.time() - start_t < timeout:
                if not check_process_alive(pid_int):
                    return True
                time.sleep(0.25)
            # Force kill if still alive
            if check_process_alive(pid_int, pattern):
                subprocess.run(
                    ["taskkill", "/F", "/PID", str(pid_int)],
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    check=False
                )
                time.sleep(0.5)
            return not check_process_alive(pid_int)
        except Exception:
            return False

    # POSIX / Termux
    try:
        import signal
        os.kill(pid_int, signal.SIGTERM)
        start_t = time.time()
        while time.time() - start_t < timeout:
            if not check_process_alive(pid_int):
                return True
            time.sleep(0.25)
        # Force kill
        if check_process_alive(pid_int, pattern):
            os.kill(pid_int, signal.SIGKILL)
            time.sleep(0.5)
        return not check_process_alive(pid_int)
    except OSError:
        return True
    except Exception:
        return False


def spawn_background_process(cmd: List[str], log_file: Path, cwd: Path) -> Optional[int]:
    """Spawns a detached background process redirecting output to log_file."""
    log_file.parent.mkdir(parents=True, exist_ok=True)
    out_f = open(log_file, "a", encoding="utf-8", errors="replace")
    env = dict(os.environ)
    if "SSL_CERT_FILE" not in env:
        for cert_candidate in [
            Path("/data/data/com.termux/files/usr/etc/tls/cert.pem"),
            Path("/etc/ssl/certs/ca-certificates.crt"),
        ]:
            if cert_candidate.exists():
                env["SSL_CERT_FILE"] = str(cert_candidate)
                env["SSL_CERT_DIR"] = str(cert_candidate.parent)
                break
    try:
        if sys.platform == "win32":
            # 0x00000008 = DETACHED_PROCESS, 0x00000200 = CREATE_NEW_PROCESS_GROUP
            flags = 0x00000008 | 0x00000200
            proc = subprocess.Popen(
                cmd,
                cwd=str(cwd),
                stdout=out_f,
                stderr=subprocess.STDOUT,
                creationflags=flags,
                close_fds=True,
                env=env
            )
            return proc.pid
        else:
            proc = subprocess.Popen(
                cmd,
                cwd=str(cwd),
                stdout=out_f,
                stderr=subprocess.STDOUT,
                start_new_session=True,
                close_fds=True,
                env=env
            )
            return proc.pid
    except Exception:
        return None


# ==============================================================================
# Diagnostic Engine
# ==============================================================================

