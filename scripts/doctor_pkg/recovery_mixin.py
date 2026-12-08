"""
PersonalServer Doctor — Self-Healing Recovery & Watchdog Mixin
==============================================================
Implements locked, circuit-breaker-guarded recovery actions for Node API,
Cloudflare Tunnel, Node Worker, Controller/Router, SSH, Tailscale, and Watchdog.
"""

import json
import os
import platform
import shutil
import signal
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from scripts.doctor_pkg.utils import *


class DoctorRecoveryMixin:
    """OOP mixin implementing automated service repair and watchdog loop."""

    def repair(self, dry_run: bool = False) -> Dict[str, Any]:
        """
        Executes targeted, safe self-healing recovery on unhealthy components.
        Enforces locking, circuit breakers, process verification, and post-restart validation.
        """
        diag = self.run_all()
        summary = diag.get("summary", {})
        initial_status = summary.get("status", STATUS_HEALTHY)

        if initial_status == STATUS_HEALTHY:
            recovery_info = {
                "initial_status": STATUS_HEALTHY,
                "final_status": STATUS_HEALTHY,
                "dry_run": dry_run,
                "actions": [],
                "message": "All services healthy. No recovery action needed.",
                "verification": {}
            }
            self.recovery_results = recovery_info
            self.results["recovery"] = recovery_info
            return recovery_info

        actions_taken = []
        lock = RecoveryLock(RECOVERY_LOCK_FILE)

        if not dry_run:
            ok, msg = lock.acquire()
            if not ok:
                recovery_info = {
                    "initial_status": initial_status,
                    "final_status": STATUS_DEGRADED,
                    "dry_run": dry_run,
                    "error": msg,
                    "actions": []
                }
                self.recovery_results = recovery_info
                self.results["recovery"] = recovery_info
                return recovery_info

        try:
            cb = CircuitBreaker(RECOVERY_STATE_FILE)
            env = diag.get("environment", {})
            is_termux = env.get("is_termux", False)
            services = diag.get("services", {})

            # 1. Termux wake-lock
            if is_termux:
                act = self.repair_termux_wake_lock(dry_run=dry_run)
                if act:
                    actions_taken.append(act)

            # 2. Repair each applicable unhealthy service
            for s_name, s_data in services.items():
                s_status = s_data.get("status", STATUS_HEALTHY)
                if s_status in (STATUS_DEGRADED, STATUS_ACTION):
                    can_try, count, cb_msg = cb.can_attempt(s_name)
                    if not can_try:
                        actions_taken.append({
                            "service": s_name,
                            "action": "SKIPPED_CIRCUIT_BREAKER",
                            "message": f"Circuit breaker tripped ({count} recent failures). Manual repair required.",
                            "success": False
                        })
                        continue

                    act = self.repair_service(s_name, dry_run=dry_run)
                    if act:
                        actions_taken.append(act)
                        if not dry_run:
                            cb.record_attempt(s_name, success=act.get("success", False))

            # 3. Post-recovery verification
            verification = {}
            if not dry_run:
                time.sleep(1.0)
                re_diag = self.run_all()
                re_summary = re_diag.get("summary", {})
                re_status = re_summary.get("status", STATUS_HEALTHY)

                final_status = STATUS_RECOVERED if re_status == STATUS_HEALTHY else re_status
                self.summary_status = final_status
                self.results["summary"]["status"] = final_status

                verification = {
                    "status_after_repair": re_status,
                    "services": re_diag.get("services", {}),
                    "warnings": re_summary.get("warnings", []),
                    "manual_actions": re_summary.get("manual_actions", [])
                }
            else:
                final_status = initial_status

            recovery_info = {
                "initial_status": initial_status,
                "final_status": final_status,
                "dry_run": dry_run,
                "actions": actions_taken,
                "verification": verification
            }
            self.recovery_results = recovery_info
            self.results["recovery"] = recovery_info
            return recovery_info
        finally:
            if not dry_run:
                lock.release()

    def repair_service(self, service_name: str, dry_run: bool = False) -> Optional[Dict[str, Any]]:
        """Dispatches targeted repair for a named service."""
        if service_name == "node_api":
            return self.repair_node_api(dry_run=dry_run)
        elif service_name == "node_worker":
            return self.repair_node_worker(dry_run=dry_run)
        elif service_name == "cloudflare_tunnel":
            return self.repair_cloudflare_tunnel(dry_run=dry_run)
        elif service_name == "ssh":
            return self.repair_ssh(dry_run=dry_run)
        elif service_name == "controller_router":
            return self.repair_controller_and_router(dry_run=dry_run)
        elif service_name == "tailscale":
            return self.repair_tailscale(dry_run=dry_run)
        return None

    def repair_node_api(self, dry_run: bool = False) -> Dict[str, Any]:
        """Safely recovers Node API service."""
        node_api_info = self.check_node_api()
        proc_info = node_api_info.get("process", {})
        proc_st = proc_info.get("status")
        pid = proc_info.get("pid")
        is_online = node_api_info.get("health_response", {}).get("is_online", False)

        # 1. Untracked process that is healthy: adopt it
        if proc_st == "RUNNING_UNTRACKED" and is_online:
            if dry_run:
                return {
                    "service": "node_api",
                    "action": "WOULD_ADOPT_PID",
                    "message": f"Would adopt running Node API PID {pid} into runtime/node-api.pid",
                    "success": True
                }
            NODE_API_PID_FILE.write_text(f"{pid}\n", encoding="utf-8")
            return {
                "service": "node_api",
                "action": "ADOPTED_PID",
                "message": f"Adopted untracked Node API process (PID {pid})",
                "success": True
            }

        # 2. Stale PID file: adopt untracked process if running and healthy, otherwise remove it
        if proc_st == "STALE_PID_FILE":
            alt_pid = proc_info.get("untracked_pid")
            if alt_pid and self._doc().check_process_alive(alt_pid, pattern) and is_online:
                if dry_run:
                    return {
                        "service": "node_api",
                        "action": "WOULD_ADOPT_PID",
                        "message": f"Would adopt running Node API PID {alt_pid} into runtime/node-api.pid",
                        "success": True
                    }
                NODE_API_PID_FILE.write_text(f"{alt_pid}\n", encoding="utf-8")
                return {
                    "service": "node_api",
                    "action": "ADOPTED_PID",
                    "message": f"Adopted running Node API process (PID {alt_pid})",
                    "success": True
                }
            if not dry_run and NODE_API_PID_FILE.exists():
                NODE_API_PID_FILE.unlink(missing_ok=True)

        # 3. Running but unresponsive / unhealthy: terminate verified PID
        if proc_st in ("RUNNING", "RUNNING_UNTRACKED") and not is_online:
            if dry_run:
                return {
                    "service": "node_api",
                    "action": "WOULD_RESTART_UNHEALTHY",
                    "message": f"Would terminate unresponsive Node API PID {pid} and restart",
                    "success": True
                }
            safe_terminate_process(pid, "services/node-api/app.py")
            NODE_API_PID_FILE.unlink(missing_ok=True)

        # 4. Start Node API
        script_path = self.base_dir / "services" / "node-api" / "app.py"
        if not script_path.exists():
            return {
                "service": "node_api",
                "action": "FAILED",
                "message": f"Missing script at {script_path.relative_to(self.base_dir)}",
                "success": False
            }

        if dry_run:
            return {
                "service": "node_api",
                "action": "WOULD_START",
                "message": "Would launch Node API on 127.0.0.1:8080",
                "success": True
            }

        cmd = [sys.executable, str(script_path)]
        new_pid = self._doc().spawn_background_process(cmd, NODE_API_LOG, self.base_dir)
        if not new_pid:
            return {
                "service": "node_api",
                "action": "FAILED",
                "message": "Failed to spawn Node API process",
                "success": False
            }

        NODE_API_PID_FILE.write_text(f"{new_pid}\n", encoding="utf-8")

        # 5. Post-restart health check with retries
        verified = False
        for _ in range(10):
            time.sleep(0.5)
            code, body, _ = self._doc().http_get_json("http://127.0.0.1:8080/health", timeout=1.5)
            if code == 200 and body and body.get("status") in ("online", True, "ok", "healthy"):
                verified = True
                break

        return {
            "service": "node_api",
            "action": "STARTED" if verified else "STARTED_UNVERIFIED",
            "message": f"Node API started (PID {new_pid})" + (" and verified healthy" if verified else " but health probe failed"),
            "pid": new_pid,
            "success": verified
        }

    def repair_node_worker(self, dry_run: bool = False) -> Dict[str, Any]:
        """Safely recovers Node Worker daemon."""
        worker_info = self.check_node_worker()
        proc_info = worker_info.get("process", {})
        proc_st = proc_info.get("status")
        pid = proc_info.get("pid")

        # 1. Untracked process: adopt it
        if proc_st == "RUNNING_UNTRACKED":
            if dry_run:
                return {
                    "service": "node_worker",
                    "action": "WOULD_ADOPT_PID",
                    "message": f"Would adopt running Node Worker PID {pid} into runtime/node-worker.pid",
                    "success": True
                }
            NODE_WORKER_PID_FILE.write_text(f"{pid}\n", encoding="utf-8")
            return {
                "service": "node_worker",
                "action": "ADOPTED_PID",
                "message": f"Adopted untracked Node Worker process (PID {pid})",
                "success": True
            }

        # 2. Stale PID file: remove it
        if proc_st == "STALE_PID_FILE":
            if not dry_run and NODE_WORKER_PID_FILE.exists():
                NODE_WORKER_PID_FILE.unlink(missing_ok=True)

        # 3. Check registration state
        reg_file = RUNTIME_DIR / "registration.json"
        if not reg_file.exists():
            return {
                "service": "node_worker",
                "action": "MANUAL_ACTION_REQUIRED",
                "message": "Node registration missing. Run: python agent/node-agent.py register",
                "success": False
            }

        # 4. Start Worker
        script_path = self.base_dir / "agent" / "node-agent.py"
        if not script_path.exists():
            return {
                "service": "node_worker",
                "action": "FAILED",
                "message": "Missing node-agent.py script",
                "success": False
            }

        if dry_run:
            return {
                "service": "node_worker",
                "action": "WOULD_START",
                "message": "Would launch Node Worker daemon (agent/node-agent.py work --daemon)",
                "success": True
            }

        cmd = [sys.executable, str(script_path), "work", "--daemon"]
        new_pid = self._doc().spawn_background_process(cmd, NODE_WORKER_LOG, self.base_dir)
        if not new_pid:
            return {
                "service": "node_worker",
                "action": "FAILED",
                "message": "Failed to spawn Node Worker process",
                "success": False
            }

        NODE_WORKER_PID_FILE.write_text(f"{new_pid}\n", encoding="utf-8")
        time.sleep(1.0)
        verified = self._doc().check_process_alive(new_pid, "agent/node-agent.py work")

        return {
            "service": "node_worker",
            "action": "STARTED" if verified else "FAILED",
            "message": f"Node Worker daemon started (PID {new_pid})" if verified else "Worker process failed to stay alive",
            "pid": new_pid,
            "success": verified
        }

    def repair_cloudflare_tunnel(self, dry_run: bool = False) -> Dict[str, Any]:
        """Safely recovers Cloudflare Tunnel with fallback detection."""
        cf_bin = shutil.which("cloudflared")
        if not cf_bin:
            return {
                "service": "cloudflare_tunnel",
                "action": "MANUAL_ACTION_REQUIRED",
                "message": "cloudflared binary not found in PATH",
                "success": False
            }

        token_file = SECRETS_DIR / "cloudflared.token"
        if not token_file.exists() or token_file.stat().st_size == 0:
            return {
                "service": "cloudflare_tunnel",
                "action": "MANUAL_ACTION_REQUIRED",
                "message": "Token missing at config/secrets/cloudflared.token",
                "success": False
            }

        cf_info = self.check_cloudflare_tunnel()
        proc_info = cf_info.get("process", {})
        proc_st = proc_info.get("status")
        pid = proc_info.get("pid")

        # 1. Adopt untracked PID
        if proc_st == "RUNNING_UNTRACKED" and cf_info.get("connection_state") in ("CONNECTED", "ACTIVE"):
            if dry_run:
                return {
                    "service": "cloudflare_tunnel",
                    "action": "WOULD_ADOPT_PID",
                    "message": f"Would adopt running cloudflared PID {pid} into runtime/cloudflared.pid",
                    "success": True
                }
            CLOUDFLARED_PID_FILE.write_text(f"{pid}\n", encoding="utf-8")
            return {
                "service": "cloudflare_tunnel",
                "action": "ADOPTED_PID",
                "message": f"Adopted untracked cloudflared process (PID {pid})",
                "success": True
            }

        # 2. Terminate hung/retrying process
        if proc_st in ("RUNNING", "RUNNING_UNTRACKED"):
            if dry_run:
                return {
                    "service": "cloudflare_tunnel",
                    "action": "WOULD_RESTART_DEGRADED",
                    "message": f"Would restart degraded cloudflared PID {pid}",
                    "success": True
                }
            safe_terminate_process(pid, "cloudflared")
            CLOUDFLARED_PID_FILE.unlink(missing_ok=True)

        if proc_st == "STALE_PID_FILE":
            if not dry_run and CLOUDFLARED_PID_FILE.exists():
                CLOUDFLARED_PID_FILE.unlink(missing_ok=True)

        # 3. Check logs for QUIC protocol errors
        quic_fallback = False
        if CLOUDFLARED_LOG.exists():
            try:
                log_txt = CLOUDFLARED_LOG.read_text(encoding="utf-8", errors="replace")[-2000:]
                if "Failed to create new quic connection" in log_txt or "QUIC" in log_txt:
                    quic_fallback = True
            except Exception:
                pass

        cmd = [cf_bin, "tunnel", "--no-prechecks", "run", "--token-file", str(token_file)]
        if quic_fallback:
            cmd.extend(["--protocol", "http2"])

        if dry_run:
            return {
                "service": "cloudflare_tunnel",
                "action": "WOULD_START",
                "message": f"Would launch cloudflared tunnel {'with HTTP/2 fallback' if quic_fallback else ''}",
                "success": True
            }

        new_pid = self._doc().spawn_background_process(cmd, CLOUDFLARED_LOG, self.base_dir)
        if not new_pid:
            return {
                "service": "cloudflare_tunnel",
                "action": "FAILED",
                "message": "Failed to spawn cloudflared process",
                "success": False
            }

        CLOUDFLARED_PID_FILE.write_text(f"{new_pid}\n", encoding="utf-8")
        time.sleep(2.0)
        verified = self._doc().check_process_alive(new_pid, "cloudflared")

        return {
            "service": "cloudflare_tunnel",
            "action": "STARTED" if verified else "FAILED",
            "message": f"Cloudflare Tunnel started (PID {new_pid})" + (" with HTTP/2 fallback" if quic_fallback else ""),
            "pid": new_pid,
            "success": verified
        }

    def repair_ssh(self, dry_run: bool = False) -> Optional[Dict[str, Any]]:
        """Safely recovers SSH on Termux."""
        if not self._doc().is_termux_environment():
            return None

        ssh_info = self.check_ssh_service(is_termux=True)
        if ssh_info.get("listening"):
            return None

        sshd_bin = shutil.which("sshd")
        if not sshd_bin:
            return {
                "service": "ssh",
                "action": "MANUAL_ACTION_REQUIRED",
                "message": "OpenSSH not installed. Run: pkg install openssh && sshd",
                "success": False
            }

        if dry_run:
            return {
                "service": "ssh",
                "action": "WOULD_START",
                "message": "Would start Termux OpenSSH daemon (sshd on port 8022)",
                "success": True
            }

        subprocess.run(["sshd"], check=False)
        time.sleep(1.0)
        verified = check_tcp_port("127.0.0.1", 8022, timeout=1.5)

        return {
            "service": "ssh",
            "action": "STARTED" if verified else "FAILED",
            "message": "Termux OpenSSH started on port 8022" if verified else "sshd invoked but port 8022 not listening",
            "success": verified
        }

    def repair_termux_wake_lock(self, dry_run: bool = False) -> Optional[Dict[str, Any]]:
        """Idempotently acquires Termux wake-lock."""
        if not self._doc().is_termux_environment():
            return None

        tool = shutil.which("termux-wake-lock")
        if not tool:
            return None

        if dry_run:
            return {
                "service": "termux_wake_lock",
                "action": "WOULD_ACQUIRE",
                "message": "Would acquire termux-wake-lock",
                "success": True
            }

        subprocess.run(["termux-wake-lock"], check=False)
        return {
            "service": "termux_wake_lock",
            "action": "ACQUIRED",
            "message": "Acquired Termux wake-lock to prevent background sleep",
            "success": True
        }

    def repair_controller_and_router(self, dry_run: bool = False) -> Optional[Dict[str, Any]]:
        """Safely recovers Controller and App Router on controller host."""
        if not self.is_controller_host():
            return None

        actions = []
        # 1. Controller (:8000)
        ctrl_listening = check_tcp_port("127.0.0.1", 8000, timeout=1.5)
        if not ctrl_listening:
            ctrl_script = self.base_dir / "controller" / "controller.py"
            if ctrl_script.exists():
                if dry_run:
                    actions.append("Would start Controller on port 8000")
                else:
                    role_flag = []
                    node_conf = self.base_dir / "config" / "node.conf"
                    if node_conf.exists():
                        try:
                            for line in node_conf.read_text(encoding="utf-8").splitlines():
                                if line.strip().startswith("PERSONALSERVER_HA_ROLE="):
                                    r_val = line.split("=", 1)[1].strip().strip('"').strip("'")
                                    if r_val:
                                        role_flag = ["--role", r_val]
                        except Exception:
                            pass
                    cmd = [sys.executable, str(ctrl_script), "start", "--host", "0.0.0.0", "--port", "8000"] + role_flag
                    c_pid = self._doc().spawn_background_process(cmd, CONTROLLER_LOG, self.base_dir)
                    if c_pid:
                        CONTROLLER_PID_FILE.write_text(f"{c_pid}\n", encoding="utf-8")
                        time.sleep(1.5)
                        if check_tcp_port("127.0.0.1", 8000, timeout=2.0):
                            actions.append(f"Controller started (PID {c_pid})")
                        else:
                            actions.append(f"Controller launched (PID {c_pid}) but port 8000 not responding")

        # 2. Router (:8088)
        router_listening = check_tcp_port("127.0.0.1", 8088, timeout=1.5)
        if not router_listening:
            router_script = self.base_dir / "router" / "app_router.py"
            if router_script.exists():
                if dry_run:
                    actions.append("Would start App Router on port 8088")
                else:
                    cmd = [sys.executable, str(router_script)]
                    r_pid = self._doc().spawn_background_process(cmd, ROUTER_LOG, self.base_dir)
                    if r_pid:
                        ROUTER_PID_FILE.write_text(f"{r_pid}\n", encoding="utf-8")
                        time.sleep(1.0)
                        if check_tcp_port("127.0.0.1", 8088, timeout=2.0):
                            actions.append(f"App Router started (PID {r_pid})")
                        else:
                            actions.append(f"App Router launched (PID {r_pid}) but port 8088 not responding")

        if actions:
            return {
                "service": "controller_router",
                "action": "REPAIRED" if not dry_run else "WOULD_REPAIR",
                "message": "; ".join(actions),
                "success": not dry_run
            }
        return None

    def repair_tailscale(self, dry_run: bool = False) -> Dict[str, Any]:
        """Provides non-destructive, guarded Tailscale instructions."""
        if self._doc().is_termux_environment():
            msg = "Tailscale on Android requires OS VPN permission. Open the Tailscale app on your phone and tap Connect."
            return {
                "service": "tailscale",
                "action": "MANUAL_ACTION_REQUIRED",
                "message": msg,
                "success": False
            }

        ts_bin = shutil.which("tailscale")
        if not ts_bin:
            return {
                "service": "tailscale",
                "action": "MANUAL_ACTION_REQUIRED",
                "message": "tailscale CLI not found on PATH. Install Tailscale from https://tailscale.com/download",
                "success": False
            }

        # Check status
        st = self._doc().run_cmd_safe(["tailscale", "status"], timeout=2.5)
        if "Logged out" in st:
            return {
                "service": "tailscale",
                "action": "MANUAL_ACTION_REQUIRED",
                "message": "Tailscale requires authentication. Run: tailscale up",
                "success": False
            }
        elif "Stopped" in st:
            if dry_run:
                return {
                    "service": "tailscale",
                    "action": "WOULD_START",
                    "message": "Would start Tailscale connection (tailscale up)",
                    "success": True
                }
            self._doc().run_cmd_safe(["tailscale", "up"], timeout=5.0)
            time.sleep(1.0)
            re_st = self._doc().run_cmd_safe(["tailscale", "status"], timeout=2.0)
            verified = "Stopped" not in re_st and "Logged out" not in re_st
            return {
                "service": "tailscale",
                "action": "STARTED" if verified else "FAILED",
                "message": "Tailscale started" if verified else "Failed to bring up Tailscale",
                "success": verified
            }

        return {
            "service": "tailscale",
            "action": "INSPECTED",
            "message": "Tailscale is in a non-running state. Check 'tailscale status'.",
            "success": False
        }

    def run_watchdog(self, interval: int = 60, iterations: Optional[int] = None) -> int:
        """
        Runs bounded local monitoring. Periodically verifies health and triggers
        targeted self-healing when services become degraded or failed.
        """
        import signal

        print("=================================================================")
        print(" PersonalServer Self-Healing Watchdog")
        print("=================================================================")
        print(f"Monitoring Interval: {interval}s")
        print(f"Watchdog PID:        {os.getpid()}")
        print(f"PID File:            {WATCHDOG_PID_FILE.relative_to(self.base_dir)}")
        print("Press Ctrl+C to stop watchdog monitoring.")
        print("=================================================================\n")

        WATCHDOG_PID_FILE.parent.mkdir(parents=True, exist_ok=True)
        WATCHDOG_PID_FILE.write_text(f"{os.getpid()}\n", encoding="utf-8")

        running = [True]

        def handle_signal(sig, frame):
            running[0] = False
            print("\n[+] Received termination signal. Stopping watchdog...")

        signal.signal(signal.SIGINT, handle_signal)
        if hasattr(signal, "SIGTERM"):
            signal.signal(signal.SIGTERM, handle_signal)

        cycle = 0
        try:
            while running[0]:
                cycle += 1
                now_str = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
                print(f"[{now_str}] Watchdog Cycle #{cycle} checking...")

                diag = self.run_all()
                st = diag.get("summary", {}).get("status", STATUS_HEALTHY)

                if st == STATUS_HEALTHY:
                    print(f"[{now_str}] Cycle #{cycle}: All services HEALTHY.")
                else:
                    print(f"[{now_str}] Cycle #{cycle}: Status is {st}. Initiating targeted recovery...")
                    rep = self.repair(dry_run=False)
                    final_st = rep.get("final_status", st)
                    print(f"[{now_str}] Cycle #{cycle}: Recovery completed with status {final_st}.")
                    for act in rep.get("actions", []):
                        print(f"  * {act.get('service')}: {act.get('message')}")

                if iterations and cycle >= iterations:
                    print(f"[+] Reached maximum requested cycles ({iterations}). Exiting watchdog.")
                    break

                for _ in range(interval):
                    if not running[0]:
                        break
                    time.sleep(1)
        finally:
            if WATCHDOG_PID_FILE.exists():
                try:
                    WATCHDOG_PID_FILE.unlink(missing_ok=True)
                except Exception:
                    pass

        return 0

    def stop_watchdog(self) -> Tuple[bool, str]:
        """Safely stops any running background watchdog instance."""
        if not WATCHDOG_PID_FILE.exists():
            return False, "No watchdog process currently active (runtime/watchdog.pid missing)"

        try:
            pid = int(WATCHDOG_PID_FILE.read_text(encoding="utf-8").strip())
        except Exception:
            WATCHDOG_PID_FILE.unlink(missing_ok=True)
            return False, "Corrupt watchdog PID file removed."

        if not self._doc().check_process_alive(pid, pattern="doctor.py"):
            WATCHDOG_PID_FILE.unlink(missing_ok=True)
            return True, f"Cleaned up stale watchdog PID file (PID {pid} was not running)."

        stopped = safe_terminate_process(pid, pattern="doctor.py", timeout=5.0)
        WATCHDOG_PID_FILE.unlink(missing_ok=True)
        if stopped:
            return True, f"Watchdog process (PID {pid}) stopped successfully."
        else:
            return False, f"Failed to stop watchdog process (PID {pid})."


# ==============================================================================
# Terminal Presentation & Text Report Formatting
# ==============================================================================

