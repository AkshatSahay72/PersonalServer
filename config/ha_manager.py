#!/usr/bin/env python3
"""
PersonalServer High Availability (HA) & Master Failover Subsystem
================================================================
Provides distributed leader lease tracking, automatic master failure detection,
state synchronization, deterministic election / promotion, split-brain immunity,
and seamless worker / client redirection.
"""

import os
import sys
import json
import time
import shutil
import socket
import secrets
import threading
import urllib.request
import urllib.error
import urllib.parse
from datetime import datetime, timezone
from pathlib import Path
from typing import Dict, Any, List, Optional, Tuple, Callable

BASE_DIR = Path(__file__).resolve().parent.parent
if str(BASE_DIR) not in sys.path:
    sys.path.insert(0, str(BASE_DIR))

from config.platform_config import get_controller_paths, normalize_path
from config.structured_logger import controller_logger


from config.ha import (
    DEFAULT_CLUSTER_VOTERS,
    HAFailureMode,
    HAState,
    LeaderLease,
    ConsensusMixin,
    ReplicationMixin,
    MonitorMixin,
    is_local_url,
    reload_cloudflared_process,
    resolve_controller_node_id,
    validate_peer_configuration,
)
from config.ha.models import get_current_iso_timestamp


class HAManager(ConsensusMixin, ReplicationMixin, MonitorMixin):
    """
    Cluster High Availability & Leader Election Manager.
    Coordinates active leadership, standby state replication, heartbeat monitoring,
    and automatic failover via modular OOP mixins.
    """

    def __init__(
        self,
        node_id: Optional[str] = None,
        node_url: Optional[str] = None,
        candidate_urls: Optional[List[str]] = None,
        role: str = "auto",
        lease_duration_sec: float = 120.0,
        heartbeat_interval_sec: float = 10.0,
        check_interval_sec: float = 5.0,
        paths=None,
        auth_token: Optional[str] = None,
        on_promotion_callback: Optional[Callable[[], None]] = None,
        on_demotion_callback: Optional[Callable[[], None]] = None,
        partition_safe: Optional[bool] = None,
        peer_probe_ports: Optional[List[int]] = None,
        auto_promotion_enabled: Optional[bool] = None
    ):
        self._lock = threading.RLock()
        self.paths = paths or get_controller_paths()
        self.lease_file = getattr(self.paths, "leader_lease_file", self.paths.data_dir / "leader_lease.json")
        self.voters_file = getattr(self.paths, "voters_file", self.paths.data_dir / "voters.json")
        self.election_state_file = getattr(self.paths, "ha_election_state_file", self.paths.data_dir / "ha_election_state.json")
        self.voted_for: Optional[str] = None

        self.node_id = resolve_controller_node_id(node_id=node_id, paths=self.paths)

        # Load node.conf configuration
        node_conf = getattr(self.paths, "config_dir", BASE_DIR / "config") / "node.conf"
        conf_data: Dict[str, str] = {}
        if node_conf.exists():
            try:
                with open(node_conf, "r", encoding="utf-8") as f:
                    for line in f:
                        line = line.strip()
                        if "=" in line and not line.startswith("#"):
                            k, v = line.split("=", 1)
                            conf_data[k.strip()] = v.strip().strip('"').strip("'")
            except Exception:
                pass

        if not node_url:
            conf_node_url = os.environ.get("PERSONALSERVER_NODE_URL") or conf_data.get("PERSONALSERVER_NODE_URL")
            node_url = conf_node_url or "http://127.0.0.1:8000"
        self.node_url = str(node_url).rstrip("/")
        
        # Load candidate URLs from args or environment or node.conf
        env_candidates = os.environ.get("PERSONALSERVER_CONTROLLER_URLS", "") or conf_data.get("PERSONALSERVER_CONTROLLER_URLS", "")
        if not env_candidates and conf_data.get("CONTROLLER_URL"):
            env_candidates = conf_data.get("CONTROLLER_URL", "")

        parsed_candidates = [u.strip().rstrip("/") for u in env_candidates.split(",") if u.strip()]
        self.candidate_urls: List[str] = list(candidate_urls or parsed_candidates or [self.node_url])
        if self.node_url not in self.candidate_urls:
            self.candidate_urls.append(self.node_url)

        # Ensure candidate_urls includes voting members only if not explicitly overridden by caller
        if candidate_urls is None:
            try:
                for vid, vdata in self.load_voting_members().items():
                    vurl = vdata.get("url")
                    if vurl and vurl not in self.candidate_urls:
                        self.candidate_urls.append(vurl)
            except Exception:
                pass

        # Validate peer configuration (Phase 3)
        self.peer_config_valid, self.peer_config_status, self.configured_peers = validate_peer_configuration(
            self.candidate_urls, self.node_url
        )

        env_role = os.environ.get("PERSONALSERVER_HA_ROLE") or conf_data.get("PERSONALSERVER_HA_ROLE")
        if role == "auto" and env_role:
            role = env_role
        self.configured_role = role.lower()  # "leader", "standby", or "auto"

        conf_lease_dur = os.environ.get("PERSONALSERVER_HA_LEASE_DURATION") or conf_data.get("PERSONALSERVER_HA_LEASE_DURATION")
        if conf_lease_dur:
            try:
                lease_duration_sec = float(conf_lease_dur)
            except ValueError:
                pass
        self.lease_duration_sec = float(lease_duration_sec)

        conf_hb_int = os.environ.get("PERSONALSERVER_HA_HEARTBEAT_INTERVAL") or conf_data.get("PERSONALSERVER_HA_HEARTBEAT_INTERVAL")
        if conf_hb_int:
            try:
                heartbeat_interval_sec = float(conf_hb_int)
            except ValueError:
                pass
        self.heartbeat_interval_sec = float(heartbeat_interval_sec)
        self.check_interval_sec = float(check_interval_sec)
        self.auth_token = auth_token
        if not self.auth_token:
            reg_file = getattr(self.paths, "runtime_dir", BASE_DIR / "runtime") / "registration.json"
            if reg_file.exists():
                try:
                    with open(reg_file, "r", encoding="utf-8") as f:
                        self.auth_token = json.load(f).get("auth_token")
                except Exception:
                    pass
            if not self.auth_token:
                et_file = getattr(self.paths, "enrollment_token_file", self.paths.secrets_dir / "enrollment.token")
                if et_file.exists():
                    try:
                        self.auth_token = et_file.read_text(encoding="utf-8").strip()
                    except Exception:
                        pass

        self.on_promotion_callback = on_promotion_callback
        self.on_demotion_callback = on_demotion_callback
        self._cached_cloudflared_token: Optional[str] = self._read_local_cloudflared_token()

        # Multi-signal failure detection & partition safety
        self.partition_safe = (
            str(os.environ.get("PERSONALSERVER_HA_PARTITION_SAFE", "1")).lower() in ("1", "true", "yes")
            if partition_safe is None else bool(partition_safe)
        )
        self.peer_probe_ports: List[int] = list(peer_probe_ports or [8080, 8088, 8022])
        self.last_failure_mode: str = HAFailureMode.UNKNOWN
        self.consecutive_partition_events: int = 0

        # Leadership authority model (Phase 4):
        # In a 2-node cluster without an external quorum witness, third-party lock service
        # (e.g. etcd, DynamoDB, Consul), or hardware fencing, isolated nodes cannot guarantee
        # exclusive lease ownership during partitions. To prevent dual-leader term collisions,
        # automatic uncoordinated promotion is disabled by default. Leadership transitions
        # must occur via controlled handover (POST /ha/handover) or explicit admin promotion.
        env_auto_promo = os.environ.get("PERSONALSERVER_HA_AUTO_PROMOTION")
        if auto_promotion_enabled is not None:
            self.auto_promotion_enabled: bool = bool(auto_promotion_enabled)
        elif env_auto_promo is not None:
            self.auto_promotion_enabled: bool = str(env_auto_promo).lower() in ("1", "true", "yes")
        else:
            # Enable autonomous sole-survivor / all-reachable failover only when peers are validly configured
            self.auto_promotion_enabled: bool = bool(self.peer_config_valid)
        self.authority_mechanism: str = "cooperative_lease_no_external_grant"

        # Concurrency & freshness guards (Phase 2):
        self._eval_in_progress: bool = False
        self._eval_seq: int = 0

        # State fields
        self.state: str = HAState.STANDBY if self.configured_role in ("standby", "auto") else HAState.LEADER
        self.current_lease: LeaderLease = LeaderLease.load_from_file(self.lease_file)
        self.state_version: int = self.current_lease.state_version
        self._load_election_state()
        self.missed_checks: int = 0
        self.max_missed_checks: int = 10
        self.standby_nodes: Dict[str, Dict[str, Any]] = {}
        self.last_sync_timestamp: Optional[str] = None

        # Leader management & failover preferences
        self.cluster_mode: str = str(os.environ.get("PERSONALSERVER_HA_MODE", "automatic")).lower()
        self.preferred_leader_id: Optional[str] = os.environ.get("PERSONALSERVER_PREFERRED_LEADER")
        self.last_transition: Dict[str, Any] = {
            "timestamp": get_current_iso_timestamp(),
            "reason": "Cluster initialization",
            "from_node": None,
            "to_node": self.node_id if self.is_leader else None,
            "term": self.current_term
        }

        # Background thread control
        self._consecutive_higher_merit_checks: int = 0
        self._higher_merit_candidate: Optional[str] = None
        self.performance_score: float = 0.0
        self._monitor_thread: Optional[threading.Thread] = None
        self._stop_event = threading.Event()
        self._is_running = False

    @property
    def is_leader(self) -> bool:
        with self._lock:
            return self.state == HAState.LEADER

    @property
    def is_standby(self) -> bool:
        with self._lock:
            return self.state == HAState.STANDBY

    @property
    def current_term(self) -> int:
        with self._lock:
            return self.current_lease.term

    @property
    def current_leader_id(self) -> str:
        with self._lock:
            return self.current_lease.leader_id

    @property
    def current_leader_url(self) -> str:
        with self._lock:
            return self.current_lease.leader_url


    def initialize(self):
        """Initializes HA state, discovering active leader or claiming initial lease."""
        with self._lock:
            # Check existing on-disk lease
            disk_lease = LeaderLease.load_from_file(self.lease_file)
            now = time.time()
            role = self.configured_role

            if role == "leader":
                # Forced primary leader
                new_term = max(1, disk_lease.term + (1 if disk_lease.leader_id and disk_lease.leader_id != self.node_id else 0))
                self.current_lease = LeaderLease(
                    term=new_term,
                    leader_id=self.node_id,
                    leader_url=self.node_url,
                    lease_expires_at=now + self.lease_duration_sec,
                    state_version=max(self.state_version, disk_lease.state_version)
                )
                self.state = HAState.LEADER
                self.current_lease.save_to_file(self.lease_file)
                controller_logger.info("HA_INIT", "HAManager initialized as forced LEADER (Term %d)", new_term)
                return

            if role == "standby":
                self.state = HAState.STANDBY
                self.current_lease = disk_lease
                controller_logger.info("HA_INIT", "HAManager initialized as STANDBY")
                return

            # Role == "auto": snapshot parameters needed for probe outside lock
            peer_valid = self.peer_config_valid
            peer_status = self.peer_config_status
            candidates = list(self.candidate_urls)
            local_url = self.node_url

        # Network discovery OUTSIDE the lock (Phase 2 & Phase 3)
        if not peer_valid:
            controller_logger.warning(
                "HA_INIT",
                "Peer configuration invalid (%s). Cannot claim leadership automatically; holding STANDBY.",
                peer_status
            )
            with self._lock:
                self.state = HAState.STANDBY
                self.current_lease = disk_lease
            return

        active_url, leader_info = find_active_leader(candidates, exclude_url=local_url)

        # Reacquire lock and apply discovery result atomically
        with self._lock:
            now = time.time()
            if active_url and leader_info:
                # Standby behind discovered leader
                self.state = HAState.STANDBY
                self.current_lease = LeaderLease(
                    term=leader_info.get("term", disk_lease.term),
                    leader_id=leader_info.get("leader_id", ""),
                    leader_url=active_url,
                    lease_expires_at=now + leader_info.get("time_remaining_sec", self.lease_duration_sec),
                    state_version=leader_info.get("state_version", disk_lease.state_version)
                )
                self.current_lease.save_to_file(self.lease_file)
                controller_logger.info("HA_INIT", "HAManager discovered active leader at %s. Running as STANDBY.", active_url)
            else:
                # No active leader found on network: check if local disk lease was valid for self
                if disk_lease.is_valid() and disk_lease.leader_id == self.node_id:
                    self.state = HAState.LEADER
                    self.current_lease = disk_lease
                    self.state_version = max(self.state_version, disk_lease.state_version)
                    controller_logger.info(
                        "HA_INIT",
                        "No remote leader found. Resumed existing active LEADER lease from disk (Term %d, Version %d).",
                        self.current_lease.term, self.state_version
                    )
                elif self.auto_promotion_enabled or (disk_lease.leader_id == self.node_id and self.configured_role in ("leader", "auto")):
                    new_term = max(1, disk_lease.term + (1 if disk_lease.leader_id != self.node_id else 0))
                    self.state = HAState.LEADER
                    self.current_lease = LeaderLease(
                        term=new_term,
                        leader_id=self.node_id,
                        leader_url=self.node_url,
                        lease_expires_at=now + self.lease_duration_sec,
                        state_version=max(self.state_version, disk_lease.state_version)
                    )
                    self.current_lease.save_to_file(self.lease_file)
                    controller_logger.info("HA_INIT", "No remote leader found. Prior leader was self or auto-promotion enabled: elected self as LEADER (Term %d).", new_term)
                else:
                    self.state = HAState.STANDBY
                    self.current_lease = disk_lease
                    controller_logger.warning(
                        "HA_INIT",
                        "No remote leader discovered and auto_promotion_enabled is False. "
                        "Unreachable peer is not proof of death. Holding STANDBY until cooperative handover or authoritative grant."
                    )

    def bump_state_version(self) -> int:
        """Increments state version when cluster databases change."""
        with self._lock:
            self.state_version += 1
            if self.state == HAState.LEADER:
                self.current_lease.state_version = self.state_version
                self.current_lease.save_to_file(self.lease_file)
                self._broadcast_state_replication_async()
            return self.state_version

    def renew_lease(self) -> bool:
        """Renews leadership lease if currently LEADER."""
        with self._lock:
            if self.state != HAState.LEADER:
                return False
            now = time.time()
            self.current_lease.lease_expires_at = now + self.lease_duration_sec
            self.current_lease.last_renewed_at = get_current_iso_timestamp()
            self.current_lease.state_version = self.state_version
            self.current_lease.save_to_file(self.lease_file)
            return True



def find_active_leader(
    candidate_urls: List[str],
    timeout: float = 2.0,
    exclude_url: Optional[str] = None
) -> Tuple[Optional[str], Optional[Dict[str, Any]]]:
    """
    Probes candidate URLs to find the active cluster LEADER.
    Returns (leader_url, status_dict) or (None, None).
    """
    ha_responded = set()
    referred_leaders = []
    for raw_url in candidate_urls:
        url = raw_url.rstrip("/")
        if (exclude_url and url == exclude_url.rstrip("/")) or is_local_url(url, exclude_url):
            continue

        endpoint = f"{url}/ha/status"
        req = urllib.request.Request(endpoint, headers={"User-Agent": "PersonalServer-HAFinder/1.0"})
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                if resp.status == 200:
                    ha_responded.add(url)
                    data = json.loads(resp.read().decode("utf-8"))
                    if data.get("role") == HAState.LEADER and data.get("lease_valid", True):
                        return url, data
                    ref = (data.get("leader_url") or "").rstrip("/")
                    if ref and ref not in ha_responded and data.get("leader_online", True):
                        referred_leaders.append(ref)
        except urllib.error.HTTPError as e:
            if e.code != 404:
                ha_responded.add(url)
        except Exception:
            # Connection refused, timeout, or unreachable: mark so we don't redundantly probe /health
            ha_responded.add(url)

    # Probe any active leader referred by a reachable standby/peer
    for ref_url in referred_leaders:
        if (exclude_url and ref_url == exclude_url.rstrip("/")) or is_local_url(ref_url, exclude_url):
            continue
        try:
            req = urllib.request.Request(f"{ref_url}/ha/status", headers={"User-Agent": "PersonalServer-HAFinder/1.0"})
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                if resp.status == 200:
                    data = json.loads(resp.read().decode("utf-8"))
                    if data.get("role") == HAState.LEADER and data.get("lease_valid", True):
                        return ref_url, data
        except Exception:
            pass

    # Fallback: check /health ONLY on candidates whose /ha/status did not answer (legacy non-HA controller).
    # Never promote a controller whose /ha/status explicitly reported STANDBY/non-leader.
    for raw_url in candidate_urls:
        url = raw_url.rstrip("/")
        if (exclude_url and url == exclude_url.rstrip("/")) or is_local_url(url, exclude_url) or url in ha_responded:
            continue
        try:
            req = urllib.request.Request(f"{url}/health", headers={"User-Agent": "PersonalServer-HAFinder/1.0"})
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                if resp.status == 200:
                    data = json.loads(resp.read().decode("utf-8"))
                    if data.get("status") == "online":
                        return url, {"role": "leader", "leader_url": url, "term": 1, "state_version": 1}
        except Exception:
            pass

    return None, None
