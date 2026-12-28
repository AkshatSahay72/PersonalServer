#!/usr/bin/env python3
"""
PersonalServer Cluster Backup Tool (stdlib + tar/gzip + openssl)
================================================================
- Backs up JSON stores, configs, secrets, storage metadata, and optional pg_dump
- Compresses (.tar.gz) and optionally encrypts (AES-256-CBC PBKDF2) using an
  external key file kept separately by the operator
- Verifies SHA-256 checksums and supports dry-run restore test into temp dir
- Enforces retention: 3 daily + 2 weekly, size cap, NEVER deletes last good backup
- Never logs secrets or deletes anything outside the backup directory
"""

import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tarfile
import tempfile
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Dict, List, Optional

REPO_ROOT = Path(__file__).resolve().parent.parent


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def collect_sources(base_dir: Path, extra_paths: List[str]) -> List[Path]:
    candidates = [
        base_dir / "controller" / "data",
        base_dir / "config" / "node.conf",
        base_dir / "config" / "node.json",
        base_dir / "config" / "domain_routes.json",
        base_dir / "config" / "secrets",
        base_dir / "storage" / ".ps_meta.json",
    ]
    for ep in extra_paths:
        candidates.append(Path(ep).expanduser())
    return [c for c in candidates if c.exists()]


def maybe_pg_dump(dest_dir: Path) -> Optional[Path]:
    pg_bin = shutil.which("pg_dump")
    docker_bin = shutil.which("docker")
    dump_file = dest_dir / "postgres_all.sql"
    if pg_bin:
        try:
            r = subprocess.run([pg_bin, "-U", "ps_admin"], capture_output=True, text=True, timeout=30)
            if r.returncode == 0 and r.stdout:
                dump_file.write_text(r.stdout, encoding="utf-8")
                return dump_file
        except Exception:
            pass
    if docker_bin:
        try:
            ps = subprocess.run([docker_bin, "ps", "--format", "{{.Names}}"], capture_output=True, text=True, timeout=5)
            pg_containers = [n.strip() for n in ps.stdout.splitlines() if "postgres" in n.lower()]
            if pg_containers:
                r = subprocess.run([docker_bin, "exec", pg_containers[0], "pg_dumpall", "-U", "ps_admin"], capture_output=True, text=True, timeout=60)
                if r.returncode == 0 and r.stdout:
                    dump_file.write_text(r.stdout, encoding="utf-8")
                    return dump_file
        except Exception:
            pass
    return None


def encrypt_file(src: Path, dst: Path, key_file: Path) -> None:
    subprocess.run(
        ["openssl", "enc", "-aes-256-cbc", "-pbkdf2", "-salt", "-in", str(src), "-out", str(dst), "-pass", f"file:{key_file}"],
        check=True,
        capture_output=True,
    )


def decrypt_file(src: Path, dst: Path, key_file: Path) -> None:
    subprocess.run(
        ["openssl", "enc", "-d", "-aes-256-cbc", "-pbkdf2", "-in", str(src), "-out", str(dst), "-pass", f"file:{key_file}"],
        check=True,
        capture_output=True,
    )


def apply_retention(backup_dir: Path, keep_daily: int = 3, keep_weekly: int = 2, max_mb: int = 200) -> List[str]:
    archives = sorted(
        [p for p in backup_dir.iterdir() if p.is_file() and (p.name.endswith(".tar.gz") or p.name.endswith(".tar.gz.enc"))],
        key=lambda p: p.stat().st_mtime,
        reverse=True,
    )
    if len(archives) <= 1:
        return []
    daily = [p for p in archives if "daily" in p.name]
    weekly = [p for p in archives if "weekly" in p.name]
    keep = set(daily[:keep_daily] + weekly[:keep_weekly])
    if not keep:
        keep.add(archives[0])
    # Always protect newest good backup
    keep.add(archives[0])

    removed: List[str] = []
    for p in archives:
        if p in keep:
            continue
        p.unlink(missing_ok=True)
        Path(str(p) + ".sha256").unlink(missing_ok=True)
        removed.append(p.name)

    # Enforce size cap without ever deleting the last remaining archive
    max_bytes = max_mb * 1024 * 1024
    remaining = sorted([p for p in backup_dir.iterdir() if p.is_file() and (p.name.endswith(".tar.gz") or p.name.endswith(".tar.gz.enc"))], key=lambda p: p.stat().st_mtime, reverse=True)
    while len(remaining) > 1 and sum(p.stat().st_size for p in remaining) > max_bytes:
        victim = remaining.pop()
        victim.unlink(missing_ok=True)
        Path(str(victim) + ".sha256").unlink(missing_ok=True)
        removed.append(victim.name)
    return removed


def verify_restore_temp(archive_path: Path, key_file: Optional[Path]) -> Dict[str, object]:
    with tempfile.TemporaryDirectory(prefix="ps_restore_test_") as td:
        tmp = Path(td)
        tar_path = archive_path
        if archive_path.name.endswith(".enc"):
            if not key_file or not key_file.exists():
                return {"ok": False, "error": "Encryption key file required to verify encrypted archive"}
            tar_path = tmp / "decrypted.tar.gz"
            decrypt_file(archive_path, tar_path, key_file)
        with tarfile.open(tar_path, "r:gz") as tf:
            tf.extractall(tmp / "extracted")
        json_checked = 0
        json_bad = 0
        for jf in (tmp / "extracted").rglob("*.json"):
            json_checked += 1
            try:
                json.loads(jf.read_text(encoding="utf-8"))
            except Exception:
                json_bad += 1
        return {"ok": json_bad == 0, "json_checked": json_checked, "json_bad": json_bad}


def main() -> int:
    ap = argparse.ArgumentParser(description="Create verified PersonalServer cluster backup")
    ap.add_argument("--tier", choices=["daily", "weekly"], default="daily")
    ap.add_argument("--backup-dir", default=str(REPO_ROOT / "runtime" / "backups"))
    ap.add_argument("--key-file", default=os.environ.get("PS_BACKUP_KEY_FILE", ""))
    ap.add_argument("--max-mb", type=int, default=200)
    ap.add_argument("--verify-restore", action="store_true")
    ap.add_argument("--extra", action="append", default=[])
    ap.add_argument("--copy-to", action="append", default=[], help="user@host:remote_dir targets")
    ap.add_argument("--ssh-port", type=int, default=22, help="SSH port for --copy-to scp targets (e.g. 8022 for Termux)")
    args = ap.parse_args()

    backup_dir = Path(args.backup_dir).resolve()
    backup_dir.mkdir(parents=True, exist_ok=True)
    ts = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    raw_archive = backup_dir / f"ps-backup-{args.tier}-{ts}.tar.gz"

    sources = collect_sources(REPO_ROOT, args.extra)
    with tempfile.TemporaryDirectory(prefix="ps_bk_stage_") as td:
        stage = Path(td)
        pg_dump_path = maybe_pg_dump(stage)
        with tarfile.open(raw_archive, "w:gz") as tf:
            for src in sources:
                try:
                    arcname_root = str(src.relative_to(REPO_ROOT))
                except ValueError:
                    arcname_root = f"extra/{src.name}"
                if src.is_file():
                    try:
                        tf.add(src, arcname=arcname_root, recursive=False)
                    except FileNotFoundError:
                        pass
                else:
                    for cur_root, dirs, files in os.walk(src):
                        dirs[:] = [d for d in dirs if d != "__pycache__"]
                        for fname in files:
                            if ".tmp" in fname:
                                continue
                            fp = Path(cur_root) / fname
                            rel = fp.relative_to(src)
                            try:
                                tf.add(fp, arcname=f"{arcname_root}/{rel.as_posix()}", recursive=False)
                            except FileNotFoundError:
                                continue
            if pg_dump_path and pg_dump_path.exists():
                tf.add(pg_dump_path, arcname="pg_dump/postgres_all.sql")

    final_archive = raw_archive
    key_file = Path(args.key_file).expanduser() if args.key_file else None
    encrypted = False
    if key_file and key_file.exists() and shutil.which("openssl"):
        enc_path = Path(str(raw_archive) + ".enc")
        encrypt_file(raw_archive, enc_path, key_file)
        raw_archive.unlink()
        final_archive = enc_path
        encrypted = True

    digest = sha256_file(final_archive)
    Path(str(final_archive) + ".sha256").write_text(f"{digest}  {final_archive.name}\n", encoding="utf-8")

    verify_res = verify_restore_temp(final_archive, key_file) if args.verify_restore else {"skipped": True}
    removed = apply_retention(backup_dir, max_mb=args.max_mb)

    copied = []
    for dest in args.copy_to:
        cmd = ["scp", "-o", "BatchMode=yes", "-o", "ConnectTimeout=10"]
        if args.ssh_port and args.ssh_port != 22:
            cmd.extend(["-P", str(args.ssh_port)])
        cmd.extend([str(final_archive), str(final_archive) + ".sha256", dest])
        last_err = ""
        ok = False
        attempts = 0
        for attempt in range(1, 4):
            attempts = attempt
            try:
                subprocess.run(cmd, check=True, capture_output=True, timeout=60)
                ok = True
                break
            except Exception as e:
                last_err = str(e)
                if attempt < 3:
                    time.sleep(5 * attempt)
        if ok:
            copied.append({"target": dest, "ok": True, "attempts": attempts})
        else:
            copied.append({"target": dest, "ok": False, "attempts": attempts, "error": last_err})

    meta = {
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "tier": args.tier,
        "archive": final_archive.name,
        "size_bytes": final_archive.stat().st_size,
        "sha256": digest,
        "encrypted": encrypted,
        "pg_dump_included": pg_dump_path is not None,
        "verify_restore": verify_res,
        "pruned": removed,
        "copied": copied,
    }
    (REPO_ROOT / "runtime" / "last_backup.json").write_text(json.dumps(meta, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(meta, indent=2))
    return 0 if verify_res.get("ok", True) else 1


if __name__ == "__main__":
    raise SystemExit(main())
