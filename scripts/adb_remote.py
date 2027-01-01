#!/usr/bin/env python3
"""Remote Tailscale ADB helper for PersonalServer Android nodes.

Works on Windows, Linux, and Termux with Python 3.9+ stdlib only.
Helps pair, pin TCP port 5555, reconnect, check status, and apply
background-stability exemptions over Tailscale.
"""

import argparse
import json
import os
import shutil
import socket
import subprocess
import sys
import time
from pathlib import Path
from typing import Dict, List, Optional, Tuple

REPO_ROOT = Path(__file__).resolve().parent.parent
CONFIG_PATH = REPO_ROOT / "config" / "adb_nodes.json"
DEFAULT_ADB_PORT = 5555


def find_adb() -> str:
    """Locate adb executable on PATH or standard Android SDK location."""
    adb = shutil.which("adb")
    if adb:
        return adb
    local_app_data = os.environ.get("LOCALAPPDATA", "")
    if local_app_data:
        candidate = Path(local_app_data) / "Android" / "Sdk" / "platform-tools" / "adb.exe"
        if candidate.is_file():
            return str(candidate)
    raise FileNotFoundError(
        "adb not found. Install android-tools (Termux/Linux) or Android SDK platform-tools (Windows)."
    )


def load_nodes() -> Dict[str, dict]:
    if not CONFIG_PATH.is_file():
        return {}
    try:
        data = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
        return data.get("nodes", {}) if isinstance(data, dict) else {}
    except Exception:
        return {}


def save_nodes(nodes: Dict[str, dict]) -> None:
    CONFIG_PATH.parent.mkdir(parents=True, exist_ok=True)
    payload = {"version": 1, "nodes": nodes}
    CONFIG_PATH.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")


def tcp_open(host: str, port: int, timeout: float = 2.0) -> bool:
    try:
        with socket.create_connection((host, port), timeout=timeout):
            return True
    except OSError:
        return False


def run_adb(adb: str, args: List[str], timeout: int = 20) -> Tuple[int, str, str]:
    proc = subprocess.run(
        [adb] + args,
        capture_output=True,
        text=True,
        timeout=timeout,
    )
    return proc.returncode, proc.stdout.strip(), proc.stderr.strip()


def resolve_target(target: str, nodes: Dict[str, dict], default_port: int) -> Tuple[str, int]:
    """Resolve alias, ip, or ip:port into (ip, port)."""
    if ":" in target:
        host, port_str = target.rsplit(":", 1)
        return host.strip(), int(port_str.strip())
    for key, info in nodes.items():
        if key == target or info.get("name", "").lower() == target.lower() or info.get("ip") == target:
            return info["ip"], int(info.get("port", default_port))
    return target.strip(), default_port


def cmd_status(adb: str, _args: argparse.Namespace) -> int:
    nodes = load_nodes()
    if nodes:
        print("Configured Android ADB nodes:")
        for key, info in nodes.items():
            ip = info.get("ip", "")
            port = int(info.get("port", DEFAULT_ADB_PORT))
            reachable = tcp_open(ip, port)
            state = "OPEN" if reachable else "CLOSED"
            print(f"  - {info.get('name', key):16s} {ip}:{port}  [{state}]")
    else:
        print(f"No nodes configured in {CONFIG_PATH}. Run 'add' or 'connect <ip>'.")

    rc, out, err = run_adb(adb, ["devices", "-l"])
    print("\nActive adb devices:")
    print(out or err or "(none)")
    return rc


def cmd_add(args: argparse.Namespace) -> int:
    nodes = load_nodes()
    nodes[args.alias] = {
        "name": args.name or args.alias,
        "ip": args.ip,
        "port": args.port,
    }
    save_nodes(nodes)
    print(f"Saved {args.alias} -> {args.ip}:{args.port} in {CONFIG_PATH}")
    return 0


def cmd_connect(adb: str, args: argparse.Namespace) -> int:
    nodes = load_nodes()
    targets = [args.target] if args.target else list(nodes.keys())
    if not targets:
        print("No target specified and no nodes configured.", file=sys.stderr)
        return 1

    overall = 0
    for target in targets:
        ip, port = resolve_target(target, nodes, args.port)
        endpoint = f"{ip}:{port}"
        rc, out, err = run_adb(adb, ["connect", endpoint])
        msg = out or err
        print(f"[{endpoint}] {msg}")
        if rc != 0 or "failed" in msg.lower() or "cannot" in msg.lower():
            overall = 1
    return overall


def _resolve_pair_ip(target: str, nodes: Dict[str, dict]) -> Tuple[str, str]:
    """Resolve an alias (exact or substring like 'realme'/'vivo') or raw IP for pairing."""
    if target in nodes:
        return target, str(nodes[target]["ip"])
    low = target.lower()
    for alias, entry in nodes.items():
        if low in alias.lower() or low in str(entry.get("name", "")).lower():
            return alias, str(entry["ip"])
    return target, target


def cmd_pair(adb: str, args: argparse.Namespace) -> int:
    nodes = load_nodes()
    label, ip = _resolve_pair_ip(args.target, nodes)
    print(f"Pairing target: {label} ({ip})")

    pair_port = args.pair_port
    if not pair_port:
        raw_port = input("Pairing port: ").strip()
        if not raw_port.isdigit():
            print("Invalid pairing port.", file=sys.stderr)
            return 2
        pair_port = int(raw_port)

    code = (args.code or "").strip()
    if not code:
        code = input("6-digit pairing code: ").strip()
    if not code:
        print("Pairing code is required.", file=sys.stderr)
        return 2

    pair_endpoint = f"{ip}:{pair_port}"
    rc, out, err = run_adb(adb, ["pair", pair_endpoint, code])
    print(f"pair {pair_endpoint}: {out or err}")
    if rc != 0:
        return rc

    connect_port = args.connect_port
    if not connect_port and sys.stdin.isatty() and not args.pair_port:
        raw_conn = input(f"Connect port from Wireless Debugging screen (Enter for {DEFAULT_ADB_PORT}): ").strip()
        if raw_conn.isdigit():
            connect_port = int(raw_conn)

    target_conn_port = connect_port or DEFAULT_ADB_PORT
    connect_ep = f"{ip}:{target_conn_port}"
    rc, out, err = run_adb(adb, ["connect", connect_ep])
    print(f"connect {connect_ep}: {out or err}")
    if rc == 0 and not args.no_pin and target_conn_port != DEFAULT_ADB_PORT:
        return pin_endpoint(adb, connect_ep, DEFAULT_ADB_PORT)
    return 0


def pin_endpoint(adb: str, endpoint: str, target_port: int) -> int:
    run_adb(adb, ["connect", endpoint])
    rc, out, err = run_adb(adb, ["-s", endpoint, "tcpip", str(target_port)])
    print(f"tcpip {target_port}: {out or err}")
    if rc != 0:
        return rc
    time.sleep(2)
    ip = endpoint.rsplit(":", 1)[0]
    new_ep = f"{ip}:{target_port}"
    rc, out, err = run_adb(adb, ["connect", new_ep])
    print(f"connect {new_ep}: {out or err}")
    return rc


def cmd_pin(adb: str, args: argparse.Namespace) -> int:
    nodes = load_nodes()
    ip, port = resolve_target(args.target, nodes, args.port)
    return pin_endpoint(adb, f"{ip}:{port}", args.port)


ACC_CANONICAL = "com.personalserver.bridge/com.personalserver.bridge.TailscaleAccessibilityService"
ACC_SHORT = "com.personalserver.bridge/.TailscaleAccessibilityService"


def _merge_accessibility_services(cur_acc: str) -> tuple:
    """Append TailscaleAccessibilityService cleanly without duplicating or dropping other apps."""
    raw_items = [s.strip() for s in (cur_acc or "").split(":") if s.strip() and s.strip().lower() != "null"]
    dedup = []
    has_ours = False
    for s in raw_items:
        if s in (ACC_CANONICAL, ACC_SHORT):
            if not has_ours:
                dedup.append(ACC_CANONICAL)
                has_ours = True
            continue
        if s not in dedup:
            dedup.append(s)
    changed = (not has_ours) or (dedup != raw_items)
    if not has_ours:
        dedup.append(ACC_CANONICAL)
    return ":".join(dedup), changed


def cmd_harden(adb: str, args: argparse.Namespace) -> int:
    nodes = load_nodes()
    ip, port = resolve_target(args.target, nodes, DEFAULT_ADB_PORT)
    ep = f"{ip}:{port}"
    run_adb(adb, ["connect", ep])

    # Append TailscaleAccessibilityService WITHOUT overwriting other enabled accessibility services
    _rc, cur_acc, _err = run_adb(adb, ["-s", ep, "shell", "settings get secure enabled_accessibility_services"])
    merged_acc, _ = _merge_accessibility_services(cur_acc)

    commands = [
        "dumpsys deviceidle whitelist +com.personalserver.bridge",
        "dumpsys deviceidle whitelist +com.termux",
        "dumpsys deviceidle whitelist +com.termux.boot",
        "dumpsys deviceidle whitelist +com.tailscale.ipn",
        "appops set com.personalserver.bridge RUN_IN_BACKGROUND allow",
        "appops set com.personalserver.bridge RUN_ANY_IN_BACKGROUND allow",
        "appops set com.personalserver.bridge SYSTEM_ALERT_WINDOW allow",
        "appops set com.termux RUN_IN_BACKGROUND allow",
        "appops set com.termux RUN_ANY_IN_BACKGROUND allow",
        "appops set com.termux WAKE_LOCK allow",
        "appops set com.tailscale.ipn RUN_IN_BACKGROUND allow",
        "appops set com.tailscale.ipn RUN_ANY_IN_BACKGROUND allow",
        "appops set com.tailscale.ipn WAKE_LOCK allow",
        "settings put global adaptive_battery_management_enabled 0",
        "settings put global app_standby_enabled 0",
        "settings put global wifi_sleep_policy 2",
        "settings put secure always_on_vpn_app com.tailscale.ipn",
        "settings put secure always_on_vpn_lockdown 0",
        "device_config set_sync_disabled_for_tests persistent",
        "device_config put activity_manager max_phantom_processes 2147483647",
        "settings put global settings_enable_monitor_phantom_procs false",
        f"settings put secure enabled_accessibility_services {merged_acc}",
        "settings put secure accessibility_enabled 1",
    ]
    overall = 0
    for shell_cmd in commands:
        rc, out, err = run_adb(adb, ["-s", ep, "shell", shell_cmd])
        status = "OK" if rc == 0 else f"WARN({rc}): {err or out}"
        print(f"  {status}  <- {shell_cmd}")
        if rc != 0 and "com.termux.boot" not in shell_cmd:
            overall = 1
    return overall


def _parse_battery(raw: str) -> Dict[str, object]:
    info: Dict[str, object] = {"level": None, "temp_c": None, "charging": False, "hot": False}
    for line in (raw or "").splitlines():
        line = line.strip()
        if line.startswith("level:"):
            try:
                info["level"] = int(line.split(":", 1)[1].strip())
            except ValueError:
                pass
        elif line.startswith("temperature:"):
            try:
                info["temp_c"] = round(int(line.split(":", 1)[1].strip()) / 10.0, 1)
            except ValueError:
                pass
        elif line.startswith(("AC powered:", "USB powered:", "Wireless powered:")):
            if line.split(":", 1)[1].strip().lower() == "true":
                info["charging"] = True
    if info["temp_c"] is not None and float(info["temp_c"]) >= 42.0:
        info["hot"] = True
    return info


DEFAULT_SSH_USERS: Dict[str, str] = {
    "vivo-y31": "u0_a244",
    "realme-5-pro": "u0_a266",
}


def _try_ssh_fallback_repair(key: str, ip: str, node_cfg: Dict[str, object]) -> Dict[str, object]:
    """Fallback over Termux sshd (port 8022) when wireless ADB is offline."""
    ssh_cfg = node_cfg.get("ssh") if isinstance(node_cfg.get("ssh"), dict) else {}
    ssh_user = str(ssh_cfg.get("user") or DEFAULT_SSH_USERS.get(key) or "").strip()
    ssh_port = int(ssh_cfg.get("port") or 8022)
    if not ssh_user:
        return {"attempted": False, "ok": False, "error": "no ssh user configured"}

    remote_cmd = (
        "set -e; "
        "cd \"$HOME/PersonalServer\"; "
        "git fetch origin main >/dev/null 2>&1 && git reset --hard origin/main >/dev/null 2>&1; "
        "COMMIT=$(git rev-parse --short HEAD); "
        "chmod +x scripts/doctor.sh; "
        "bash scripts/doctor.sh --repair --no-adb-fix >/dev/null 2>&1 || true; "
        "API_CODE=$(curl -sS --max-time 3 -o /dev/null -w '%{http_code}' http://127.0.0.1:8080/health || echo 000); "
        "echo \"COMMIT=$COMMIT API=$API_CODE\""
    )
    cmd = [
        "ssh", "-n",
        "-o", "BatchMode=yes",
        "-o", "ConnectTimeout=10",
        "-o", "StrictHostKeyChecking=accept-new",
        "-p", str(ssh_port),
        f"{ssh_user}@{ip}",
        remote_cmd,
    ]
    try:
        res = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, timeout=60)
        out = (res.stdout or "").strip()
        err = (res.stderr or "").strip()
        ok = (res.returncode == 0) and ("API=200" in out)
        return {
            "attempted": True,
            "ok": ok,
            "endpoint": f"{ssh_user}@{ip}:{ssh_port}",
            "output": out or err,
        }
    except Exception as exc:
        return {
            "attempted": True,
            "ok": False,
            "endpoint": f"{ssh_user}@{ip}:{ssh_port}",
            "error": str(exc),
        }


def cmd_repair(adb: str, args: argparse.Namespace) -> int:
    """Second-layer wireless Tailscale ADB health check and safe non-destructive repair."""
    nodes = load_nodes()
    targets = [args.target] if args.target else list(nodes.keys())
    if not targets:
        print("No ADB nodes configured.", file=sys.stderr)
        return 1

    acc_target = "com.personalserver.bridge/.TailscaleAccessibilityService"
    report: Dict[str, object] = {"timestamp": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "nodes": {}}
    overall = 0

    for key in targets:
        ip, port = resolve_target(key, nodes, DEFAULT_ADB_PORT)
        ep = f"{ip}:{port}"
        entry: Dict[str, object] = {"endpoint": ep, "connected": False, "actions": [], "warnings": []}

        # Security check: warn if target IP is not Tailscale CGNAT (100.64.0.0/10)
        if not ip.startswith("100."):
            entry["warnings"].append(f"ADB endpoint {ep} is not a Tailscale 100.x.y.z address")

        connected = False
        for attempt in range(3):
            rc, out, err = run_adb(adb, ["connect", ep])
            msg = (out or err).lower()
            if "connected" in msg and "failed" not in msg and "cannot" not in msg:
                connected = True
                break
            time.sleep(1.5 * (2 ** attempt))

        _, devs_out, _ = run_adb(adb, ["devices"])
        dev_state = "offline"
        for ln in devs_out.splitlines():
            if ln.startswith(ep + "\t"):
                dev_state = ln.split("\t", 1)[1].strip()
                break

        if dev_state == "unauthorized":
            entry["state"] = "unauthorized"
            entry["manual_step"] = f"Accept Wireless Debugging prompt on phone or run: scripts/doctor.sh pair {key}"
            ssh_res = _try_ssh_fallback_repair(key, ip, nodes.get(key, {}))
            entry["ssh_fallback"] = ssh_res
            if ssh_res.get("ok"):
                entry["actions"].append(f"ssh fallback repaired node ({ssh_res.get('output')})")
            else:
                overall = 1
            report["nodes"][key] = entry
            continue
        if not connected or dev_state != "device":
            entry["state"] = dev_state
            entry["manual_step"] = f"Enable Wireless Debugging on phone and run: scripts/doctor.sh pair {key}"
            ssh_res = _try_ssh_fallback_repair(key, ip, nodes.get(key, {}))
            entry["ssh_fallback"] = ssh_res
            if ssh_res.get("ok"):
                entry["actions"].append(f"ssh fallback repaired node ({ssh_res.get('output')})")
            else:
                overall = 1
            report["nodes"][key] = entry
            continue

        entry["connected"] = True
        entry["state"] = "device"

        # Battery / thermal telemetry
        _, bat_out, _ = run_adb(adb, ["-s", ep, "shell", "dumpsys battery"])
        bat = _parse_battery(bat_out)
        entry["battery"] = bat
        if bat.get("hot"):
            entry["warnings"].append(f"Phone temperature high ({bat['temp_c']}C) - throttle heavy jobs")

        # Accessibility check (append-only, deduplicated, never overwrite other services)
        _, cur_acc, _ = run_adb(adb, ["-s", ep, "shell", "settings get secure enabled_accessibility_services"])
        merged_acc, acc_changed = _merge_accessibility_services(cur_acc)
        if acc_changed:
            run_adb(adb, ["-s", ep, "shell", f"settings put secure enabled_accessibility_services {merged_acc}"])
            run_adb(adb, ["-s", ep, "shell", "settings put secure accessibility_enabled 1"])
            entry["actions"].append("re-enabled/deduped TailscaleAccessibilityService (preserved existing services)")

        # Verify battery exemptions (including Tailscale) + Always-on VPN + Wi-Fi sleep + phantom killer
        _, wl_out, _ = run_adb(adb, ["-s", ep, "shell", "dumpsys deviceidle whitelist"])
        for pkg in ("com.personalserver.bridge", "com.termux", "com.tailscale.ipn"):
            if pkg not in (wl_out or ""):
                run_adb(adb, ["-s", ep, "shell", f"dumpsys deviceidle whitelist +{pkg}"])
                run_adb(adb, ["-s", ep, "shell", f"appops set {pkg} RUN_IN_BACKGROUND allow"])
                run_adb(adb, ["-s", ep, "shell", f"appops set {pkg} RUN_ANY_IN_BACKGROUND allow"])
                run_adb(adb, ["-s", ep, "shell", f"appops set {pkg} WAKE_LOCK allow"])
                entry["actions"].append(f"restored battery exemption for {pkg}")

        _, vpn_out, _ = run_adb(adb, ["-s", ep, "shell", "settings get secure always_on_vpn_app"])
        if (vpn_out or "").strip() != "com.tailscale.ipn":
            run_adb(adb, ["-s", ep, "shell", "settings put secure always_on_vpn_app com.tailscale.ipn"])
            run_adb(adb, ["-s", ep, "shell", "settings put secure always_on_vpn_lockdown 0"])
            entry["actions"].append("enabled always_on_vpn_app=com.tailscale.ipn (lockdown=0)")

        _, ws_out, _ = run_adb(adb, ["-s", ep, "shell", "settings get global wifi_sleep_policy"])
        if (ws_out or "").strip() != "2":
            run_adb(adb, ["-s", ep, "shell", "settings put global wifi_sleep_policy 2"])
            entry["actions"].append("set wifi_sleep_policy=2")

        # Verify & auto-recover Bridge and Termux processes (e.g. after com.vivo.abe force-stop)
        _, bridge_pid, _ = run_adb(adb, ["-s", ep, "shell", "pidof com.personalserver.bridge || true"])
        if not (bridge_pid or "").strip():
            run_adb(adb, ["-s", ep, "shell", "monkey -p com.personalserver.bridge -c android.intent.category.LAUNCHER 1"])
            entry["actions"].append("restarted com.personalserver.bridge")
            # Re-ensure accessibility right after restarting Bridge
            run_adb(adb, ["-s", ep, "shell", f"settings put secure enabled_accessibility_services {merged_acc}"])
            run_adb(adb, ["-s", ep, "shell", "settings put secure accessibility_enabled 1"])

        _, termux_pid, _ = run_adb(adb, ["-s", ep, "shell", "pidof com.termux || true"])
        if not (termux_pid or "").strip():
            run_adb(adb, ["-s", ep, "shell", "input keyevent 224"])
            run_adb(adb, ["-s", ep, "shell", "monkey -p com.termux -c android.intent.category.LAUNCHER 1"])
            run_adb(
                adb,
                [
                    "-s",
                    ep,
                    "shell",
                    "am startservice -n com.termux/.app.RunCommandService -a com.termux.RUN_COMMAND "
                    "--es com.termux.RUN_COMMAND_PATH /data/data/com.termux/files/home/.termux/boot/start-personalserver.sh "
                    "--ez com.termux.RUN_COMMAND_BACKGROUND true",
                ],
            )
            entry["actions"].append("restarted com.termux and triggered start-personalserver.sh")

        _, ps_out, _ = run_adb(adb, ["-s", ep, "shell", "pidof com.personalserver.bridge com.termux || true"])
        entry["processes_alive"] = bool((ps_out or "").strip())

        report["nodes"][key] = entry

    rep_file = REPO_ROOT / "runtime" / "adb_repair.json"
    rep_file.parent.mkdir(parents=True, exist_ok=True)
    rep_file.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(report, indent=2))
    return overall


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(description="Remote Tailscale ADB helper for PersonalServer")
    sub = p.add_subparsers(dest="command", required=True)

    sub.add_parser("status", help="Show configured nodes and active adb devices")

    p_add = sub.add_parser("add", help="Save an Android node alias to config/adb_nodes.json")
    p_add.add_argument("alias")
    p_add.add_argument("ip")
    p_add.add_argument("--port", type=int, default=DEFAULT_ADB_PORT)
    p_add.add_argument("--name", default="")

    p_conn = sub.add_parser("connect", help="Connect to one or all configured Android nodes")
    p_conn.add_argument("target", nargs="?", default="")
    p_conn.add_argument("--port", type=int, default=DEFAULT_ADB_PORT)

    p_pair = sub.add_parser("pair", help="Pair over Tailscale Wireless Debugging (alias or IP; prompts if args omitted)")
    p_pair.add_argument("target", help="Node alias (e.g. realme-5-pro, vivo-y31, realme, vivo) or Tailscale IP")
    p_pair.add_argument("pair_port", nargs="?", type=int, default=0)
    p_pair.add_argument("code", nargs="?", default="")
    p_pair.add_argument("--connect-port", type=int, default=0)
    p_pair.add_argument("--pin", action="store_true", help="Kept for compatibility; pinning to :5555 is now the default")
    p_pair.add_argument("--no-pin", action="store_true", help="Do not pin adbd to TCP port 5555 after connecting")

    p_pin = sub.add_parser("pin", help="Pin adbd on a connected node to TCP port 5555")
    p_pin.add_argument("target")
    p_pin.add_argument("--port", type=int, default=DEFAULT_ADB_PORT)

    p_hard = sub.add_parser("harden", help="Apply background/Doze/phantom-process/accessibility exemptions")
    p_hard.add_argument("target")

    p_rep = sub.add_parser("repair", help="Check and safely repair wireless ADB Android nodes")
    p_rep.add_argument("target", nargs="?", default="")

    return p


def main() -> int:
    args = build_parser().parse_args()
    if args.command == "add":
        return cmd_add(args)

    adb = find_adb()
    if args.command == "status":
        return cmd_status(adb, args)
    if args.command == "connect":
        return cmd_connect(adb, args)
    if args.command == "pair":
        return cmd_pair(adb, args)
    if args.command == "pin":
        return cmd_pin(adb, args)
    if args.command == "harden":
        return cmd_harden(adb, args)
    if args.command == "repair":
        return cmd_repair(adb, args)
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
