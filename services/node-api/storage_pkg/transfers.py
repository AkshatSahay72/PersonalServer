"""Verified copy, move, and cross-node relocation service."""

import os
import shutil
from pathlib import Path
from typing import Dict, Tuple


RESERVED_STORAGE_NAMES = {"system", "applications", "artifacts", "images", ".system", ".ps_trash"}


class StorageTransferService:
    """Handles safe local copy/move operations with no-overwrite and verify-before-delete."""

    def __init__(self, storage_root: Path):
        self.storage_root = storage_root

    def is_reserved(self, item_path: Path) -> bool:
        return item_path.parent.resolve() == self.storage_root and item_path.name.lower() in RESERVED_STORAGE_NAMES

    def verify_tree(self, src_dir: Path, dst_dir: Path) -> None:
        for root, _dirs, files in os.walk(src_dir):
            rel_root = Path(root).relative_to(src_dir)
            for fn in files:
                sf = Path(root) / fn
                df = dst_dir / rel_root / fn
                if not df.exists() or df.stat().st_size != sf.stat().st_size:
                    raise RuntimeError(f"Destination verification failed for {rel_root / fn}")

    def copy_or_move_local(self, src_item: Path, dest_item: Path, is_move: bool) -> Tuple[int, Dict]:
        """Execute a verified local copy or move. Returns (http_status, json_payload)."""
        dest_rel = str(dest_item.relative_to(self.storage_root)).replace("\\", "/")
        if dest_item.resolve() == src_item.resolve():
            return 409, {"error": "Destination already exists (same as source)"}
        if src_item.is_dir() and src_item.resolve() in dest_item.resolve().parents:
            return 400, {"error": "Cannot copy or move a folder into itself"}
        if dest_item.exists():
            return 409, {"error": f"Destination already exists: {dest_rel}"}

        try:
            dest_item.parent.mkdir(parents=True, exist_ok=True)
            if src_item.is_dir():
                shutil.copytree(src_item, dest_item)
                self.verify_tree(src_item, dest_item)
                if is_move:
                    shutil.rmtree(src_item)
            else:
                shutil.copy2(src_item, dest_item)
                if not dest_item.exists() or dest_item.stat().st_size != src_item.stat().st_size:
                    raise RuntimeError("Destination verification failed (size mismatch)")
                if is_move:
                    src_item.unlink()
            return 200, {
                "status": "moved" if is_move else "copied",
                "from": str(src_item.relative_to(self.storage_root)).replace("\\", "/"),
                "to": dest_rel,
            }
        except Exception as e:
            try:
                if dest_item.exists() and dest_item.resolve() != src_item.resolve():
                    if dest_item.is_dir():
                        shutil.rmtree(dest_item, ignore_errors=True)
                    else:
                        dest_item.unlink(missing_ok=True)
            except Exception:
                pass
            return 500, {"error": f"{'Move' if is_move else 'Copy'} failed: {e}"}
