"""
PersonalServer Doctor — Diagnostic Checks Mixin
===============================================
Provides platform detection, resource checks, and live health probes for
SSH, Tailscale, Node API, Cloudflare Tunnel, Node Worker, and Controller.
"""

import json
import os
import platform
import re
import shutil
import socket
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

from scripts.doctor_pkg.utils import *


class DoctorChecksMixin:
    """OOP mixin implementing all read-only diagnostic checks for ``DiagnosticEngine``."""

    def detect_platform(self) -> Dict[str, Any]:
        """Detects and returns platform metadata."""
        env = self.detect_platform_and_role()
        return {
            "os": platform.system(),
            "platform": env["platform"],
            "architecture": env["architecture"],
            "python_version": platform.python_version(),
            "is_termux": env["is_termux"]
        }

    def read_node_identity(self) -> Dict[str, Any]:
        """Reads node identity configuration from disk."""
        if NODE_JSON.exists():
            try:
                with open(NODE_JSON, "r", encoding="utf-8") as f:
                    return json.load(f)
            except Exception:
                pass
        return {}

    def is_controller_host(self) -> bool:
        """Determines if local host is designated as a controller."""
        return (self.base_dir / "controller" / "controller.py").exists()

    def get_applicable_services(self) -> List[str]:
        """Returns the list of service names applicable to this host."""
        env = self.detect_platform_and_role()
        identity = self.read_node_identity()
        role = identity.get("role", env.get("configured_role", "node"))
        is_controller = self.is_controller_host()

        services = []
        is_termux = env["is_termux"]
        if is_termux or sys.platform.startswith("linux"):
            services.append("ssh")
        services.append("tailscale")

        if is_controller:
            services.append("controller_router")

        if (not is_controller) or role in ("node", "compute", "storage", "ingress") or env.get("has_node_api_files"):
            services.append("node_api")
            services.append("node_worker")

        if env.get("has_cloudflared") or (SECRETS_DIR / "cloudflared.token").exists():
            services.append("cloudflare_tunnel")

        return services

    def check_service_process(self, pid_file: Path, pattern: str) -> Dict[str, Any]:
        """Inspects a PID file and verifies running process."""
        return inspect_pid_file(pid_file, pattern)

    def find_untracked_process(self, pattern: str) -> Optional[int]:
        """Finds untracked process matching command pattern."""
        return self._doc().find_untracked_process(pattern)

    def detect_platform_and_role(self) -> Dict[str, Any]:
        """Detects OS platform, Termux environment, and configured node role."""
        is_termux = self._doc().is_termux_environment()
        os_name = "termux" if is_termux else sys.platform

        node_id = "unknown"
        node_name = platform.node()
        role = "unknown"

        # Check node configuration
        if NODE_JSON.exists():
            try:
                with open(NODE_JSON, "r", encoding="utf-8") as f:
                    d = json.load(f)
                    node_id = d.get("node_id", node_id)
                    node_name = d.get("name", node_name)
                    role = d.get("role", role)
            except Exception:
                pass
        elif NODE_CONF.exists():
            try:
                with open(NODE_CONF, "r", encoding="utf-8") as f:
                    for line in f:
                        if line.startswith("NODE_ID="):
                            node_id = line.split("=", 1)[1].strip()
                        elif line.startswith("NODE_NAME="):
                            node_name = line.split("=", 1)[1].strip()
                        elif line.startswith("NODE_ROLE="):
                            role = line.split("=", 1)[1].strip()
            except Exception:
                pass

        has_controller_files = (self.base_dir / "controller" / "controller.py").exists()
        has_node_api_files = (self.base_dir / "services" / "node-api" / "app.py").exists()
        has_cloudflared = bool(shutil.which("cloudflared")) or (SECRETS_DIR / "cloudflared.token").exists()

        return {
            "platform": os_name,
            "is_termux": is_termux,
            "architecture": platform.machine(),
            "hostname": node_name,
            "node_id": node_id,
            "configured_role": role,
            "has_controller_files": has_controller_files,
            "has_node_api_files": has_node_api_files,
            "has_cloudflared": has_cloudflared,
        }

    def check_system_resources(self, is_termux: bool) -> Dict[str, Any]:
        """Checks available disk space, memory, and Android wake-lock status."""
        data: Dict[str, Any] = {"status": STATUS_HEALTHY, "details": {}}

        # Disk space
        try:
            target_path = Path.home() if is_termux else self.base_dir
            usage = shutil.disk_usage(target_path)
            free_gb = round(usage.free / (1024 ** 3), 2)
            total_gb = round(usage.total / (1024 ** 3), 2)
            used_pct = round((usage.used / usage.total) * 100, 1)

            data["details"]["disk"] = {
                "free_gb": free_gb,
                "total_gb": total_gb,
                "used_pct": used_pct,
            }

            if used_pct >= 95.0 or free_gb < 1.0:
                data["status"] = STATUS_ACTION
                self.manual_actions.append(f"Disk space critically low: {free_gb} GB free ({used_pct}% used). Free disk space on {target_path}.")
            elif used_pct >= 85.0:
                data["status"] = STATUS_DEGRADED
                self.warnings.append(f"Disk space warning: {used_pct}% used ({free_gb} GB free).")
        except Exception as e:
            data["details"]["disk"] = {"error": str(e)}

        # Memory (POSIX / Termux)
        if Path("/proc/meminfo").exists():
            try:
                meminfo = {}
                with open("/proc/meminfo", "r", encoding="utf-8") as f:
                    for line in f:
                        parts = line.split(":")
                        if len(parts) == 2:
                            meminfo[parts[0].strip()] = parts[1].strip()

                total_kb = int(meminfo.get("MemTotal", "0 kB").split()[0])
                avail_kb = int(meminfo.get("MemAvailable", meminfo.get("MemFree", "0 kB")).split()[0])
                if total_kb > 0:
                    avail_mb = round(avail_kb / 1024, 1)
                    used_pct = round(((total_kb - avail_kb) / total_kb) * 100, 1)
                    data["details"]["memory"] = {
                        "available_mb": avail_mb,
                        "used_pct": used_pct
                    }
                    if used_pct >= 95.0:
                        data["status"] = STATUS_DEGRADED
                        self.warnings.append(f"Memory pressure high: {used_pct}% used ({avail_mb} MB available).")
            except Exception:
                pass

        # Android Termux Wake-Lock check
        if is_termux:
            wake_lock_tool = shutil.which("termux-wake-lock")
            data["details"]["termux_wake_lock"] = {
                "installed": bool(wake_lock_tool)
            }
            if not wake_lock_tool:
                data["status"] = STATUS_DEGRADED
                self.warnings.append("termux-wake-lock utility missing. Background tasks may be killed by Android Doze.")

        return data

    def check_configuration_files(self, env: Dict[str, Any]) -> Dict[str, Any]:
        """Checks existence and permissions of required configuration files."""
        res: Dict[str, Any] = {"status": STATUS_HEALTHY, "details": {}}

        # Node identity file
        has_identity = NODE_JSON.exists() or NODE_CONF.exists()
        res["details"]["node_identity"] = {
            "exists": has_identity,
            "path": "config/node.json" if NODE_JSON.exists() else ("config/node.conf" if NODE_CONF.exists() else None)
        }
        if not has_identity and not env.get("has_controller_files"):
            res["status"] = STATUS_ACTION
            self.manual_actions.append("Node identity missing. Run 'python agent/node-agent.py info' or create config/node.json.")

        # Enrollment token check
        enrollment_token = SECRETS_DIR / "enrollment.token"
        has_token = enrollment_token.exists() and enrollment_token.stat().st_size > 0
        res["details"]["enrollment_token"] = {
            "exists": has_token,
            "path": "config/secrets/enrollment.token"
        }

        # Cloudflare token check
        if env.get("has_cloudflared"):
            cf_token = SECRETS_DIR / "cloudflared.token"
            has_cf = cf_token.exists() and cf_token.stat().st_size > 0
            res["details"]["cloudflared_token"] = {
                "exists": has_cf,
                "path": "config/secrets/cloudflared.token"
            }
            if not has_cf:
                res["status"] = STATUS_ACTION
                self.manual_actions.append("Cloudflare Tunnel token missing. Place token in config/secrets/cloudflared.token.")

        return res

    def check_ssh_service(self, is_termux: bool) -> Dict[str, Any]:
        """Verifies SSH service availability (port 8022 for Termux)."""
        port = 8022 if is_termux else 22
        listening = check_tcp_port("127.0.0.1", port, timeout=1.5)

        data = {
            "status": STATUS_HEALTHY if listening else STATUS_ACTION,
            "port": port,
            "listening": listening,
            "message": f"SSH listening on 127.0.0.1:{port}" if listening else f"SSH not responding on port {port}"
        }

        if not listening:
            if is_termux:
                self.manual_actions.append(f"Termux OpenSSH is not running on port {port}. Start it by running: sshd")
            else:
                self.warnings.append(f"SSH port {port} is not listening locally.")
                data["status"] = STATUS_DEGRADED

        return data

    def check_tailscale(self) -> Dict[str, Any]:
        """Checks Tailscale status and peer reachability without mutating state."""
        tailscale_bin = shutil.which("tailscale")
        if not tailscale_bin:
            ts_ip = None
            try:
                ip_out = self._doc().run_cmd_safe(["ip", "-4", "addr", "show"], timeout=2.0) or self._doc().run_cmd_safe(["ifconfig"], timeout=2.0)
                for line in ip_out.splitlines():
                    if "inet 100." in line:
                        for token in line.split():
                            if token.startswith("100."):
                                ts_ip = token.split("/")[0]
                                break
                        if ts_ip:
                            break
            except Exception:
                pass
            if ts_ip:
                return {
                    "status": STATUS_HEALTHY,
                    "installed": False,
                    "tailscale_ip": ts_ip,
                    "backend_state": "Running (Android VPN App)",
                    "message": f"Tailscale active via Android VPN (IP: {ts_ip})"
                }
            return {
                "status": STATUS_DEGRADED,
                "installed": False,
                "message": "tailscale CLI not found on PATH (may be running as Android VPN App)"
            }

        # Run tailscale status --json
        raw = self._doc().run_cmd_safe(["tailscale", "status", "--json"], timeout=2.5)
        if not raw:
            # Fallback to plain tailscale status
            plain = self._doc().run_cmd_safe(["tailscale", "status"], timeout=2.5)
            if plain:
                is_running = "Logged out" not in plain and "Stopped" not in plain
                return {
                    "status": STATUS_HEALTHY if is_running else STATUS_DEGRADED,
                    "installed": True,
                    "backend_state": "Running" if is_running else "Stopped",
                    "message": "Tailscale active" if is_running else "Tailscale stopped or logged out"
                }
            return {
                "status": STATUS_DEGRADED,
                "installed": True,
                "message": "Unable to query tailscale daemon (daemon may be stopped)"
            }

        try:
            data = json.loads(raw)
            backend_state = data.get("BackendState", "Unknown")
            self_node = data.get("Self", {})
            self_ips = self_node.get("TailscaleIPs", [])
            online = self_node.get("Online", backend_state.lower() == "running")
            peers = data.get("Peer", {})

            peer_summary = []
            peers_online = 0
            for _, p in peers.items():
                is_p_online = p.get("Online", False)
                if is_p_online:
                    peers_online += 1
                peer_summary.append({
                    "hostname": p.get("HostName", "unknown"),
                    "online": is_p_online,
                    "active": p.get("Active", False),
                })

            is_healthy = backend_state.lower() == "running" and online
            st = STATUS_HEALTHY if is_healthy else STATUS_DEGRADED

            if not is_healthy:
                self.manual_actions.append(f"Tailscale is {backend_state}. Verify connection via: tailscale up")

            return {
                "status": st,
                "installed": True,
                "backend_state": backend_state,
                "tailscale_ip": self_ips[0] if self_ips else None,
                "online": online,
                "peers_count": len(peers),
                "peers_online": peers_online,
                "peers": peer_summary[:5]  # Limit to 5 peers in report
            }
        except Exception:
            return {
                "status": STATUS_DEGRADED,
                "installed": True,
                "message": "Failed to parse tailscale status"
            }

    def check_node_api(self) -> Dict[str, Any]:
        """Checks Node API process, PID consistency, port, and /health endpoint."""
        pattern = "services/node-api/app.py"
        pid_info = self.check_service_process(NODE_API_PID_FILE, pattern)
        port_open = check_tcp_port("127.0.0.1", 8080, timeout=1.5)
        is_running = pid_info["status"] in ("RUNNING", "RUNNING_UNTRACKED")
        effective_pid = pid_info.get("pid")

        data: Dict[str, Any] = {
            "status": STATUS_HEALTHY,
            "port": 8080,
            "port_open": port_open,
            "process": pid_info,
            "endpoint": "http://127.0.0.1:8080/health"
        }

        if not is_running:
            data["status"] = STATUS_ACTION
            start_cmd = "python services/node-api/app.py" if sys.platform == "win32" else "bash scripts/start.sh"
            if pid_info["status"] == "STALE_PID_FILE":
                self.manual_actions.append(f"Node API has a stale PID file (PID {pid_info.get('pid')} is dead). Service stopped.")
            else:
                self.manual_actions.append(f"Node API is stopped. Start with: {start_cmd}")
            return data

        if pid_info["status"] == "RUNNING_UNTRACKED":
            self.warnings.append(f"Node API process running (PID: {effective_pid}) but untracked by runtime/node-api.pid.")

        # Check Health endpoint
        code, body_json, raw = self._doc().http_get_json("http://127.0.0.1:8080/health", timeout=6.0)
        is_online = bool(code == 200 and body_json and body_json.get("status") in ("online", True, "ok", "healthy"))
        data["health_response"] = {
            "http_status": code,
            "is_online": is_online
        }

        if is_online:
            data["status"] = STATUS_DEGRADED if pid_info["status"] == "RUNNING_UNTRACKED" else STATUS_HEALTHY
        else:
            data["status"] = STATUS_DEGRADED
            self.warnings.append(f"Node API running on PID {effective_pid} but /health returned HTTP {code}: {raw[:80]}")

        return data

    def check_cloudflare_tunnel(self) -> Dict[str, Any]:
        """Checks cloudflared process, log error patterns, and connection status."""
        pattern = "cloudflared"
        pid_info = self.check_service_process(CLOUDFLARED_PID_FILE, pattern)
        is_running = pid_info["status"] in ("RUNNING", "RUNNING_UNTRACKED")
        effective_pid = pid_info.get("pid")

        data: Dict[str, Any] = {
            "status": STATUS_HEALTHY,
            "process": pid_info,
            "log_file": str(CLOUDFLARED_LOG.relative_to(BASE_DIR)) if CLOUDFLARED_LOG.exists() else None,
            "connection_state": "UNKNOWN"
        }

        if not is_running:
            data["status"] = STATUS_ACTION
            data["connection_state"] = "DISCONNECTED"
            start_cmd = "cloudflared tunnel run" if sys.platform == "win32" else "bash scripts/start.sh"
            if pid_info["status"] == "STALE_PID_FILE":
                self.manual_actions.append(f"Cloudflare Tunnel has a stale PID file (PID {pid_info.get('pid')} is dead). Service stopped.")
            else:
                self.manual_actions.append(f"Cloudflare Tunnel is stopped. Start with: {start_cmd}")
            return data

        if pid_info["status"] == "RUNNING_UNTRACKED":
            self.warnings.append(f"Cloudflare Tunnel running (PID: {effective_pid}) but untracked by runtime/cloudflared.pid.")

        # Inspect log for recent connection / error patterns
        if CLOUDFLARED_LOG.exists():
            try:
                lines = CLOUDFLARED_LOG.read_text(encoding="utf-8", errors="replace").splitlines()[-40:]
                log_text = "\n".join(lines)

                has_connected = any(
                    marker in log_text for marker in [
                        "Registered tunnel connection",
                        "QUIC connection successful",
                        "Connection registered",
                        "PASS",
                    ]
                )

                has_quic_err = "Failed to create new quic connection" in log_text or ("QUIC" in log_text and "error" in log_text.lower())
                has_retry_err = "retrying in" in log_text.lower() or "failed to dial to edge" in log_text.lower()

                if has_retry_err or has_quic_err:
                    data["status"] = STATUS_DEGRADED
                    data["connection_state"] = "RETRYING_OR_DEGRADED"
                    if has_quic_err:
                        self.warnings.append("Cloudflare Tunnel experiencing QUIC connectivity issues. (Carrier may block UDP 7844).")
                    else:
                        self.warnings.append("Cloudflare Tunnel logs indicate reconnect attempts.")
                elif has_connected:
                    data["connection_state"] = "CONNECTED"
                else:
                    data["connection_state"] = "ACTIVE"

                # Provide 3 sanitized log excerpts
                sanitized_excerpts = [redact_sensitive_text(l) for l in lines[-3:] if l.strip()]
                data["recent_log_excerpts"] = sanitized_excerpts
            except Exception as e:
                data["log_error"] = str(e)

        return data

    def check_node_worker(self) -> Dict[str, Any]:
        """Checks Node Worker daemon process and registration state."""
        pattern = "agent/node-agent.py work"
        pid_info = self.check_service_process(NODE_WORKER_PID_FILE, pattern)
        is_running = pid_info["status"] in ("RUNNING", "RUNNING_UNTRACKED")
        effective_pid = pid_info.get("pid")

        reg_file = RUNTIME_DIR / "registration.json"
        is_registered = reg_file.exists()

        data: Dict[str, Any] = {
            "status": STATUS_HEALTHY,
            "process": pid_info,
            "registered": is_registered,
        }

        if is_registered:
            try:
                with open(reg_file, "r", encoding="utf-8") as f:
                    reg_data = json.load(f)
                    data["controller_url"] = reg_data.get("controller_url")
                    data["node_id"] = reg_data.get("node_id")
            except Exception:
                pass

        if not is_running:
            data["status"] = STATUS_DEGRADED
            start_cmd = "python agent/node-agent.py work --daemon"
            self.warnings.append(f"Node Worker daemon is not running. Start with: {start_cmd}")
        else:
            if pid_info["status"] == "RUNNING_UNTRACKED":
                self.warnings.append(f"Node Worker process running (PID: {effective_pid}) but untracked by runtime/node-worker.pid.")
            if not is_registered:
                data["status"] = STATUS_DEGRADED
                self.warnings.append("Node Worker process running but registration state missing at runtime/registration.json.")

        return data

    def check_controller_and_router(self) -> Dict[str, Any]:
        """Checks Controller HTTP service (:8000) and App Router (:8088) if present."""
        data: Dict[str, Any] = {"status": STATUS_HEALTHY}

        # Check Controller port 8000
        ctrl_listening = check_tcp_port("127.0.0.1", 8000, timeout=1.5)
        ctrl_code, ctrl_data, _ = self._doc().http_get_json("http://127.0.0.1:8000/health", timeout=2.0)

        data["controller"] = {
            "port": 8000,
            "listening": ctrl_listening,
            "http_status": ctrl_code,
            "healthy": ctrl_code in (200, 404, 401)  # If listening and returns HTTP, it is active
        }

        # Check App Router port 8088
        router_listening = check_tcp_port("127.0.0.1", 8088, timeout=1.5)
        data["app_router"] = {
            "port": 8088,
            "listening": router_listening
        }

        if not ctrl_listening:
            data["status"] = STATUS_DEGRADED
            self.warnings.append("Cluster Controller is not listening on 127.0.0.1:8000.")

        return data

    def run_all(self) -> Dict[str, Any]:
        """Executes full diagnostic audit based on local applicability."""
        env = self.detect_platform_and_role()
        is_termux = env["is_termux"]

        self.results["environment"] = env
        self.results["timestamp"] = self.timestamp
        self.results["services"] = {}

        # 1. System resources
        self.results["resources"] = self.check_system_resources(is_termux)

        # 2. Configuration files
        self.results["config_files"] = self.check_configuration_files(env)

        # 3. SSH Service (for Termux or Linux)
        if is_termux or sys.platform.startswith("linux"):
            self.results["services"]["ssh"] = self.check_ssh_service(is_termux)

        # 4. Tailscale status
        self.results["services"]["tailscale"] = self.check_tailscale()

        # 5. Node API (if applicable)
        if env["has_node_api_files"] or env["configured_role"] in ("compute", "storage", "ingress"):
            self.results["services"]["node_api"] = self.check_node_api()

        # 6. Cloudflare Tunnel (if applicable)
        if env["has_cloudflared"] or (SECRETS_DIR / "cloudflared.token").exists():
            self.results["services"]["cloudflare_tunnel"] = self.check_cloudflare_tunnel()

        # 7. Node Worker Daemon (if applicable)
        if (BASE_DIR / "agent" / "node-agent.py").exists():
            self.results["services"]["node_worker"] = self.check_node_worker()

        # 8. Controller & Router (if controller files exist on host)
        if env["has_controller_files"]:
            self.results["services"]["controller_router"] = self.check_controller_and_router()

        # Compute overall summary status
        has_action = bool(self.manual_actions)
        for _, check in self.results.get("services", {}).items():
            if check.get("status") == STATUS_ACTION:
                has_action = True
                break

        has_degraded = bool(self.warnings) or (self.results.get("resources", {}).get("status") == STATUS_DEGRADED)
        for _, check in self.results.get("services", {}).items():
            if check.get("status") == STATUS_DEGRADED:
                has_degraded = True
                break

        if has_action:
            self.summary_status = STATUS_ACTION
        elif has_degraded:
            self.summary_status = STATUS_DEGRADED
        else:
            self.summary_status = STATUS_HEALTHY

        self.results["summary"] = {
            "status": self.summary_status,
            "manual_actions": self.manual_actions,
            "warnings": self.warnings
        }

        return self.results

    def save_report(self) -> Path:
        """Saves a timestamped, sanitized report (JSON and text) to runtime/reports/."""
        if not self.results:
            self.run_all()
        REPORTS_DIR.mkdir(parents=True, exist_ok=True)
        t_slug = datetime.now(timezone.utc).strftime("%Y%m%d_%H%M%S")
        json_file = REPORTS_DIR / f"doctor_{t_slug}.json"
        txt_file = REPORTS_DIR / f"doctor_{t_slug}.txt"

        # Sanitize data before persistence
        sanitized = redact_sensitive_data(self.results)
        with open(json_file, "w", encoding="utf-8") as f:
            json.dump(sanitized, f, indent=2)

        # Write text report
        with open(txt_file, "w", encoding="utf-8") as f:
            f.write(self._doc().format_text_report(sanitized))

        return json_file

