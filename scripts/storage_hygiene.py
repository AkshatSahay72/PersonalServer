#!/usr/bin/env python3
"""
PersonalServer Project-Scoped Storage Hygiene & Disk Guard
==========================================================
STRICT SAFETY:
- NEVER deletes anything outside the PersonalServer repository directory.
- NEVER deletes user files, Docker volumes, databases, or failed app data.
- Only rotates logs (5 MB x 3) and removes stale temp/partial upload files
  older than 24h inside logs/, runtime/, and storage/.ps_tmp_*.
- Provides check_disk_usage_guard(): warn at 80%, block uploads/deploys at 90%.
"""

import argparse
import json
import os
import shutil
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Dict, List

REPO_ROOT = Path(__file__).resolve().parent.parent
MAX_LOG_BYTES = 5 * 1024 * 1024
STALE_AGE_SEC = 24 * 3600


def _ensure_inside_repo(path: Path, repo_root: Path) -> bool:
    try:
        path.resolve().relative_to(repo_root.resolve())
        return True
    except ValueError:
        return False


def rotate_logs(logs_dir: Path, repo_root: Path) -> List[str]:
    rotated: List[str] = []
    if not logs_dir.exists() or not _ensure_inside_repo(logs_dir, repo_root):
        return rotated
    for f in logs_dir.glob("*.log"):
        try:
            if f.stat().st_size >= MAX_LOG_BYTES:
                for i in (2, 1):
                    src = f.with_name(f"{f.name}.{i}")
                    dst = f.with_name(f"{f.name}.{i+1}")
                    if src.exists():
                        os.replace(src, dst)
                os.replace(f, f.with_name(f"{f.name}.1"))
                f.write_text("", encoding="utf-8")
                rotated.append(f.name)
        except OSError:
            continue
    return rotated


def clean_stale_project_temps(repo_root: Path) -> List[str]:
    """Removes only stale .ps_tmp_* / *.part files >24h old strictly inside repo."""
    removed: List[str] = []
    now = time.time()
    for sub in ("runtime", "storage"):
        base = repo_root / sub
        if not base.exists() or not _ensure_inside_repo(base, repo_root):
            continue
        for root, dirs, files in os.walk(base):
            # Never recurse into Trash or user/app folders for temp cleanup
            dirs[:] = [d for d in dirs if d != ".ps_trash"]
            for fname in files:
                if not (fname.startswith(".ps_tmp_") or fname.endswith(".ps_chunk_tmp")):
                    continue
                fp = Path(root) / fname
                if not _ensure_inside_repo(fp, repo_root):
                    continue
                try:
                    if (now - fp.stat().st_mtime) > STALE_AGE_SEC:
                        fp.unlink()
                        removed.append(str(fp.relative_to(repo_root)))
                except OSError:
                    continue
    return removed


def check_disk_usage_guard(target_path: Path, warn_pct: float = 80.0, block_pct: float = 90.0) -> Dict[str, object]:
    usage = shutil.disk_usage(str(target_path if target_path.exists() else REPO_ROOT))
    used_pct = round((usage.used / usage.total) * 100.0, 1) if usage.total > 0 else 0.0
    return {
        "path": str(target_path),
        "used_percent": used_pct,
        "free_bytes": usage.free,
        "total_bytes": usage.total,
        "warning": used_pct >= warn_pct,
        "blocked": used_pct >= block_pct,
    }


def main() -> int:
    ap = argparse.ArgumentParser(description="Project-scoped PersonalServer storage hygiene")
    ap.add_argument("--repo-root", default=str(REPO_ROOT))
    args = ap.parse_args()

    repo = Path(args.repo_root).resolve()
    rotated = rotate_logs(repo / "logs", repo)
    cleaned = clean_stale_project_temps(repo)
    disk = check_disk_usage_guard(repo / "storage")

    report = {
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "rotated_logs": rotated,
        "cleaned_temps": cleaned,
        "disk": disk,
    }
    print(json.dumps(report, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
