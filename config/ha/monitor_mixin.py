"""
PersonalServer HA Failover Monitor & Handover Mixin
===================================================
Monitors leader liveness, diagnoses partition vs. process death, executes
cooperative handovers, and produces ``/ha/status`` diagnostics.
"""

import json
import os
import secrets
import socket
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Dict, List, Optional, Tuple

from config.ha.models import (
    HAFailureMode,
    HAState,
    LeaderLease,
    get_current_iso_timestamp,
    is_local_url,
    reload_cloudflared_process,
)

def _find_active_leader(*args, **kwargs):
    from config.ha_manager import find_active_leader
    return find_active_leader(*args, **kwargs)
from config.structured_logger import controller_logger


class MonitorMixin:
    """OOP mixin for leader health probing, failover evaluation, and handover."""

    def probe_host_connectivity(self, target_url: str, timeout: float = 1.5) -> bool:
        """
        Probes whether the host device of target_url is reachable on any secondary
        service port (Node API: 8080, Router: 8088, SSH: 8022, etc.).
        Returns True if host/network is alive, False if network is partitioned or host down.
        """
        try:
            parsed = urllib.parse.urlparse(target_url)
            host = parsed.hostname
            if not host:
                return False
            # Loopback is always reachable locally
            if host in ("127.0.0.1", "localhost", "::1"):
                return True

            for port in self.peer_probe_ports:
                try:
                    s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
                    s.settimeout(timeout)
                    err = s.connect_ex((host, port))
                    s.close()
                    # 0 = Connected; 111 (Linux ECONNREFUSED) / 10061 (Windows WSAECONNREFUSED)
                    # Connection refused means the OS kernel on the destination device actively answered with RST!
                    # That is definitive proof that Tailscale and the remote host device are alive!
                    if err in (0, 111, 10061):
                        return True
                except (ConnectionRefusedError, socket.error):
                    return True
                except Exception:
                    continue
        except Exception:
            pass
        return False

    def probe_peer_leader(
        self,
        leader_url: Optional[str],
        candidate_urls: List[str],
        local_node_url: str,
        timeout: Optional[float] = None
    ) -> Tuple[bool, str, Optional[Dict[str, Any]], Optional[str]]:
        """
        Executes network I/O to probe the leader OUTSIDE the lock.
        Returns: (is_alive: bool, failure_mode: str, status_data: Optional[dict], resolved_leader_url: Optional[str])
        """
        resolved_url = leader_url
        if not resolved_url or resolved_url == local_node_url or is_local_url(resolved_url, local_node_url):
            discovered_url, leader_info = _find_active_leader(candidate_urls, exclude_url=local_node_url)
            if discovered_url:
                resolved_url = discovered_url
            else:
                return False, HAFailureMode.UNKNOWN, None, None

        url = f"{resolved_url}/ha/status"
        req = urllib.request.Request(url, headers={"User-Agent": "PersonalServer-HAManager/1.0"})
        probe_timeout = timeout if timeout is not None else min(2.5, max(0.4, self.check_interval_sec * 2.0))

        try:
            with urllib.request.urlopen(req, timeout=probe_timeout) as resp:
                if resp.status == 200:
                    data = json.loads(resp.read().decode("utf-8"))
                    remote_role = data.get("role", "")
                    if remote_role == HAState.LEADER:
                        return True, HAFailureMode.HEALTHY, data, resolved_url
                    else:
                        return False, HAFailureMode.API_ERROR, data, resolved_url
        except urllib.error.HTTPError as e:
            if e.code in (500, 502, 503, 504):
                return False, HAFailureMode.API_ERROR, None, resolved_url
        except Exception:
            pass

        # Controller did not answer /ha/status. Test host liveness on peer ports to differentiate
        # Process Dead vs Network Partition.
        is_host_alive = self.probe_host_connectivity(resolved_url)
        if is_host_alive:
            return False, HAFailureMode.PROCESS_DEAD, None, resolved_url
        else:
            return False, HAFailureMode.NETWORK_PARTITION, None, resolved_url

    def check_remote_leader(self) -> Tuple[bool, str]:
        """
        Pings current leader /ha/status (and fallback /health) without holding lock during I/O.
        Returns (is_alive, failure_mode).
        """
        with self._lock:
            leader_url = self.current_leader_url
            candidates = list(self.candidate_urls)
            local_url = self.node_url
            snapshot_version = self.state_version

        alive, mode, data, resolved_url = self.probe_peer_leader(
            leader_url=leader_url,
            candidate_urls=candidates,
            local_node_url=local_url
        )

        sync_payload = None
        if alive and data and resolved_url:
            if data.get("state_version", 0) > snapshot_version:
                sync_payload = self._fetch_sync_snapshot_unlocked(resolved_url)

        with self._lock:
            if resolved_url:
                self.current_lease.leader_url = resolved_url
            if alive:
                if data:
                    self.current_lease.lease_expires_at = time.time() + data.get("lease_remaining_sec", self.lease_duration_sec)
                    if data.get("leader_id"):
                        self.current_lease.leader_id = data["leader_id"]
                        if data["leader_id"] != self.node_id and self.state == HAState.LEADER:
                            self.state = HAState.STANDBY
                            if self.on_demotion_callback:
                                try:
                                    self.on_demotion_callback()
                                except Exception as e:
                                    controller_logger.error("HA_CALLBACK_ERROR", "Error in on_demotion_callback: %s", e)
                    if data.get("term"):
                        self.current_lease.term = data["term"]
                    self.current_lease.save_to_file(self.lease_file)
                self.missed_checks = 0
                self.consecutive_partition_events = 0
                if sync_payload and resolved_url:
                    self._apply_sync_snapshot_locked(sync_payload, resolved_url)
            return alive, mode

    def trigger_failover_evaluation(self):
        """Called periodically by monitor loop. Triggers failover if leader is dead."""
        # 1. Snapshot state and verify not overlapping under lock
        with self._lock:
            if self._eval_in_progress:
                return
            self._eval_in_progress = True
            self._eval_seq += 1
            eval_seq = self._eval_seq

            if self.state == HAState.LEADER:
                # Check if current lease has expired without renewal (self-fencing)
                # 5-second grace window to absorb system load and lock contention
                if not self.current_lease.is_valid(grace_sec=5.0):
                    controller_logger.warning(
                        "HA_FENCED",
                        "Leader lease expired for %s (Term %d). Self-fencing local controller to prevent split-brain.",
                        self.node_id, self.current_term
                    )
                    self.state = HAState.FENCED
                    if self.on_demotion_callback:
                        try:
                            self.on_demotion_callback()
                        except Exception as e:
                            controller_logger.error("HA_CALLBACK_ERROR", "Error in on_demotion_callback: %s", e)
                    self._eval_in_progress = False
                    return

                snapshot_term = self.current_term
                candidates = list(self.candidate_urls)
                local_url = self.node_url

            elif self.state not in (HAState.STANDBY, HAState.FENCED):
                self._eval_in_progress = False
                return
            else:
                snapshot_term = self.current_term
                snapshot_state = self.state
                snapshot_leader_id = self.current_leader_id
                snapshot_leader_url = self.current_leader_url
                snapshot_version = self.state_version
                candidates = list(self.candidate_urls)
                local_url = self.node_url

        # Check if local node is leader and should check for higher term split-brain (e.g. partition healing)
        if self.is_leader:
            discovered_url, leader_info = _find_active_leader(candidates, exclude_url=local_url)
            if discovered_url and leader_info and (leader_info.get("term", 0) > snapshot_term or (leader_info.get("leader_id") and leader_info.get("leader_id") != self.node_id)):
                remote_term = leader_info.get("term", snapshot_term)
                remote_id = leader_info.get("leader_id", "")
                controller_logger.warning(
                    "HA_DEMOTION",
                    "Discovered active leader %s with term %d (local term %d). Demoting to STANDBY.",
                    remote_id, remote_term, snapshot_term
                )
                self.step_down(remote_term, remote_id, discovered_url)
                self._eval_in_progress = False
                return

            # Check cooperative handover in auto mode if another node has higher merit for >= 3 consecutive checks
            if self.cluster_mode in ("auto", "automatic"):
                try:
                    from controller.stores import load_nodes_db
                    from controller.leader_ranking import rank_leader_candidates
                    ndb = load_nodes_db(paths=self.paths)
                    current_node_data = ndb.get("nodes", {}).get(self.node_id, {})
                    from controller.leader_ranking import calculate_node_performance_score
                    self.performance_score = calculate_node_performance_score(current_node_data)
                    ranked = rank_leader_candidates(ndb.get("nodes", {}), current_leader_id=self.node_id)
                    if ranked and ranked[0][0] != self.node_id and ranked[0][1] > (self.performance_score + 15.0):
                        top_id = ranked[0][0]
                        if getattr(self, "_higher_merit_candidate", None) == top_id:
                            self._consecutive_higher_merit_checks += 1
                        else:
                            self._higher_merit_candidate = top_id
                            self._consecutive_higher_merit_checks = 1

                        if self._consecutive_higher_merit_checks >= 3:
                            controller_logger.info(
                                "HA_COOPERATIVE_HANDOVER",
                                "Node %s has higher merit score (%.1f > %.1f) for %d consecutive checks. Initiating handover.",
                                top_id, ranked[0][1], self.performance_score, self._consecutive_higher_merit_checks
                            )
                            self._consecutive_higher_merit_checks = 0
                            self.controlled_handover(top_id)
                    else:
                        self._consecutive_higher_merit_checks = 0
                except Exception:
                    pass

            with self._lock:
                if self.state == HAState.LEADER:
                    self.renew_lease()
                    curr_token = self._read_local_cloudflared_token()
                    if curr_token and curr_token != self._cached_cloudflared_token:
                        controller_logger.info("HA_TOKEN_CHANGE", "Cloudflare token modified on disk. Propagating to cluster.")
                        self._cached_cloudflared_token = curr_token
                        self.state_version += 1
                        self._broadcast_state_replication_async()
                self._eval_in_progress = False
                return

        # 2. Network probe OUTSIDE the lock (Phase 2)
        try:
            # Check remote leader using check_remote_leader if patched or fallback to probe_peer_leader
            alive, failure_mode = self.check_remote_leader()
            status_data, resolved_url = None, None

            sync_payload = None
            if alive and status_data and resolved_url:
                if status_data.get("state_version", 0) > snapshot_version:
                    sync_payload = self._fetch_sync_snapshot_unlocked(resolved_url)

            # 3. Reacquire lock and verify freshness before applying results
            with self._lock:
                # Overlapping / out-of-order evaluation check
                if eval_seq != self._eval_seq:
                    controller_logger.info(
                        "HA_EVAL_DISCARD",
                        "Discarding stale evaluation result (seq %d != active seq %d)",
                        eval_seq, self._eval_seq
                    )
                    return

                # Term change check
                if self.current_term != snapshot_term:
                    controller_logger.info(
                        "HA_EVAL_DISCARD",
                        "Discarding stale evaluation result: term changed (%d -> %d)",
                        snapshot_term, self.current_term
                    )
                    return

                # State change check
                if self.state != snapshot_state:
                    controller_logger.info(
                        "HA_EVAL_DISCARD",
                        "Discarding stale evaluation result: state changed (%s -> %s)",
                        snapshot_state, self.state
                    )
                    return

                # Peer identity change check
                if snapshot_leader_id and self.current_leader_id != snapshot_leader_id:
                    controller_logger.info(
                        "HA_EVAL_DISCARD",
                        "Discarding stale evaluation result: leader_id changed (%s -> %s)",
                        snapshot_leader_id, self.current_leader_id
                    )
                    return

                self.last_failure_mode = failure_mode

                if alive:
                    self.missed_checks = 0
                    self.consecutive_partition_events = 0
                    if resolved_url:
                        self.current_lease.leader_url = resolved_url
                    if status_data:
                        self.current_lease.lease_expires_at = time.time() + status_data.get("lease_remaining_sec", self.lease_duration_sec)
                        if status_data.get("leader_id"):
                            self.current_lease.leader_id = status_data["leader_id"]
                        if status_data.get("term"):
                            self.current_lease.term = status_data["term"]
                        self.current_lease.save_to_file(self.lease_file)
                    if self.state == HAState.FENCED:
                        self.state = HAState.STANDBY
                    if sync_payload and resolved_url:
                        self._apply_sync_snapshot_locked(sync_payload, resolved_url)
                    return

                # Leader is NOT alive
                self.missed_checks += 1
                lease_expired = not self.current_lease.is_valid()

                if failure_mode == HAFailureMode.NETWORK_PARTITION:
                    self.consecutive_partition_events += 1
                    # In a 3-voter cluster with quorum, if the leader is partitioned/dead and lease is expired or checks missed,
                    # initiate quorum election. The isolated minority will fail quorum (1 < 2), while the majority will achieve quorum!
                    if (self.voters_file.exists() or len(self.load_voting_members()) >= 3) and (lease_expired or self.missed_checks >= self.max_missed_checks):
                        controller_logger.warning(
                            "HA_PARTITION_QUORUM",
                            "Leader unreachable for %d checks (lease expired: %s). Initiating quorum election!",
                            self.missed_checks, lease_expired
                        )
                        self.campaign_for_leadership(reason="Leader partitioned or lease expired")
                        return

                    controller_logger.warning(
                        "HA_PARTITION",
                        "Suspected network/Tailscale partition to leader %s (consecutive: %d). Holding STANDBY to prevent split-brain.",
                        snapshot_leader_url, self.consecutive_partition_events
                    )
                    return

                # Process dead, API error, or unknown failure:
                if self.missed_checks >= self.max_missed_checks or lease_expired:
                    if self.voters_file.exists() or len(self.load_voting_members()) >= 3:
                        controller_logger.warning(
                            "HA_FAILOVER_QUORUM",
                            "Leader failure detected (%s, missed checks: %d). Initiating quorum election!",
                            failure_mode, self.missed_checks
                        )
                        self.campaign_for_leadership(reason=f"Leader failure detected ({failure_mode})")
                    elif not self.auto_promotion_enabled:
                        controller_logger.warning(
                            "HA_NO_AUTO_PROMOTION",
                            "Remote leader failure detected (%s, missed checks: %d), but auto_promotion_enabled=False. "
                            "Unreachable peer is not proof of death, and no distributed authoritative grant exists. Holding STANDBY.",
                            failure_mode, self.missed_checks
                        )
                        return
                    elif not self.peer_config_valid:
                        controller_logger.warning(
                            "HA_FAILOVER_BLOCKED",
                            "Peer configuration is invalid (%s). Cannot promote self; holding STANDBY.",
                            self.peer_config_status
                        )
                        return
                    elif failure_mode == HAFailureMode.PROCESS_DEAD:
                        controller_logger.warning(
                            "HA_FAILOVER",
                            "Leader controller process on %s is CONFIRMED DEAD (host alive, missed checks: %d). Promoting self!",
                            snapshot_leader_url, self.missed_checks
                        )
                        self.elect_self(reason=f"Leader process at {snapshot_leader_url} terminated")
                    elif failure_mode == HAFailureMode.API_ERROR:
                        controller_logger.warning(
                            "HA_FAILOVER",
                            "Leader at %s returned API errors. Promoting self!",
                            snapshot_leader_url
                        )
                        self.elect_self(reason=f"Leader API failure on {snapshot_leader_url}")
                    elif failure_mode == HAFailureMode.UNKNOWN and not self.partition_safe:
                        self.elect_self(reason=f"Leader unreachable (unknown failure)")
        finally:
            with self._lock:
                self._eval_in_progress = False

    def manual_failover(self, target_node_url: Optional[str] = None) -> Dict[str, Any]:
        """Manually transfers leadership or forces local election."""
        with self._lock:
            if target_node_url and target_node_url != self.node_url:
                # Step down and defer to target
                new_term = self.current_term + 1
                self.step_down(new_term, "target-leader", target_node_url)
                return {"status": "success", "action": "stepped_down", "target": target_node_url, "term": new_term}
            elif self.is_leader:
                # If target not specified, look for available synchronized standbys to transfer to
                if self.standby_nodes:
                    candidates = sorted(
                        self.standby_nodes.values(),
                        key=lambda s: (s.get("in_sync", False), s.get("state_version", 0)),
                        reverse=True
                    )
                    chosen_target = candidates[0].get("url")
                    if chosen_target and chosen_target != self.node_url:
                        new_term = self.current_term + 1
                        self.step_down(new_term, "target-leader", chosen_target)
                        return {
                            "status": "success",
                            "action": "stepped_down",
                            "target": chosen_target,
                            "term": new_term,
                            "standby_node_id": candidates[0].get("node_id")
                        }
                # No standbys to fail over to
                return {
                    "status": "failed",
                    "action": "no_standbys",
                    "error": "No standby controller nodes available in the cluster to transfer leadership to.",
                    "node_id": self.node_id,
                    "term": self.current_term
                }
            else:
                # Local promotion from STANDBY to LEADER
                self.elect_self(reason="Manual failover trigger")
                return {"status": "success", "action": "promoted_local", "node_id": self.node_id, "term": self.current_term}

    def controlled_handover(self, target_node_id: str, admin_token: Optional[str] = None) -> Dict[str, Any]:
        """
        Executes a controlled, atomic leadership handover to target_node_id.
        1. Validates target node eligibility and health in cluster database under lock.
        2. Probes target node reachability and calls /ha/promote OUTSIDE lock.
        3. Reacquires lock, verifies term/leadership freshness, and steps down local leader only upon confirmed promotion.
        4. Updates transition provenance.
        """
        # 1. Resolve and validate target node information OUTSIDE HA lock (never acquire DB_LOCK under self._lock)
        if not self.is_leader:
            return {
                "status": "failed",
                "error": f"Cannot execute handover: Local node '{self.node_id}' is not the active LEADER."
            }

        if target_node_id == self.node_id:
            return {
                "status": "failed",
                "error": f"Target node '{target_node_id}' is already the active LEADER."
            }

        from controller.stores import load_nodes_db
        nodes_db = load_nodes_db(paths=self.paths)
        target_entry = nodes_db.get("nodes", {}).get(target_node_id)
        if not target_entry:
            return {
                "status": "failed",
                "error": f"Target node '{target_node_id}' is not registered in the cluster."
            }

        from controller.leader_ranking import apply_default_leadership_metadata
        apply_default_leadership_metadata(target_node_id, target_entry)

        if not target_entry.get("leader_eligible", False):
            return {
                "status": "failed",
                "error": f"Target node '{target_node_id}' has leader_eligible=False and cannot assume leadership."
            }

        if str(target_entry.get("status", "")).upper() != "ONLINE":
            return {
                "status": "failed",
                "error": f"Target node '{target_node_id}' is not ONLINE (current status: {target_entry.get('status')})."
            }

        target_ip = target_entry.get("tailscale_ip") or target_entry.get("ip") or target_entry.get("host")
        if not target_ip:
            return {
                "status": "failed",
                "error": f"Target node '{target_node_id}' has no reachable IP or Tailscale address."
            }
        target_url = f"http://{target_ip}:8000"

        # 2. Acquire HA lock for state validation and transition preparation
        with self._lock:
            if not self.is_leader:
                return {
                    "status": "failed",
                    "error": f"Cannot execute handover: Local node '{self.node_id}' is not the active LEADER."
                }

            if target_node_id == self.node_id:
                return {
                    "status": "failed",
                    "error": f"Target node '{target_node_id}' is already the active LEADER."
                }

            # Snapshot term for promote
            snapshot_term = self.current_term
            new_term = snapshot_term + 1
            token = admin_token or self.auth_token

        # 3. Call target /ha/promote OUTSIDE self._lock (Phase 2)
        payload = json.dumps({
            "reason": f"Controlled handover from {self.node_id}",
            "term": new_term
        }).encode("utf-8")

        req = urllib.request.Request(
            f"{target_url}/ha/promote",
            data=payload,
            headers={
                "Content-Type": "application/json",
                "Authorization": f"Bearer {token}" if token else "",
                "User-Agent": "PersonalServer-Handover/1.0"
            },
            method="POST"
        )

        try:
            with urllib.request.urlopen(req, timeout=4.0) as resp:
                if resp.status != 200:
                    return {
                        "status": "failed",
                        "error": f"Target node returned HTTP {resp.status} during promotion request."
                    }
                promo_data = json.loads(resp.read().decode("utf-8"))
        except Exception as e:
            return {
                "status": "failed",
                "error": f"Failed to promote target node at {target_url}: {e}"
            }

        # 4. Confirmed promotion: reacquire lock and step down local node
        with self._lock:
            # Check term freshness
            if self.current_term != snapshot_term or self.state != HAState.LEADER:
                return {
                    "status": "failed",
                    "error": "Cluster state or leadership term changed during handover promotion."
                }

            self.step_down(new_term, target_node_id, target_url)
            self.last_transition = {
                "timestamp": get_current_iso_timestamp(),
                "reason": f"Controlled handover to {target_node_id}",
                "from_node": self.node_id,
                "to_node": target_node_id,
                "term": new_term
            }
            return {
                "status": "success",
                "action": "handover_completed",
                "from_node": self.node_id,
                "to_node": target_node_id,
                "target_url": target_url,
                "term": new_term,
                "promotion_response": promo_data
            }

    def start_monitor(self):
        """Starts background monitor and lease renewal thread."""
        with self._lock:
            if self._is_running:
                return
            self._is_running = True
            self._stop_event.clear()
            self._monitor_thread = threading.Thread(target=self._monitor_loop, daemon=True, name="HAMonitorThread")
            self._monitor_thread.start()

    def stop_monitor(self):
        """Stops background monitor thread cleanly."""
        with self._lock:
            if not self._is_running:
                return
            self._is_running = False
            self._stop_event.set()
        if self._monitor_thread and self._monitor_thread.is_alive():
            self._monitor_thread.join(timeout=2.0)

    def _monitor_loop(self):
        """Background thread executing periodic heartbeat and failover evaluation."""
        while not self._stop_event.is_set():
            try:
                self.trigger_failover_evaluation()
            except Exception as e:
                controller_logger.error("HA_ERROR", "Error in HA monitor loop: %s", e)

            # Sleep interval depends on role; add randomized jitter for standbys to prevent election split votes
            if self.is_leader:
                interval = self.heartbeat_interval_sec
            else:
                jitter = secrets.randbelow(1500) / 1000.0  # 0 to 1.5s randomized jitter
                interval = self.check_interval_sec + jitter
            self._stop_event.wait(timeout=interval)

    def resolve_leader_name(self, leader_id: Optional[str], nodes: Optional[Dict[str, Any]] = None) -> Tuple[str, bool, bool]:
        """
        Resolves leader_id against the cluster node database.
        Returns (display_name, is_online, is_registered).
        """
        if not leader_id or str(leader_id).strip() in ("None", "unknown", "-", ""):
            return ("None", False, False)

        target_id = str(leader_id).strip()
        nodes_dict = nodes
        if nodes_dict is None:
            nodes_file = getattr(self.paths, "nodes_file", self.paths.data_dir / "nodes.json")
            if nodes_file.exists():
                try:
                    with open(nodes_file, "r", encoding="utf-8") as f:
                        db = json.load(f)
                        nodes_dict = db.get("nodes", {})
                except Exception:
                    pass
        if nodes_dict:
            node = nodes_dict.get(target_id)
            if not node:
                for nid, n in nodes_dict.items():
                    if n.get("name") == target_id or n.get("hostname") == target_id:
                        node = n
                        target_id = nid
                        break
            if node:
                name = node.get("name") or node.get("hostname") or target_id
                status = (node.get("status") or "").upper()
                is_online = (status == "ONLINE")
                return (name, is_online, True)
        return (target_id, False, False)

    def get_status_dict(self) -> Dict[str, Any]:
        """Returns structured HA status dictionary for HTTP endpoints and Web UI."""
        # 1. Read node database snapshot BEFORE acquiring self._lock (never acquire DB_LOCK under self._lock)
        nodes = {}
        try:
            from controller.stores import load_nodes_db
            nodes_db = load_nodes_db(paths=self.paths)
            if isinstance(nodes_db, dict):
                nodes = nodes_db.get("nodes", {})
        except Exception:
            pass

        # 2. Acquire self._lock ONLY for snapshotting local HA state
        with self._lock:
            role = self.state
            node_id = self.node_id
            node_url = self.node_url
            leader_id = self.current_leader_id
            leader_url = self.current_leader_url
            current_term = self.current_term
            state_version = self.state_version
            lease_valid = self.current_lease.is_valid()
            lease_remaining_sec = round(self.current_lease.time_remaining_sec(), 1)
            missed_checks = self.missed_checks
            last_failure_mode = self.last_failure_mode
            partition_safe = self.partition_safe
            candidate_urls = list(self.candidate_urls)
            peer_config_valid = self.peer_config_valid
            peer_config_status = self.peer_config_status
            configured_peers = list(self.configured_peers)
            auto_promotion_enabled = self.auto_promotion_enabled
            authority_mechanism = self.authority_mechanism
            standbys_count = len(self.standby_nodes)
            standbys = list(self.standby_nodes.values())
            last_sync_timestamp = self.last_sync_timestamp
            cluster_mode = self.cluster_mode
            preferred_leader_id = self.preferred_leader_id
            last_transition = dict(self.last_transition) if self.last_transition else None

        # 3. Resolve leader display name and candidate rankings OUTSIDE all locks
        leader_name, leader_online, leader_registered = self.resolve_leader_name(leader_id, nodes=nodes)

        ranked = []
        try:
            from controller.leader_ranking import rank_leader_candidates
            ranked_items = rank_leader_candidates(
                nodes,
                current_leader_id=leader_id,
                preferred_leader_id=preferred_leader_id,
                mode=cluster_mode
            )
            for nid, score, n in ranked_items:
                ranked.append({
                    "node_id": nid,
                    "name": n.get("name") or nid,
                    "score": score,
                    "priority": n.get("priority", 50),
                    "leader_eligible": n.get("leader_eligible", True),
                    "preferred_leader": n.get("preferred_leader", False),
                    "status": n.get("status", "UNKNOWN"),
                    "worker_enabled": n.get("worker_enabled", True),
                    "build_worker_enabled": n.get("build_worker_enabled", False),
                })
        except Exception:
            pass

        return {
            "ha_enabled": True,
            "role": role,
            "node_id": node_id,
            "node_url": node_url,
            "leader_id": leader_id,
            "leader_name": leader_name,
            "leader_online": leader_online,
            "leader_registered": leader_registered,
            "leader_url": leader_url,
            "term": current_term,
            "state_version": state_version,
            "lease_valid": lease_valid,
            "lease_remaining_sec": lease_remaining_sec,
            "missed_checks": missed_checks,
            "last_failure_mode": last_failure_mode,
            "partition_safe": partition_safe,
            "candidate_urls": candidate_urls,
            "peer_config_valid": peer_config_valid,
            "peer_config_status": peer_config_status,
            "configured_peers": configured_peers,
            "auto_promotion_enabled": auto_promotion_enabled,
            "authority_mechanism": authority_mechanism,
            "quorum_size": self.quorum_size,
            "total_voters": len(self.load_voting_members()),
            "voters": list(self.load_voting_members().values()),
            "voted_for": self.voted_for,
            "consensus_model": "raft_majority_quorum",
            "split_brain_mitigation": "automatic_promotion_disabled" if not auto_promotion_enabled else "active_fencing",
            "standbys_count": standbys_count,
            "standbys": standbys,
            "last_sync_timestamp": last_sync_timestamp,
            "cluster_mode": cluster_mode,
            "preferred_leader_id": preferred_leader_id,
            "last_transition": last_transition,
            "ranked_candidates": ranked,
            "timestamp": get_current_iso_timestamp()
        }


