#!/usr/bin/env python3
"""
Standby-first rolling updater with automatic rollback on health-check failure.
Usage: python3 scripts/rolling_update.py --dry-run
"""

import argparse
import json
import subprocess
import sys
from pathlib import Path
from typing import List

REPO_ROOT = Path(__file__).resolve().parent.parent


def ssh_run(target: str, port: int, cmd: str, timeout: int = 30) -> tuple:
    p = subprocess.run(
        ["ssh", "-o", "ConnectTimeout=8", "-p", str(port), target, cmd],
        capture_output=True,
        text=True,
        timeout=timeout,
    )
    return p.returncode, (p.stdout or "").strip(), (p.stderr or "").strip()


def update_one(name: str, target: str, port: int, repo_path: str, dry_run: bool) -> dict:
    if dry_run:
        return {"node": name, "target": target, "action": "dry-run"}
    rc, prev_sha, err = ssh_run(target, port, f"cd {repo_path} && git rev-parse HEAD")
    if rc != 0:
        return {"node": name, "ok": False, "error": err or "cannot read HEAD"}
    rc, out, err = ssh_run(
        target,
        port,
        f"cd {repo_path} && git fetch origin main && git pull --ff-only origin main && bash scripts/failsafe_watchdog.sh",
        timeout=60,
    )
    if rc != 0:
        ssh_run(target, port, f"cd {repo_path} && git reset --hard {prev_sha}")
        return {"node": name, "ok": False, "rolled_back_to": prev_sha[:7], "error": err or out}
    rc, h_out, _ = ssh_run(target, port, "curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:8080/health")
    if rc != 0 or h_out not in ("200", "204"):
        ssh_run(target, port, f"cd {repo_path} && git reset --hard {prev_sha} && bash scripts/failsafe_watchdog.sh")
        return {"node": name, "ok": False, "rolled_back_to": prev_sha[:7], "error": f"health={h_out}"}
    return {"node": name, "ok": True, "prev_sha": prev_sha[:7], "health": h_out}


def main() -> int:
    ap = argparse.ArgumentParser(description="Standby-first rolling updater")
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()

    # Default order: standbys first, leader last
    nodes: List[tuple] = [
        ("vivo-y31", "u0_a244@100.85.108.5", 8022, "~/PersonalServer"),
        ("realme-5-pro", "100.73.52.72", 8022, "~/PersonalServer"),
        ("mint-hp14s", "arnav@100.115.49.74", 22, "/mnt/DATA/PersonalServer"),
    ]
    results = []
    for name, target, port, repo_path in nodes:
        r = update_one(name, target, port, repo_path, args.dry_run)
        results.append(r)
        if not args.dry_run and not r.get("ok"):
            print(json.dumps({"aborted_at": name, "results": results}, indent=2))
            return 1
    print(json.dumps({"ok": True, "results": results}, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
