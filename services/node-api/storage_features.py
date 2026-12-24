"""
PersonalServer Storage Features Helper
======================================
Pure Python stdlib helpers for:
- Pins, custom Quick Access shortcuts, and 2-copy replication metadata
- Soft-delete Trash (.ps_trash/) with restore and permanent purge
- Recent and Large file scans
- App Storage manifest with 120s TTL cache (real apps/containers/DB records)
"""

import json
import os
import secrets
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

RESERVED_SYSTEM_NAMES = {"system", "applications", "artifacts", "images", ".system", ".ps_trash"}
META_FILENAME = ".ps_meta.json"
TRASH_DIRNAME = ".ps_trash"
TRASH_INDEX_NAME = "index.json"

_APP_STORAGE_CACHE_LOCK = threading.Lock()
_APP_STORAGE_CACHE: Dict[str, Any] = {"ts": 0.0, "data": None}
_APP_STORAGE_TTL_SEC = 120.0
_DIR_SIZE_CACHE: Dict[str, Tuple[float, int, float]] = {}  # path -> (ts, bytes, mtime)
_META_LOCK = threading.Lock()


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _format_bytes_human(num: int) -> str:
    val = float(max(0, int(num or 0)))
    for unit in ("B", "KB", "MB", "GB", "TB"):
        if val < 1024.0 or unit == "TB":
            return f"{val:.0f} {unit}" if unit == "B" else f"{val:.1f} {unit}"
        val /= 1024.0
    return f"{val:.1f} TB"


def _atomic_write_json(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=".ps_tmp_", dir=str(path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(data, fh, indent=2)
            fh.flush()
            try:
                os.fsync(fh.fileno())
            except OSError:
                pass
        os.replace(tmp_name, path)
    finally:
        if os.path.exists(tmp_name):
            try:
                os.unlink(tmp_name)
            except OSError:
                pass


def load_storage_meta(storage_root: Path) -> Dict[str, Any]:
    meta_file = storage_root / META_FILENAME
    with _META_LOCK:
        if meta_file.exists():
            try:
                data = json.loads(meta_file.read_text(encoding="utf-8"))
                if isinstance(data, dict):
                    data.setdefault("pins", [])
                    data.setdefault("shortcuts", [])
                    data.setdefault("replicated", [])
                    return data
            except Exception:
                pass
        return {"pins": [], "shortcuts": [], "replicated": []}


def save_storage_meta(storage_root: Path, meta: Dict[str, Any]) -> None:
    meta_file = storage_root / META_FILENAME
    with _META_LOCK:
        _atomic_write_json(meta_file, meta)


def _trash_root(storage_root: Path) -> Path:
    d = storage_root / TRASH_DIRNAME
    d.mkdir(parents=True, exist_ok=True)
    return d


def load_trash_index(storage_root: Path) -> List[Dict[str, Any]]:
    idx_file = _trash_root(storage_root) / TRASH_INDEX_NAME
    with _META_LOCK:
        if idx_file.exists():
            try:
                data = json.loads(idx_file.read_text(encoding="utf-8"))
                if isinstance(data, list):
                    return data
            except Exception:
                pass
        return []


def save_trash_index(storage_root: Path, items: List[Dict[str, Any]]) -> None:
    idx_file = _trash_root(storage_root) / TRASH_INDEX_NAME
    with _META_LOCK:
        _atomic_write_json(idx_file, items)


def _dir_size_cached(path: Path, max_age_sec: float = 120.0) -> Tuple[int, float]:
    """Returns (size_bytes, latest_mtime) with TTL cache so phones stay snappy."""
    key = str(path)
    now = time.time()
    cached = _DIR_SIZE_CACHE.get(key)
    if cached and (now - cached[0]) < max_age_sec:
        return cached[1], cached[2]

    if not path.exists():
        return 0, 0.0
    if path.is_file():
        try:
            st = path.stat()
            _DIR_SIZE_CACHE[key] = (now, st.st_size, st.st_mtime)
            return st.st_size, st.st_mtime
        except OSError:
            return 0, 0.0

    total = 0
    latest_mtime = 0.0
    try:
        for root, _dirs, files in os.walk(path):
            for fname in files:
                fp = os.path.join(root, fname)
                try:
                    st = os.stat(fp, follow_symlinks=False)
                    total += st.st_size
                    if st.st_mtime > latest_mtime:
                        latest_mtime = st.st_mtime
                except OSError:
                    continue
    except OSError:
        pass
    _DIR_SIZE_CACHE[key] = (now, total, latest_mtime)
    return total, latest_mtime


def move_to_trash(storage_root: Path, target_item: Path, rel_path: str) -> Dict[str, Any]:
    """Moves a file or folder into .ps_trash/ and records metadata for restore."""
    t_root = _trash_root(storage_root)
    trash_id = f"tr_{int(time.time())}_{secrets.token_hex(4)}"
    dest_name = f"{trash_id}__{target_item.name}"
    dest = t_root / dest_name
    is_dir = target_item.is_dir()
    size_bytes, _ = _dir_size_cached(target_item, max_age_sec=0.0)

    shutil.move(str(target_item), str(dest))

    entry = {
        "trash_id": trash_id,
        "name": target_item.name,
        "original_path": rel_path.replace("\\", "/").strip("/"),
        "stored_name": dest_name,
        "is_dir": is_dir,
        "size_bytes": size_bytes,
        "deleted_at": _utc_now_iso(),
    }
    items = load_trash_index(storage_root)
    items.insert(0, entry)
    save_trash_index(storage_root, items)
    return entry


def list_trash(storage_root: Path) -> List[Dict[str, Any]]:
    t_root = _trash_root(storage_root)
    items = load_trash_index(storage_root)
    valid = []
    dirty = False
    for it in items:
        stored = t_root / it.get("stored_name", "")
        if stored.exists():
            valid.append(it)
        else:
            dirty = True
    if dirty:
        save_trash_index(storage_root, valid)
    return valid


def restore_from_trash(storage_root: Path, trash_id: str) -> Optional[Dict[str, Any]]:
    t_root = _trash_root(storage_root)
    items = load_trash_index(storage_root)
    match = next((it for it in items if it.get("trash_id") == trash_id), None)
    if not match:
        return None
    src = t_root / match.get("stored_name", "")
    if not src.exists():
        save_trash_index(storage_root, [it for it in items if it.get("trash_id") != trash_id])
        return None

    orig_rel = match.get("original_path", match.get("name", "restored")).replace("\\", "/").strip("/")
    dest = (storage_root / orig_rel).resolve()
    try:
        dest.relative_to(storage_root.resolve())
    except ValueError:
        dest = (storage_root / match.get("name", "restored")).resolve()

    dest.parent.mkdir(parents=True, exist_ok=True)
    final_dest = dest
    if final_dest.exists():
        stem = dest.stem if not match.get("is_dir") else dest.name
        suffix = dest.suffix if not match.get("is_dir") else ""
        counter = 1
        while final_dest.exists():
            final_dest = dest.parent / f"{stem} (restored {counter}){suffix}"
            counter += 1

    shutil.move(str(src), str(final_dest))
    save_trash_index(storage_root, [it for it in items if it.get("trash_id") != trash_id])
    restored_rel = str(final_dest.relative_to(storage_root.resolve())).replace("\\", "/")
    return {"restored": True, "path": restored_rel, "trash_id": trash_id}


def purge_from_trash(storage_root: Path, trash_id: Optional[str] = None) -> int:
    t_root = _trash_root(storage_root)
    items = load_trash_index(storage_root)
    removed = 0
    keep = []
    for it in items:
        if trash_id and it.get("trash_id") != trash_id:
            keep.append(it)
            continue
        p = t_root / it.get("stored_name", "")
        if p.exists():
            try:
                if p.is_dir():
                    shutil.rmtree(p)
                else:
                    p.unlink()
            except OSError:
                pass
        removed += 1
    save_trash_index(storage_root, keep)
    return removed


def scan_user_files(storage_root: Path, node_id: str = "") -> List[Dict[str, Any]]:
    """Lists all user files (skipping hidden/system/trash dirs)."""
    results: List[Dict[str, Any]] = []
    root_str = str(storage_root.resolve())
    for cur_root, dirs, files in os.walk(root_str):
        dirs[:] = [
            d for d in dirs
            if not d.startswith(".")
            and (cur_root != root_str or d.lower() not in RESERVED_SYSTEM_NAMES)
        ]
        for fname in files:
            if fname.startswith("."):
                continue
            fp = Path(cur_root) / fname
            try:
                st = fp.stat(follow_symlinks=False)
                rel = str(fp.relative_to(storage_root.resolve())).replace("\\", "/")
                results.append({
                    "name": fname,
                    "path": rel,
                    "is_dir": False,
                    "size_bytes": st.st_size,
                    "modified": st.st_mtime,
                    "extension": fp.suffix.lstrip("."),
                    "node_id": node_id,
                })
            except OSError:
                continue
    return results


def list_recent_files(storage_root: Path, limit: int = 50, node_id: str = "") -> List[Dict[str, Any]]:
    files = scan_user_files(storage_root, node_id=node_id)
    files.sort(key=lambda x: x.get("modified", 0), reverse=True)
    return files[: max(1, min(limit, 200))]


def list_large_files(storage_root: Path, min_bytes: int = 0, limit: int = 50, node_id: str = "") -> List[Dict[str, Any]]:
    files = [f for f in scan_user_files(storage_root, node_id=node_id) if f["size_bytes"] >= min_bytes]
    files.sort(key=lambda x: x.get("size_bytes", 0), reverse=True)
    return files[: max(1, min(limit, 200))]


def _load_json_safe(path: Path, default: Any) -> Any:
    if not path or not path.exists():
        return default
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return default


def _load_first_existing_json(candidates: List[Path], default: Any) -> Tuple[Any, Optional[Path]]:
    for cand in candidates:
        if cand and cand.exists():
            data = _load_json_safe(cand, None)
            if data is not None:
                return data, cand
    return default, None


def _get_controller_data_dir(base_dir: Path) -> Path:
    try:
        if str(base_dir) not in sys.path:
            sys.path.insert(0, str(base_dir))
        from config.platform_config import get_controller_paths
        p = get_controller_paths()
        if p and getattr(p, "data_dir", None):
            return Path(p.data_dir)
    except Exception:
        pass
    return base_dir / "controller" / "data"


def _run_cmd_quiet(cmd: List[str], timeout: float = 2.0) -> str:
    try:
        res = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
        if res.returncode == 0:
            return res.stdout or ""
    except Exception:
        pass
    return ""


def _allowed_app_roots(base_dir: Path) -> List[Path]:
    roots = [
        (base_dir / "storage" / "apps").resolve(),
        (base_dir / "storage" / "applications").resolve(),
        (base_dir / "storage" / "images").resolve(),
        (base_dir / "runtime").resolve(),
        (base_dir / "logs").resolve(),
    ]
    home_apps = (Path.home() / "apps").resolve()
    if home_apps.exists():
        roots.append(home_apps)
    ps_docker = Path("/mnt/ps-docker").resolve()
    if ps_docker.exists():
        roots.append(ps_docker)
    return roots


def is_safe_app_browse_path(base_dir: Path, target_str: str) -> Optional[Path]:
    if not target_str:
        return None
    try:
        cand = Path(target_str).expanduser().resolve()
    except Exception:
        return None
    for root in _allowed_app_roots(base_dir):
        try:
            cand.relative_to(root)
            return cand
        except ValueError:
            continue
    return None


def _format_source(src: Any) -> str:
    if isinstance(src, str):
        return src
    if isinstance(src, dict):
        repo = src.get("repository") or src.get("repo_url") or src.get("url") or ""
        branch = src.get("branch") or ""
        if repo and branch:
            return f"{repo} ({branch})"
        return repo or src.get("type") or ""
    return ""


def collect_app_storage(base_dir: Path, local_node_id: str, local_node_name: str, force_refresh: bool = False) -> Dict[str, Any]:
    """
    Collects real App, Container, and PostgreSQL storage usage from authoritative
    controller data files (controller/data/apps.json, quick_deployments.json,
    managed_databases.json).

    SAFETY RULE:
      A folder is marked `is_leftover=True` ONLY when NO app, container, or
      database record exists for it. Failed or stopped apps are NOT leftovers.
    """
    now = time.time()
    with _APP_STORAGE_CACHE_LOCK:
        if not force_refresh and _APP_STORAGE_CACHE["data"] and (now - _APP_STORAGE_CACHE["ts"]) < _APP_STORAGE_TTL_SEC:
            return _APP_STORAGE_CACHE["data"]

    ctrl_data_dir = _get_controller_data_dir(base_dir)
    entries: List[Dict[str, Any]] = []
    known_ids = set()
    known_slugs = set()

    # 1. Deployed Applications (authoritative: controller/data/apps.json)
    apps_db, _ = _load_first_existing_json([
        base_dir / "controller" / "data" / "apps.json",
        ctrl_data_dir / "apps.json",
        base_dir / "data" / "apps.json",
    ], {"apps": {}})
    apps_map = apps_db.get("apps", apps_db) if isinstance(apps_db, dict) else {}
    if isinstance(apps_map, dict):
        for app_id, app in apps_map.items():
            if not isinstance(app, dict):
                continue
            name = app.get("name") or app_id
            slug = str(name).lower().replace(" ", "-")
            known_ids.add(str(app_id))
            known_ids.add(str(app_id).lower())
            known_slugs.add(slug)
            node_id = app.get("selected_node") or app.get("target_node") or app.get("node_id") or local_node_id
            status = str(app.get("status") or "UNKNOWN").upper()
            alt_dir = base_dir / "storage" / "applications" / app_id
            src_dir = base_dir / "storage" / "apps" / app_id
            primary_dir = alt_dir if alt_dir.exists() else src_dir
            logs_dir = base_dir / "logs" / app_id

            pri_size, pri_mtime = _dir_size_cached(primary_dir, max_age_sec=0.0 if force_refresh else _APP_STORAGE_TTL_SEC)
            log_size, log_mtime = _dir_size_cached(logs_dir, max_age_sec=0.0 if force_refresh else _APP_STORAGE_TTL_SEC)
            total_size = pri_size + log_size
            last_write = max(pri_mtime, log_mtime)
            deployments = app.get("deployments") or []
            source_str = _format_source(app.get("source"))

            # A record exists -> NEVER a leftover, even if status is FAILED or STOPPED
            entries.append({
                "id": f"app:{app_id}",
                "raw_id": str(app_id),
                "app_id": str(app_id),
                "name": name,
                "type": "App",
                "node": node_id,
                "node_name": local_node_name if node_id == local_node_id else node_id,
                "storage_path": str(primary_dir),
                "size_bytes": total_size,
                "size_human": _format_bytes_human(total_size),
                "last_write": datetime.fromtimestamp(last_write, timezone.utc).isoformat() if last_write else (app.get("updated_at") or app.get("created_at")),
                "status": status,
                "is_leftover": False,
                "leftover_reason": "",
                "source": source_str,
                "sections": {
                    "source_code": {"path": str(primary_dir), "size_bytes": pri_size, "exists": primary_dir.exists()},
                    "container_image": {"ref": app.get("image") or "", "size_bytes": 0, "exists": bool(app.get("image"))},
                    "volumes": {"path": "", "size_bytes": 0, "exists": False},
                    "database_data": {"path": "", "size_bytes": 0, "exists": False},
                    "logs": {"path": str(logs_dir), "size_bytes": log_size, "exists": logs_dir.exists()},
                    "old_deployments": {"count": len(deployments), "size_bytes": 0},
                },
            })

    # 2. Quick Container Deployments (authoritative: controller/data/quick_deployments.json)
    quick_db, _ = _load_first_existing_json([
        base_dir / "controller" / "data" / "quick_deployments.json",
        ctrl_data_dir / "quick_deployments.json",
        base_dir / "config" / "quick_deployments.json",
    ], {"deployments": {}})
    quick_list = quick_db.get("deployments", quick_db) if isinstance(quick_db, dict) else quick_db
    if isinstance(quick_list, dict):
        quick_items = list(quick_list.values())
    elif isinstance(quick_list, list):
        quick_items = quick_list
    else:
        quick_items = []
    for dep in quick_items:
        if not isinstance(dep, dict):
            continue
        dep_id = str(dep.get("id") or dep.get("name") or "container")
        name = dep.get("name") or dep.get("app_name") or dep_id
        slug = str(name).lower().replace(" ", "-")
        known_ids.add(dep_id)
        known_ids.add(dep_id.lower())
        known_slugs.add(slug)
        node_id = dep.get("node_id") or dep.get("node") or local_node_id
        status = str(dep.get("status") or "UNKNOWN").upper()
        home_dir = Path.home() / "apps" / slug
        storage_path = str(home_dir) if home_dir.exists() else ""
        sz, mt = _dir_size_cached(home_dir, max_age_sec=0.0 if force_refresh else _APP_STORAGE_TTL_SEC) if home_dir.exists() else (0, 0.0)
        source_str = dep.get("repo_url") or dep.get("image") or ""
        entries.append({
            "id": f"container:{slug}",
            "raw_id": dep_id,
            "app_id": dep_id,
            "name": name,
            "type": "Container",
            "node": node_id,
            "node_name": local_node_name if node_id == local_node_id else node_id,
            "storage_path": storage_path,
            "size_bytes": sz,
            "size_human": _format_bytes_human(sz),
            "last_write": datetime.fromtimestamp(mt, timezone.utc).isoformat() if mt else (dep.get("updated_at") or dep.get("created_at")),
            "status": status,
            "is_leftover": False,
            "leftover_reason": "",
            "source": source_str,
            "sections": {
                "source_code": {"path": str(home_dir), "size_bytes": sz, "exists": home_dir.exists()},
                "container_image": {"ref": dep.get("image") or "", "size_bytes": 0, "exists": bool(dep.get("image"))},
                "volumes": {"path": dep.get("volume_path") or "", "size_bytes": 0, "exists": bool(dep.get("volume_path"))},
                "database_data": {"path": "", "size_bytes": 0, "exists": False},
                "logs": {"path": "", "size_bytes": 0, "exists": False},
                "old_deployments": {"count": 0, "size_bytes": 0},
            },
        })

    # 3. Managed PostgreSQL Databases (authoritative: controller/data/managed_databases.json)
    pg_db, _ = _load_first_existing_json([
        base_dir / "controller" / "data" / "managed_databases.json",
        ctrl_data_dir / "managed_databases.json",
        base_dir / "config" / "managed_databases.json",
    ], {"databases": {}})
    pg_items = pg_db.get("databases", pg_db) if isinstance(pg_db, dict) else pg_db
    if isinstance(pg_items, dict):
        pg_list = list(pg_items.values())
    elif isinstance(pg_items, list):
        pg_list = pg_items
    else:
        pg_list = []
    for db_rec in pg_list:
        if not isinstance(db_rec, dict):
            continue
        db_id = str(db_rec.get("id") or db_rec.get("name") or "postgres")
        name = db_rec.get("name") or db_rec.get("db_name") or db_id
        slug = str(name).lower().replace(" ", "-")
        known_ids.add(db_id)
        known_ids.add(db_id.lower())
        known_slugs.add(slug)
        node_id = db_rec.get("node_id") or local_node_id
        status = str(db_rec.get("status") or "UNKNOWN").upper()
        data_dir = Path(db_rec.get("data_dir") or f"/mnt/ps-docker/postgres/{slug}")
        sz, mt = _dir_size_cached(data_dir, max_age_sec=0.0 if force_refresh else _APP_STORAGE_TTL_SEC) if data_dir.exists() else (0, 0.0)
        entries.append({
            "id": f"db:{slug}",
            "raw_id": db_id,
            "app_id": db_id,
            "name": name,
            "type": "Database",
            "node": node_id,
            "node_name": local_node_name if node_id == local_node_id else node_id,
            "storage_path": str(data_dir),
            "size_bytes": sz,
            "size_human": _format_bytes_human(sz),
            "last_write": datetime.fromtimestamp(mt, timezone.utc).isoformat() if mt else (db_rec.get("updated_at") or db_rec.get("created_at")),
            "status": status,
            "is_leftover": False,
            "leftover_reason": "",
            "source": db_rec.get("image") or "postgres:16-alpine",
            "sections": {
                "source_code": {"path": "", "size_bytes": 0, "exists": False},
                "container_image": {"ref": db_rec.get("image") or "postgres:16-alpine", "size_bytes": 0, "exists": True},
                "volumes": {"path": str(data_dir), "size_bytes": sz, "exists": data_dir.exists()},
                "database_data": {"path": str(data_dir), "size_bytes": sz, "exists": data_dir.exists()},
                "logs": {"path": "", "size_bytes": 0, "exists": False},
                "old_deployments": {"count": 0, "size_bytes": 0},
            },
        })

    # 4. Detect genuine leftovers ONLY (no app, container, or database record exists)
    for scan_root in (base_dir / "storage" / "applications", base_dir / "storage" / "apps"):
        if not scan_root.exists():
            continue
        try:
            for child in scan_root.iterdir():
                if not child.is_dir() or child.name.startswith("."):
                    continue
                if child.name in known_ids or child.name.lower() in known_ids or child.name.lower() in known_slugs:
                    continue
                sz, mt = _dir_size_cached(child, max_age_sec=0.0 if force_refresh else _APP_STORAGE_TTL_SEC)
                entries.append({
                    "id": f"leftover:{child.name}",
                    "raw_id": child.name,
                    "app_id": child.name,
                    "name": child.name,
                    "type": "App",
                    "node": local_node_id,
                    "node_name": local_node_name,
                    "storage_path": str(child),
                    "size_bytes": sz,
                    "size_human": _format_bytes_human(sz),
                    "last_write": datetime.fromtimestamp(mt, timezone.utc).isoformat() if mt else None,
                    "status": "NO RECORD",
                    "is_leftover": True,
                    "leftover_reason": "No app, container, or database record exists for this folder.",
                    "source": "",
                    "sections": {
                        "source_code": {"path": str(child), "size_bytes": sz, "exists": True},
                        "container_image": {"ref": "", "size_bytes": 0, "exists": False},
                        "volumes": {"path": "", "size_bytes": 0, "exists": False},
                        "database_data": {"path": "", "size_bytes": 0, "exists": False},
                        "logs": {"path": "", "size_bytes": 0, "exists": False},
                        "old_deployments": {"count": 0, "size_bytes": 0},
                    },
                })
        except OSError:
            pass

    total_bytes = sum(int(e.get("size_bytes") or 0) for e in entries)
    payload = {
        "items": entries,
        "count": len(entries),
        "total_bytes": total_bytes,
        "total_human": _format_bytes_human(total_bytes),
        "leftover_count": sum(1 for e in entries if e.get("is_leftover")),
        "cached_at": _utc_now_iso(),
        "cache_ttl_sec": int(_APP_STORAGE_TTL_SEC),
    }

    with _APP_STORAGE_CACHE_LOCK:
        _APP_STORAGE_CACHE["ts"] = now
        _APP_STORAGE_CACHE["data"] = payload
    return payload


def invalidate_app_storage_cache() -> None:
    with _APP_STORAGE_CACHE_LOCK:
        _APP_STORAGE_CACHE["ts"] = 0.0
        _APP_STORAGE_CACHE["data"] = None
