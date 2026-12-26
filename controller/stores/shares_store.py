#!/usr/bin/env python3
"""
Storage Shares Persistence Store
================================
Persistent registry for public storage share links.
"""

import sys
import json
import hmac
import hashlib
import secrets
from typing import Optional, Dict, Any, Tuple
from pathlib import Path

from common.time_utils import get_current_iso_timestamp
from config.platform_config import get_controller_paths
from controller.stores.base import DB_LOCK, atomic_save_json


def load_shares_db(paths: Optional[Any] = None) -> Dict[str, Any]:
    """
    Loads registered storage shares database.
    Rolls back to `.bak` if primary file is corrupted.
    Returns default schema if unrecoverable.
    """
    curr_paths = paths or get_controller_paths()
    with DB_LOCK:
        curr_paths.ensure_directories()
        shares_file = getattr(curr_paths, "shares_file", curr_paths.data_dir / "shares.json")
        backup_file = getattr(curr_paths, "backup_shares_file", curr_paths.data_dir / "shares.json.bak")
        if shares_file.exists():
            try:
                with open(shares_file, "r", encoding="utf-8") as f:
                    data = json.load(f)
                    if isinstance(data, dict) and "shares" in data:
                        return data
                    return {"shares": {}}
            except Exception as e:
                print(f"Warning: Corrupt {shares_file} ({e}). Rolling back to backup...", file=sys.stderr)
                if backup_file.exists():
                    try:
                        with open(backup_file, "r", encoding="utf-8") as bf:
                            data = json.load(bf)
                            if isinstance(data, dict) and "shares" in data:
                                return data
                    except Exception:
                        pass
        return {"shares": {}}


def save_shares_db(db: Dict[str, Any], paths: Optional[Any] = None) -> None:
    """Atomically persists the shares database and creates a backup."""
    curr_paths = paths or get_controller_paths()
    curr_paths.ensure_directories()
    shares_file = getattr(curr_paths, "shares_file", curr_paths.data_dir / "shares.json")
    backup_file = getattr(curr_paths, "backup_shares_file", curr_paths.data_dir / "shares.json.bak")
    atomic_save_json(shares_file, backup_file, db, lock=DB_LOCK, bump_ha=True)


def get_share_by_id(share_id: str, paths: Optional[Any] = None) -> Optional[Dict[str, Any]]:
    """Retrieves a share record by its unguessable share identifier."""
    if not share_id or not isinstance(share_id, str):
        return None
    db = load_shares_db(paths)
    return db.get("shares", {}).get(share_id)


def _is_share_expired(share: Dict[str, Any]) -> bool:
    exp = (share.get("expires_at") or "").strip()
    if not exp:
        return False
    try:
        from datetime import datetime, timezone
        parsed = datetime.fromisoformat(exp.replace("Z", "+00:00"))
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=timezone.utc)
        return datetime.now(timezone.utc) >= parsed
    except Exception:
        return False


def _normalize_target_node(node_id: Optional[str]) -> str:
    val = (node_id or "").strip()
    if val.lower() in ("auto", "cluster", "local", "self", "default", "none", "null"):
        return ""
    return val


def _node_aliases(node_id: str, paths: Optional[Any] = None) -> set:
    """Returns lowercased set of matching identifiers (node_id and display name) from nodes.json."""
    clean = _normalize_target_node(node_id)
    if not clean:
        return set()
    aliases = {clean.lower()}
    try:
        curr_paths = paths or get_controller_paths()
        nodes_file = getattr(curr_paths, "nodes_file", curr_paths.data_dir / "nodes.json")
        if nodes_file.exists():
            data = json.loads(nodes_file.read_text(encoding="utf-8"))
            nodes_map = data.get("nodes", {}) if isinstance(data, dict) else {}
            for nid, rec in nodes_map.items():
                if not isinstance(rec, dict):
                    continue
                n_name = str(rec.get("name") or rec.get("node_name") or "").strip()
                cand_ids = {str(nid).strip().lower()}
                if n_name:
                    cand_ids.add(n_name.lower())
                if clean.lower() in cand_ids:
                    aliases.update(cand_ids)
    except Exception:
        pass
    return aliases


def _node_matches(share_node: str, target_node: str, paths: Optional[Any] = None) -> bool:
    s_clean = _normalize_target_node(share_node)
    t_clean = _normalize_target_node(target_node)
    if not t_clean or not s_clean:
        return True
    if s_clean.lower() == t_clean.lower():
        return True
    return bool(_node_aliases(s_clean, paths) & _node_aliases(t_clean, paths))


def find_active_share(node_id: str, rel_path: str, paths: Optional[Any] = None) -> Optional[Dict[str, Any]]:
    """
    Finds the active (non-revoked, non-expired) share record for a given node and relative file path.
    Matches exact canonical path, with case-normalized fallback and node ID/display-name aliasing.
    """
    if not rel_path:
        return None
    clean_path = rel_path.replace("\\", "/").strip("/")
    target_node = _normalize_target_node(node_id)

    db = load_shares_db(paths)
    for share in db.get("shares", {}).values():
        if not share.get("revoked", False) and not _is_share_expired(share):
            s_node = (share.get("node_id") or "").strip()
            s_path = (share.get("path") or "").replace("\\", "/").strip("/")
            if (s_path == clean_path or s_path.lower() == clean_path.lower()) and _node_matches(s_node, target_node, paths):
                return share
    return None


def list_active_shares(paths: Optional[Any] = None) -> list:
    """Returns all non-revoked shares with computed expired flag."""
    db = load_shares_db(paths)
    out = []
    for share in db.get("shares", {}).values():
        if share.get("revoked", False):
            continue
        item = dict(share)
        item.pop("pin_salt", None)
        item.pop("pin_hash", None)
        item["expired"] = _is_share_expired(share)
        out.append(item)
    out.sort(key=lambda s: s.get("created_at") or "", reverse=True)
    return out


def set_share_expiry(share_id_or_path: str, expires_at: str = "", node_id: Optional[str] = None, paths: Optional[Any] = None) -> Optional[Dict[str, Any]]:
    """Sets or clears expires_at (ISO-8601 UTC string) on an active share."""
    clean_exp = (expires_at or "").strip()
    with DB_LOCK:
        db = load_shares_db(paths)
        shares = db.get("shares", {})
        target = shares.get(share_id_or_path)
        if not target:
            clean_path = (share_id_or_path or "").replace("\\", "/").strip("/")
            target_node = (node_id or "").strip()
            for s in shares.values():
                if not s.get("revoked", False):
                    s_path = (s.get("path") or "").replace("\\", "/").strip("/")
                    s_node = (s.get("node_id") or "").strip()
                    if s_path == clean_path and _node_matches(s_node, target_node, paths):
                        target = s
                        break
        if not target or target.get("revoked", False):
            return None
        target["expires_at"] = clean_exp
    save_shares_db(db, paths)
    out = dict(target)
    out.pop("pin_salt", None)
    out.pop("pin_hash", None)
    return out


def hash_share_pin(pin: str, salt_hex: Optional[str] = None) -> Tuple[str, str]:
    """Validates (4-18 chars, any characters allowed) and hashes a share PIN/password."""
    clean_pin = str(pin or "")
    if len(clean_pin) < 4 or len(clean_pin) > 18:
        raise ValueError("PIN or password must be 4 to 18 characters.")
    salt = bytes.fromhex(salt_hex) if salt_hex else secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", clean_pin.encode("utf-8"), salt, 100_000).hex()
    return salt.hex(), digest


def verify_share_pin(share: Optional[Dict[str, Any]], pin: str) -> bool:
    """Constant-time verification of a share PIN/password."""
    if not share or not share.get("pin_protected"):
        return True
    salt_hex = share.get("pin_salt") or ""
    expected_hash = share.get("pin_hash") or ""
    if not salt_hex or not expected_hash or not pin:
        return False
    try:
        _, candidate_hash = hash_share_pin(pin, salt_hex=salt_hex)
        return hmac.compare_digest(candidate_hash, expected_hash)
    except Exception:
        return False


def create_share(node_id: str, rel_path: str, filename: str = "", is_dir: bool = False, allow_upload: bool = False, pin: Optional[str] = None, paths: Optional[Any] = None) -> Dict[str, Any]:
    """
    Creates a new public share record with a cryptographically secure random token.
    Immediately revokes any existing active share for the same file/folder and node.
    """
    clean_path = rel_path.replace("\\", "/").strip("/")
    target_node = (node_id or "").strip()
    if target_node.lower() in ("auto", "cluster", "local", "self", "default", "none", "null"):
        target_node = ""
    clean_filename = filename or Path(clean_path).name or clean_path
    item_type = "folder" if is_dir else "file"

    pin_protected = False
    pin_salt = ""
    pin_hash = ""
    if pin is not None and str(pin) != "":
        pin_salt, pin_hash = hash_share_pin(str(pin))
        pin_protected = True

    with DB_LOCK:
        db = load_shares_db(paths)
        shares = db.setdefault("shares", {})

        # Preserve existing PIN if caller didn't explicitly pass pin or clear it? No, explicit pin arg sets it.
        # Revoke existing active shares for this specific file/folder/node
        for s in shares.values():
            if not s.get("revoked", False):
                s_node = (s.get("node_id") or "").strip()
                s_path = (s.get("path") or "").replace("\\", "/").strip("/")
                if (s_path == clean_path or s_path.lower() == clean_path.lower()) and _node_matches(s_node, target_node, paths):
                    s["revoked"] = True

        # Generate fresh, unguessable URL-safe identifier (16 bytes = 22 base64url chars)
        share_id = secrets.token_urlsafe(16)
        while share_id in shares:
            share_id = secrets.token_urlsafe(16)

        can_upload = bool(allow_upload and is_dir)
        record = {
            "share_id": share_id,
            "node_id": target_node,
            "path": clean_path,
            "filename": clean_filename,
            "is_dir": bool(is_dir),
            "item_type": item_type,
            "allow_upload": can_upload,
            "pin_protected": pin_protected,
            "pin_salt": pin_salt,
            "pin_hash": pin_hash,
            "created_at": get_current_iso_timestamp(),
            "revoked": False,
            "access": "pin" if pin_protected else "link",
            "permission": "upload" if can_upload else "view"
        }

        shares[share_id] = record
    save_shares_db(db, paths)
    return record


def update_share_options(share_id: str, allow_upload: Optional[bool] = None, pin: Optional[str] = None, clear_pin: bool = False, paths: Optional[Any] = None) -> Optional[Dict[str, Any]]:
    """Updates allow_upload and/or PIN/password protection on an existing active share."""
    pin_salt = None
    pin_hash = None
    if pin is not None and str(pin) != "":
        pin_salt, pin_hash = hash_share_pin(str(pin))

    with DB_LOCK:
        db = load_shares_db(paths)
        share = db.get("shares", {}).get(share_id)
        if not share or share.get("revoked", False):
            return None
        if allow_upload is not None and (share.get("is_dir") or share.get("item_type") == "folder"):
            can_upload = bool(allow_upload)
            share["allow_upload"] = can_upload
            share["permission"] = "upload" if can_upload else "view"
        if clear_pin:
            share["pin_protected"] = False
            share["pin_salt"] = ""
            share["pin_hash"] = ""
            share["access"] = "link"
        elif pin_hash is not None:
            share["pin_protected"] = True
            share["pin_salt"] = pin_salt
            share["pin_hash"] = pin_hash
            share["access"] = "pin"
    save_shares_db(db, paths)
    return share


def find_active_folder_share_for_path(node_id: str, rel_path: str, paths: Optional[Any] = None) -> Optional[Dict[str, Any]]:
    """
    Finds an active (non-revoked) folder share that contains the given relative path.
    Checks each parent directory segment of rel_path from immediate parent up to root.
    """
    if not rel_path:
        return None
    clean_path = rel_path.replace("\\", "/").strip("/")
    target_node = (node_id or "").strip()
    if target_node.lower() in ("auto", "cluster", "local", "self", "default", "none", "null"):
        target_node = ""

    db = load_shares_db(paths)
    parts = clean_path.split("/")
    for i in range(len(parts) - 1, 0, -1):
        prefix = "/".join(parts[:i])
        for share in db.get("shares", {}).values():
            if not share.get("revoked", False) and (share.get("is_dir") or share.get("item_type") == "folder"):
                s_node = (share.get("node_id") or "").strip()
                s_path = (share.get("path") or "").replace("\\", "/").strip("/")
                if (s_path == prefix or s_path.lower() == prefix.lower()) and _node_matches(s_node, target_node, paths):
                    return share
    return None


def revoke_share(share_id_or_path: str, node_id: Optional[str] = None, paths: Optional[Any] = None) -> bool:
    """
    Revokes public access for a share identified by token or file/folder path.
    If revoking a folder share, cascades revocation to any descendant file links.
    """
    if not share_id_or_path:
        return False

    with DB_LOCK:
        db = load_shares_db(paths)
        shares = db.setdefault("shares", {})
        revoked_any = False
        revoked_folder_paths = set()

        # Direct token match
        if share_id_or_path in shares:
            target = shares[share_id_or_path]
            if not target.get("revoked"):
                target["revoked"] = True
                revoked_any = True
                if target.get("is_dir") or target.get("item_type") == "folder":
                    revoked_folder_paths.add((target.get("path") or "").replace("\\", "/").strip("/"))

        # Path match
        clean_path = share_id_or_path.replace("\\", "/").strip("/")
        target_node = (node_id or "").strip()
        if target_node.lower() in ("auto", "cluster", "local", "self", "default", "none", "null"):
            target_node = ""
        for s in shares.values():
            if not s.get("revoked", False):
                s_node = (s.get("node_id") or "").strip()
                s_path = (s.get("path") or "").replace("\\", "/").strip("/")
                if (s_path == clean_path or s_path.lower() == clean_path.lower()) and _node_matches(s_node, target_node, paths):
                    s["revoked"] = True
                    revoked_any = True
                    if s.get("is_dir") or s.get("item_type") == "folder":
                        revoked_folder_paths.add(s_path)

        # Cascading revocation: ensure any active shares for descendants of revoked folders are revoked
        if revoked_folder_paths:
            for s in shares.values():
                if not s.get("revoked", False):
                    s_path = (s.get("path") or "").replace("\\", "/").strip("/")
                    for rfp in revoked_folder_paths:
                        if s_path == rfp or s_path.startswith(rfp + "/"):
                            s["revoked"] = True
                            revoked_any = True

    if revoked_any:
        save_shares_db(db, paths)
    return revoked_any

