"""Automatic cluster storage placement service."""

import json
import re
import shutil
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any, Callable, Dict, List, Tuple

# Excluded personal phone (never receive automatic storage uploads)
EXCLUDED_STORAGE_NODES = {"server-v2334-a531"}
EXCLUDED_STORAGE_SERIALS = {"10BE3G0GNE0007P"}


def parse_storage_size_bytes(val: Any) -> int:
    if val is None:
        return 0
    if isinstance(val, (int, float)):
        return max(0, int(val))
    s = str(val).strip().upper()
    if not s or s in ("N/A", "-", "UNKNOWN"):
        return 0
    m = re.match(r"^([0-9]+(?:\.[0-9]+)?)\s*([KMGTPE]?)(?:I?B)?$", s)
    if not m:
        return 0
    num = float(m.group(1))
    unit = m.group(2)
    mult = {
        "": 1,
        "K": 1024,
        "M": 1024 ** 2,
        "G": 1024 ** 3,
        "T": 1024 ** 4,
        "P": 1024 ** 5,
        "E": 1024 ** 6,
    }.get(unit, 1)
    return int(num * mult)


def format_storage_bytes_human(num_bytes: int) -> str:
    b = float(max(0, num_bytes))
    for unit in ("B", "KB", "MB", "GB", "TB"):
        if b < 1024.0 or unit == "TB":
            return f"{b:.1f} {unit}" if unit != "B" else f"{int(b)} B"
        b /= 1024.0
    return f"{b:.1f} TB"


def parse_storage_used_pct(storage_obj: Any) -> float:
    if not isinstance(storage_obj, dict):
        return 0.0
    raw = str(storage_obj.get("used_percent") or storage_obj.get("percent") or "").replace("%", "").strip()
    try:
        return float(raw)
    except Exception:
        return 0.0


def is_excluded_storage_node(node: Any) -> bool:
    if not isinstance(node, dict):
        return False
    nid = str(node.get("node_id") or "").strip()
    serial = str(node.get("serial") or "").strip()
    return nid in EXCLUDED_STORAGE_NODES or serial in EXCLUDED_STORAGE_SERIALS


class StoragePlacementService:
    """Selects eligible online storage nodes with disk guards and folder affinity."""

    def __init__(self, app_mod: Any, resolve_safe_path_fn: Callable[[str], Path]):
        self.app_mod = app_mod
        self.resolve_safe_path = resolve_safe_path_fn

    def get_eligible_candidates(self) -> List[Dict[str, Any]]:
        """Return ONLINE, non-excluded, storage-capable nodes with free_bytes and used_pct."""
        try:
            nodes_info = self.app_mod.get_cluster_storage_nodes().get("nodes", [])
        except Exception:
            nodes_info = []
        candidates: List[Dict[str, Any]] = []
        for n in nodes_info:
            if is_excluded_storage_node(n):
                continue
            if (n.get("status") or "").upper() != "ONLINE":
                continue
            if n.get("storage_supported") is False:
                continue
            st = n.get("storage") or {}
            is_loc = bool(n.get("is_local"))
            used_pct = parse_storage_used_pct(st)
            if is_loc:
                try:
                    u = shutil.disk_usage(str(self.app_mod.STORAGE_ROOT if self.app_mod.STORAGE_ROOT.exists() else self.app_mod.BASE_DIR))
                    free_bytes = int(u.free)
                    used_pct = (u.used / u.total) * 100.0 if u.total > 0 else 0.0
                except Exception:
                    free_bytes = parse_storage_size_bytes(st.get("available"))
            else:
                free_bytes = parse_storage_size_bytes(st.get("available"))
                if free_bytes <= 0:
                    total_b = parse_storage_size_bytes(st.get("total"))
                    used_b = parse_storage_size_bytes(st.get("used"))
                    if total_b > used_b:
                        free_bytes = total_b - used_b
            candidates.append({
                "node_id": n.get("node_id") or "",
                "name": n.get("name") or n.get("node_id") or "",
                "is_local": is_loc,
                "free_bytes": free_bytes,
                "used_pct": used_pct,
            })
        return candidates

    def pick_target_node(
        self, target_dir_rel: str = "", required_bytes: int = 0
    ) -> Tuple[bool, bool, str, str, str, str]:
        """Auto-pick an eligible online node (never excluded personal phone).

        Returns (ok, is_local, node_id, node_name, remote_endpoint, error).
        """
        candidates = self.get_eligible_candidates()
        if not candidates:
            return False, False, "", "", "", "No online storage node is available to accept this upload."

        fitting = [c for c in candidates if c["used_pct"] < 90.0 and c["free_bytes"] >= max(0, int(required_bytes))]
        if not fitting:
            max_free = max((c["free_bytes"] for c in candidates if c["used_pct"] < 90.0), default=0)
            if max_free <= 0:
                return False, False, "", "", "", "All online storage nodes are at or above 90% capacity. Uploads are paused."
            return (
                False, False, "", "", "",
                f"No online storage node has enough free space (need {format_storage_bytes_human(required_bytes)}, "
                f"largest available is {format_storage_bytes_human(max_free)}).",
            )

        clean_dir = (target_dir_rel or "").strip().strip("/")
        if clean_dir:
            enrollment_token = ""
            ef = self.app_mod.SECRETS_DIR / "enrollment.token"
            if ef.exists():
                try:
                    enrollment_token = ef.read_text(encoding="utf-8").strip()
                except Exception:
                    pass
            affinity_hits = []
            for c in fitting:
                if c["is_local"]:
                    try:
                        p = self.resolve_safe_path(clean_dir)
                        if p.exists() and p.is_dir():
                            affinity_hits.append((c, ""))
                    except Exception:
                        pass
                else:
                    is_loc, ep = self.app_mod.resolve_target_node_endpoint(c["node_id"])
                    if is_loc or not ep or ep in ("INVALID", "OFFLINE", "UNSUPPORTED"):
                        continue
                    try:
                        url = f"{ep.rstrip('/')}/storage/list?path={urllib.parse.quote(clean_dir)}"
                        hdrs = {"User-Agent": "PersonalServer-ClusterStorage/1.0"}
                        if enrollment_token:
                            hdrs["Authorization"] = f"Bearer {enrollment_token}"
                        req = urllib.request.Request(url, headers=hdrs)
                        with urllib.request.urlopen(req, timeout=2.5) as resp:
                            if resp.status == 200:
                                affinity_hits.append((c, ep))
                    except Exception:
                        continue
            if affinity_hits:
                affinity_hits.sort(key=lambda pair: pair[0]["free_bytes"], reverse=True)
                chosen, ep = affinity_hits[0]
                return True, chosen["is_local"], chosen["node_id"], chosen["name"], ep, ""

        fitting.sort(key=lambda c: c["free_bytes"], reverse=True)
        for chosen in fitting:
            if chosen["is_local"]:
                return True, True, chosen["node_id"], chosen["name"], "", ""
            is_loc, ep = self.app_mod.resolve_target_node_endpoint(chosen["node_id"])
            if not is_loc and ep and ep not in ("INVALID", "OFFLINE", "UNSUPPORTED"):
                return True, False, chosen["node_id"], chosen["name"], ep, ""

        return False, False, "", "", "", "No reachable online storage node could be contacted for this upload."
