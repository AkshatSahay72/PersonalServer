"""
PersonalServer HA Models & Configuration Helpers
================================================
Defines HA states, failure modes, ``LeaderLease``, peer validation,
and ``cloudflared`` process reload utilities.
"""

import json
import os
import socket
import subprocess
import sys
import time
import urllib.parse
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

BASE_DIR = Path(__file__).resolve().parent.parent.parent
if str(BASE_DIR) not in sys.path:
    sys.path.insert(0, str(BASE_DIR))

from config.platform_config import get_controller_paths, normalize_path
from config.structured_logger import controller_logger


def get_current_iso_timestamp() -> str:
    """Returns current UTC timestamp in ISO-8601 format."""
    return datetime.now(timezone.utc).isoformat()


class HAState:
    LEADER = "leader"
    STANDBY = "standby"
    CANDIDATE = "candidate"
    FENCED = "fenced"
    DISABLED = "disabled"


class HAFailureMode:
    HEALTHY = "HEALTHY"
    PROCESS_DEAD = "PROCESS_DEAD"
    NETWORK_PARTITION = "NETWORK_PARTITION"
    API_ERROR = "API_ERROR"
    UNKNOWN = "UNKNOWN"


from common.time_utils import get_current_iso_timestamp


def resolve_controller_node_id(node_id: Optional[str] = None, paths=None) -> str:
    """
    Authoritatively resolves the local controller's registered node ID.
    Precedence:
    1. Explicit non-empty node_id argument.
    2. PERSONALSERVER_NODE_ID environment variable.
    3. Local node configuration file (config/node.json or config/node.conf).
    4. Match local network IP or hostname against registered cluster nodes in nodes.json.
    5. Fallback to machine hostname or 'node-master'.
    """
    if node_id and str(node_id).strip() and str(node_id).strip() not in ("unknown", "None", "-"):
        return str(node_id).strip()

    env_id = os.environ.get("PERSONALSERVER_NODE_ID")
    if env_id and env_id.strip() and env_id.strip() not in ("unknown", "None", "-"):
        return env_id.strip()

    curr_paths = paths or get_controller_paths()
    config_dir = getattr(curr_paths, "config_dir", BASE_DIR / "config")
    data_dir = getattr(curr_paths, "data_dir", BASE_DIR / "controller" / "data")

    # 3. Check local node config files
    node_json = config_dir / "node.json"
    if node_json.exists():
        try:
            with open(node_json, "r", encoding="utf-8") as f:
                data = json.load(f)
                nid = data.get("node_id") or data.get("NODE_ID")
                if nid and str(nid).strip():
                    return str(nid).strip()
        except Exception:
            pass

    node_conf = config_dir / "node.conf"
    if node_conf.exists():
        try:
            with open(node_conf, "r", encoding="utf-8") as f:
                for line in f:
                    if line.strip().startswith("NODE_ID="):
                        nid = line.split("=", 1)[1].strip().strip('"').strip("'")
                        if nid:
                            return nid
        except Exception:
            pass

    # 4. Match local network IP / Tailscale IP / hostname against registered nodes.json
    nodes_file = getattr(curr_paths, "nodes_file", data_dir / "nodes.json")
    if nodes_file.exists():
        try:
            with open(nodes_file, "r", encoding="utf-8") as f:
                nodes_db = json.load(f)
                nodes = nodes_db.get("nodes", {})

                local_ips = set(["127.0.0.1"])
                try:
                    hostname = socket.gethostname()
                    for ip in socket.gethostbyname_ex(hostname)[2]:
                        local_ips.add(ip)
                except Exception:
                    pass
                try:
                    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
                        s.connect(("10.255.255.255", 1))
                        local_ips.add(s.getsockname()[0])
                except Exception:
                    pass

                # Check for IP match (e.g. Tailscale IP)
                for nid, n in nodes.items():
                    if (n.get("status") or "").upper() == "REMOVED":
                        continue
                    n_ts = n.get("tailscale_ip")
                    n_host = n.get("host")
                    n_ip = n.get("ip")
                    if (n_ts and n_ts in local_ips) or (n_host and n_host in local_ips) or (n_ip and n_ip in local_ips):
                        return nid

                # Check for hostname match
                try:
                    cur_host = socket.gethostname().lower()
                    for nid, n in nodes.items():
                        if (n.get("status") or "").upper() == "REMOVED":
                            continue
                        n_name = (n.get("name") or "").lower()
                        n_hostname = (n.get("hostname") or "").lower()
                        if cur_host and (cur_host == n_name or cur_host == n_hostname):
                            return nid
                except Exception:
                    pass
        except Exception:
            pass

    return socket.gethostname() or "node-master"


def reload_cloudflared_process(paths=None) -> bool:
    """
    Terminates existing cloudflared process so node supervisor immediately respawns it with new token.
    Safe on both Windows and POSIX (Android/Termux/Linux).
    """
    curr_paths = paths or get_controller_paths()
    runtime_dir = getattr(curr_paths, "runtime_dir", BASE_DIR / "runtime")
    pid_file = runtime_dir / "cloudflared.pid"
    killed = False
    if pid_file.exists():
        try:
            pid = int(pid_file.read_text(encoding="utf-8").strip())
            if pid > 0:
                if os.name == "nt":
                    import subprocess
                    subprocess.run(["taskkill", "/F", "/PID", str(pid)], capture_output=True)
                else:
                    import signal
                    os.kill(pid, signal.SIGTERM)
                killed = True
                controller_logger.info("HA_CLOUDFLARED_RELOAD", "Terminated cloudflared (PID %d) for token reload", pid)
        except Exception as e:
            controller_logger.warning("HA_CLOUDFLARED_RELOAD_ERR", "Failed terminating cloudflared: %s", e)

    if not killed and os.name != "nt":
        try:
            import subprocess
            res = subprocess.run(["pkill", "-f", "cloudflared tunnel"], capture_output=True)
            if res.returncode == 0:
                killed = True
                controller_logger.info("HA_CLOUDFLARED_RELOAD", "Terminated cloudflared via pkill for token reload")
        except Exception:
            pass
    return killed


class LeaderLease:
    """
    Lease object holding cluster leadership, election term,
    expiration timestamp, and cluster state version.
    """

    def __init__(
        self,
        term: int = 0,
        leader_id: str = "",
        leader_url: str = "",
        lease_expires_at: float = 0.0,
        state_version: int = 0,
        last_renewed_at: Optional[str] = None,
        ttl_sec: Optional[float] = None,
    ):
        self.term = int(term)
        self.leader_id = str(leader_id)
        self.leader_url = str(leader_url).rstrip("/")
        if ttl_sec is not None:
            remaining = float(ttl_sec)
            self.lease_expires_at = time.time() + remaining
        else:
            self.lease_expires_at = float(lease_expires_at)
            remaining = (self.lease_expires_at - time.time()) if self.lease_expires_at > 0 else -1.0
        self._last_wall_expiry = self.lease_expires_at
        self._mono_deadline = time.monotonic() + remaining
        self.state_version = int(state_version)
        self.last_renewed_at = last_renewed_at or get_current_iso_timestamp()

    def _sync_mono_if_wall_mutated(self) -> None:
        if abs(self.lease_expires_at - self._last_wall_expiry) > 1e-6:
            remaining = self.lease_expires_at - time.time()
            self._mono_deadline = time.monotonic() + remaining
            self._last_wall_expiry = self.lease_expires_at

    def is_valid(self, grace_sec: float = 0.0) -> bool:
        """Returns True if the lease has not expired (using monotonic clock)."""
        self._sync_mono_if_wall_mutated()
        return (time.monotonic() - grace_sec) < self._mono_deadline

    def time_remaining_sec(self) -> float:
        """Returns remaining seconds before the lease expires (using monotonic clock)."""
        self._sync_mono_if_wall_mutated()
        return max(0.0, self._mono_deadline - time.monotonic())

    def to_dict(self) -> Dict[str, Any]:
        return {
            "term": self.term,
            "leader_id": self.leader_id,
            "leader_url": self.leader_url,
            "lease_expires_at": self.lease_expires_at,
            "state_version": self.state_version,
            "last_renewed_at": self.last_renewed_at,
            "time_remaining_sec": round(self.time_remaining_sec(), 2),
            "is_valid": self.is_valid()
        }

    @classmethod
    def from_dict(cls, data: Dict[str, Any]) -> "LeaderLease":
        return cls(
            term=data.get("term", 0),
            leader_id=data.get("leader_id", ""),
            leader_url=data.get("leader_url", ""),
            lease_expires_at=data.get("lease_expires_at", 0.0),
            state_version=data.get("state_version", 0),
            last_renewed_at=data.get("last_renewed_at")
        )

    def save_to_file(self, file_path: Path):
        """Atomically saves lease metadata to disk with fsync durability."""
        try:
            from controller.stores.base import atomic_write_json_file
            atomic_write_json_file(file_path, self.to_dict())
        except Exception as e:
            controller_logger.warning("Failed to persist leader lease to %s: %s", file_path, e)

    @classmethod
    def load_from_file(cls, file_path: Path) -> "LeaderLease":
        """Loads lease metadata from disk if available, otherwise returns empty lease."""
        if file_path.exists():
            try:
                with open(file_path, "r", encoding="utf-8") as f:
                    data = json.load(f)
                return cls.from_dict(data)
            except Exception:
                pass
        return cls()


def is_local_url(url: str, local_node_url: Optional[str] = None) -> bool:
    """Returns True if url points to the exact same controller process as local_node_url."""
    if not url or not local_node_url:
        return False
    try:
        u_clean = url.rstrip("/").lower()
        l_clean = local_node_url.rstrip("/").lower()
        if u_clean == l_clean:
            return True

        parsed = urllib.parse.urlparse(u_clean)
        local_parsed = urllib.parse.urlparse(l_clean)

        port = parsed.port or (443 if parsed.scheme == "https" else 80)
        local_port = local_parsed.port or (443 if local_parsed.scheme == "https" else 80)
        if port != local_port:
            return False

        host = (parsed.hostname or "").lower()
        local_host = (local_parsed.hostname or "").lower()
        if host == local_host:
            return True

        # Check if both hosts are local loopback or machine IPs
        local_ips = {"127.0.0.1", "localhost", "::1", "0.0.0.0"}
        try:
            hostname = socket.gethostname().lower()
            local_ips.add(hostname)
            for ip in socket.gethostbyname_ex(hostname)[2]:
                local_ips.add(ip)
            with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
                s.connect(("10.255.255.255", 1))
                local_ips.add(s.getsockname()[0])
        except Exception:
            pass

        if host in local_ips and local_host in local_ips:
            return True
    except Exception:
        pass
    return False


def validate_peer_configuration(
    candidate_urls: List[str],
    local_node_url: str
) -> Tuple[bool, str, List[str]]:
    """
    Validates controller peer URL configuration (Phase 3).
    Returns: (is_valid: bool, status_msg: str, remote_peers: List[str])

    Rules:
    - Each URL must be valid HTTP/HTTPS with host and port.
    - At least one remote peer (excluding local node URL) must be configured.
    - Missing or self-only peer list is marked invalid and prevents uncoordinated promotion.
    """
    clean_local = local_node_url.rstrip("/").lower()
    remote_peers = []

    for raw_url in candidate_urls:
        u = str(raw_url).strip().rstrip("/")
        if not u:
            continue
        try:
            parsed = urllib.parse.urlparse(u)
            if parsed.scheme not in ("http", "https") or not parsed.netloc:
                return False, f"invalid_url: '{u}' is not a valid HTTP/HTTPS URL", []
        except Exception as e:
            return False, f"invalid_url: Failed to parse '{u}': {e}", []

        if u.lower() != clean_local and not is_local_url(u, local_node_url):
            if u not in remote_peers:
                remote_peers.append(u)

    if not remote_peers:
        return False, "missing_peers: No remote controller peer URLs configured in candidate_urls", []

    return True, "valid", remote_peers


DEFAULT_CLUSTER_VOTERS: Dict[str, Dict[str, Any]] = {
    "server-5387a86bf36116b1": {
        "node_id": "server-5387a86bf36116b1",
        "name": "Vivo Y31",
        "url": "http://100.85.108.5:8000",
        "votes": 1,
        "role": "voter"
    },
    "server-95bad5ff01424d4c8d184330d6d2e394": {
        "node_id": "server-95bad5ff01424d4c8d184330d6d2e394",
        "name": "Realme 5 Pro",
        "url": "http://100.73.52.72:8000",
        "votes": 1,
        "role": "voter"
    },
    "server-v2334-a531": {
        "node_id": "server-v2334-a531",
        "name": "Vivo V2334",
        "url": "http://100.113.234.61:8000",
        "votes": 1,
        "role": "voter"
    },
    "server-win-c03532e6881c": {
        "node_id": "server-win-c03532e6881c",
        "name": "Aki",
        "url": "http://100.120.251.42:8000",
        "votes": 1,
        "role": "voter"
    }
}

