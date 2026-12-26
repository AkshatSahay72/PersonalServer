"""
PersonalServer HA Consensus & Election Mixin
============================================
Implements Raft-style RequestVote consensus, voter registry management,
quorum evaluation, sole-survivor promotion, and split-brain step-down.
"""

import json
import secrets
import time
import urllib.request
from pathlib import Path
from typing import Any, Dict, List, Optional

from config.ha.models import (
    BASE_DIR,
    DEFAULT_CLUSTER_VOTERS,
    HAState,
    LeaderLease,
    get_current_iso_timestamp,
    is_local_url,
)
from config.platform_config import get_controller_paths
from config.structured_logger import controller_logger


class ConsensusMixin:
    """OOP mixin managing Raft voter lists, elections, and leadership transitions."""

    def _load_election_state(self):
        """Loads term and voted_for from ha_election_state.json if available."""
        if hasattr(self, "election_state_file") and self.election_state_file.exists():
            try:
                with open(self.election_state_file, "r", encoding="utf-8") as f:
                    data = json.load(f)
                    self.voted_for = data.get("voted_for")
                    disk_term = data.get("term", 0)
                    if hasattr(self, "current_lease") and disk_term > self.current_lease.term:
                        self.current_lease.term = disk_term
            except Exception:
                pass

    def _record_election_event(self, event: str, term: int, from_node: Optional[str], to_node: Optional[str], reason: str) -> None:
        """Appends a bounded election history entry (max 50) to election_history.json."""
        try:
            from controller.stores.base import atomic_write_json_file
            data_dir = self.election_state_file.parent if hasattr(self, "election_state_file") else (BASE_DIR / "controller" / "data")
            hist_file = data_dir / "election_history.json"
            events = []
            if hist_file.exists():
                try:
                    raw = json.loads(hist_file.read_text(encoding="utf-8"))
                    if isinstance(raw, dict) and isinstance(raw.get("events"), list):
                        events = raw["events"]
                except Exception:
                    events = []
            events.append({
                "timestamp": get_current_iso_timestamp(),
                "event": event,
                "term": int(term or 0),
                "from_node": from_node or "",
                "to_node": to_node or "",
                "node_id": getattr(self, "node_id", ""),
                "reason": str(reason or ""),
            })
            events = events[-50:]
            atomic_write_json_file(hist_file, {"version": 1, "events": events})
        except Exception as e:
            controller_logger.warning("Failed to record election event: %s", e)

    def _save_election_state(self, term: int, voted_for: Optional[str]):
        """Persists term and voted_for to ha_election_state.json atomically."""
        if not hasattr(self, "election_state_file"):
            return
        try:
            from controller.stores.base import atomic_write_json_file
            payload = {
                "term": term,
                "voted_for": voted_for,
                "node_id": self.node_id,
                "updated_at": get_current_iso_timestamp()
            }
            atomic_write_json_file(self.election_state_file, payload)
        except Exception as e:
            controller_logger.warning("Failed to persist election state: %s", e)

    def load_voting_members(self) -> Dict[str, Dict[str, Any]]:
        """Loads the current voting member configuration."""
        if hasattr(self, "voters_file") and self.voters_file.exists():
            try:
                with open(self.voters_file, "r", encoding="utf-8") as f:
                    data = json.load(f)
                    return data.get("voters", {})
            except Exception:
                pass

        # If on production cluster nodes or node matches cluster voter, seed DEFAULT_CLUSTER_VOTERS
        if self.node_id in DEFAULT_CLUSTER_VOTERS:
            try:
                self.save_voting_members(DEFAULT_CLUSTER_VOTERS)
            except Exception:
                pass
            return dict(DEFAULT_CLUSTER_VOTERS)

        # Fallback for dynamic / test environments without voters.json:
        dynamic_voters = {
            self.node_id: {
                "node_id": self.node_id,
                "name": self.node_id,
                "url": self.node_url,
                "votes": 1,
                "role": "voter"
            }
        }
        for u in getattr(self, "candidate_urls", []):
            if not is_local_url(u, self.node_url):
                vid = f"voter-{abs(hash(u)) % 100000}"
                dynamic_voters[vid] = {
                    "node_id": vid,
                    "name": vid,
                    "url": u,
                    "votes": 1,
                    "role": "voter"
                }
        return dynamic_voters

    def save_voting_members(self, voters: Dict[str, Dict[str, Any]]) -> bool:
        """Atomically saves voting member configuration to voters.json."""
        if not hasattr(self, "voters_file"):
            return False
        try:
            from controller.stores.base import atomic_save_json
            payload = {
                "version": 1,
                "voters": voters,
                "count": len(voters),
                "updated_at": get_current_iso_timestamp()
            }
            backup_file = getattr(self.paths, "backup_voters_file", self.voters_file.with_suffix(".bak"))
            atomic_save_json(self.voters_file, backup_file, payload, bump_ha=False)
            return True
        except Exception as e:
            controller_logger.warning("Failed to save voting members to %s: %s", self.voters_file, e)
            return False

    def add_voting_member(self, node_id: str, url: str, name: Optional[str] = None) -> bool:
        """Adds or updates a voting member."""
        with self._lock:
            voters = self.load_voting_members()
            voters[node_id] = {
                "node_id": node_id,
                "name": name or node_id,
                "url": str(url).rstrip("/"),
                "votes": 1,
                "role": "voter",
                "added_at": get_current_iso_timestamp()
            }
            if url not in self.candidate_urls:
                self.candidate_urls.append(url)
            return self.save_voting_members(voters)

    def remove_voting_member(self, node_id: str) -> bool:
        """Removes a voting member."""
        with self._lock:
            voters = self.load_voting_members()
            if node_id in voters:
                del voters[node_id]
                return self.save_voting_members(voters)
            return False

    @property
    def quorum_size(self) -> int:
        """Returns the minimum number of votes required for leader election: floor(N/2) + 1."""
        voters = self.load_voting_members()
        n = len(voters)
        return max(1, (n // 2) + 1)

    @property
    def voting_members(self) -> List[Dict[str, Any]]:
        """Returns a list of all configured voting members."""
        return list(self.load_voting_members().values())

    def handle_vote_request(self, payload: Dict[str, Any]) -> Dict[str, Any]:
        """
        Raft RequestVote consensus protocol handler.
        Evaluates candidate term, freshness, and monotonic single-vote rule.
        """
        with self._lock:
            candidate_term = int(payload.get("term", 0))
            candidate_id = str(payload.get("candidate_id", ""))
            candidate_url = str(payload.get("candidate_url", ""))
            candidate_version = int(payload.get("last_state_version", 0))
            reason = payload.get("reason", "")

            # 1. Rule: Candidate term must be >= local term
            if candidate_term < self.current_term:
                controller_logger.info(
                    "HA_VOTE_REJECT",
                    "Rejected vote for %s: candidate term %d < local term %d",
                    candidate_id, candidate_term, self.current_term
                )
                return {
                    "term": self.current_term,
                    "vote_granted": False,
                    "reason": f"Candidate term {candidate_term} is older than local term {self.current_term}"
                }

            # 2. If candidate term > local term, adopt higher term and step down
            if candidate_term > self.current_term:
                controller_logger.info(
                    "HA_VOTE",
                    "Adopting newer election term %d from candidate %s (was %d)",
                    candidate_term, candidate_id, self.current_term
                )
                self.current_lease.term = candidate_term
                self.current_lease.save_to_file(self.lease_file)
                self.voted_for = None
                self._save_election_state(candidate_term, None)
                if self.state == HAState.LEADER:
                    self.step_down(candidate_term, candidate_id, candidate_url)
                elif self.state == HAState.CANDIDATE:
                    self.state = HAState.STANDBY

            # 3. Verify voter authorization (candidate must be in voting members or valid cluster node)
            voters = self.load_voting_members()
            if voters and candidate_id not in voters:
                is_known_voter = False
                try:
                    from controller.stores import load_nodes_db
                    nodes_db = load_nodes_db(paths=self.paths)
                    node_entry = nodes_db.get("nodes", {}).get(candidate_id)
                    if node_entry and node_entry.get("leader_eligible", True):
                        is_known_voter = True
                except Exception:
                    pass
                if not is_known_voter:
                    return {
                        "term": self.current_term,
                        "vote_granted": False,
                        "reason": f"Candidate '{candidate_id}' is not an authorized voting member"
                    }

            # 4. Monotonic single-vote rule: cannot vote for two different candidates in the same term
            if self.voted_for is not None and self.voted_for != candidate_id:
                controller_logger.info(
                    "HA_VOTE_REJECT",
                    "Rejected vote for %s: already voted for %s in term %d",
                    candidate_id, self.voted_for, self.current_term
                )
                return {
                    "term": self.current_term,
                    "vote_granted": False,
                    "reason": f"Already voted for '{self.voted_for}' in term {self.current_term}"
                }

            # 5. State freshness check: candidate's state version must not lag behind local state version
            if candidate_version < self.state_version:
                controller_logger.info(
                    "HA_VOTE_REJECT",
                    "Rejected vote for %s: candidate state version %d < local state version %d",
                    candidate_id, candidate_version, self.state_version
                )
                return {
                    "term": self.current_term,
                    "vote_granted": False,
                    "reason": f"Candidate state version {candidate_version} lags behind local version {self.state_version}"
                }

            # Grant vote!
            self.voted_for = candidate_id
            self._save_election_state(self.current_term, self.voted_for)
            self._record_election_event("vote_granted", self.current_term, self.node_id, candidate_id, reason or "RequestVote")
            controller_logger.info(
                "HA_VOTE_GRANTED",
                "Granted vote to candidate %s at %s for term %d (Reason: %s)",
                candidate_id, candidate_url, self.current_term, reason
            )
            return {
                "term": self.current_term,
                "vote_granted": True,
                "reason": f"Vote granted for term {self.current_term}"
            }

    def campaign_for_leadership(self, reason: str = "Quorum election") -> bool:
        """
        Executes Raft-style RequestVote election requiring strict majority quorum.
        Solicits votes from voting members. Promotes to LEADER only if votes >= quorum.
        """
        with self._lock:
            if self.state == HAState.LEADER and self.current_lease.is_valid():
                return True

            new_term = self.current_term + 1
            self.state = HAState.CANDIDATE
            self.current_lease.term = new_term
            self.current_lease.save_to_file(self.lease_file)
            self.voted_for = self.node_id
            self._save_election_state(new_term, self.voted_for)

            voters = self.load_voting_members()
            target_quorum = self.quorum_size
            snapshot_version = self.state_version
            token = self.auth_token

            # Local node self-vote
            votes = 1
            granted_by = [self.node_id]

            remote_voters = [
                v for vid, v in voters.items()
                if vid != self.node_id and not is_local_url(v.get("url", ""), self.node_url)
            ]

        self._record_election_event("election_start", new_term, getattr(self, "current_leader_id", ""), self.node_id, reason)
        controller_logger.info(
            "HA_ELECTION_START",
            "Node %s campaigning for LEADER (Term %d, Quorum needed: %d/%d). Reason: %s",
            self.node_id, new_term, target_quorum, len(voters), reason
        )

        # Merit-based campaign staggering to prevent split votes and favor higher-merit candidates
        rank_index = 0
        try:
            from controller.stores import load_nodes_db
            from controller.leader_ranking import rank_leader_candidates
            ndb = load_nodes_db(paths=self.paths)
            candidates = rank_leader_candidates(ndb.get("nodes", {}))
            for idx, (cid, score, cdata) in enumerate(candidates):
                if cid == self.node_id:
                    rank_index = idx
                    break
        except Exception:
            pass

        if rank_index > 0:
            stagger = (rank_index * 1.5) + (secrets.randbelow(500) / 1000.0)
            controller_logger.info(
                "HA_ELECTION_STAGGER",
                "Node %s is candidate rank %d. Staggering campaign by %.2fs to favor higher-merit nodes.",
                self.node_id, rank_index, stagger
            )
            time.sleep(stagger)
            with self._lock:
                if self.state in (HAState.LEADER, HAState.STANDBY) and (self.current_lease.is_valid() and self.current_leader_id and self.current_leader_id != self.node_id):
                    controller_logger.info(
                        "HA_ELECTION_ABORTED",
                        "Another leader %s established during stagger window. Aborting campaign.",
                        self.current_leader_id
                    )
                    return False

        # 2. Solicit votes OUTSIDE lock
        payload_bytes = json.dumps({
            "term": new_term,
            "candidate_id": self.node_id,
            "candidate_url": self.node_url,
            "last_state_version": snapshot_version,
            "reason": reason
        }).encode("utf-8")

        rejections = 0
        for voter in remote_voters:
            v_url = voter.get("url", "").rstrip("/")
            if not v_url:
                continue
            v_id = voter.get("node_id", v_url)
            vote_req = urllib.request.Request(
                f"{v_url}/ha/vote",
                data=payload_bytes,
                headers={
                    "Content-Type": "application/json",
                    "User-Agent": "PersonalServer-HAConsensus/1.0",
                    "Authorization": f"Bearer {token}" if token else ""
                },
                method="POST"
            )
            try:
                with urllib.request.urlopen(vote_req, timeout=2.0) as resp:
                    if resp.status == 200:
                        data = json.loads(resp.read().decode("utf-8"))
                        if data.get("vote_granted") is True:
                            votes += 1
                            granted_by.append(v_id)
                            controller_logger.info("HA_VOTE_RECEIVED", "Received vote from %s (Total: %d/%d)", v_id, votes, target_quorum)
                        else:
                            rejections += 1
                            if data.get("term", 0) > new_term:
                                higher_term = data["term"]
                                controller_logger.warning("HA_ELECTION_ABORT", "Discovered higher term %d from %s. Aborting campaign.", higher_term, v_id)
                                with self._lock:
                                    self.current_lease.term = higher_term
                                    self.current_lease.save_to_file(self.lease_file)
                                    self.state = HAState.STANDBY
                                    self._save_election_state(higher_term, None)
                                return False
            except Exception as e:
                controller_logger.info("HA_VOTE_UNAVAILABLE", "Could not reach voter %s (%s): %s", v_id, v_url, e)

        # 3. Evaluate quorum outcome under lock
        with self._lock:
            if self.current_term != new_term or self.state != HAState.CANDIDATE:
                controller_logger.warning("HA_ELECTION_STALE", "Election term or state changed during voting. Aborting.")
                return False

            if votes >= target_quorum:
                now = time.time()
                self.current_lease = LeaderLease(
                    term=new_term,
                    leader_id=self.node_id,
                    leader_url=self.node_url,
                    lease_expires_at=now + self.lease_duration_sec,
                    state_version=self.state_version,
                    last_renewed_at=get_current_iso_timestamp()
                )
                self.current_lease.save_to_file(self.lease_file)
                self.state = HAState.LEADER
                self.missed_checks = 0

                self.last_transition = {
                    "timestamp": get_current_iso_timestamp(),
                    "reason": f"Quorum election ({votes}/{target_quorum} votes from {granted_by})",
                    "from_node": self.current_leader_id if self.current_leader_id != self.node_id else None,
                    "to_node": self.node_id,
                    "term": new_term
                }

                controller_logger.info(
                    "HA_PROMOTION_SUCCESS",
                    "QUORUM ACHIEVED (%d/%d votes: %s). Node %s is now active LEADER (Term %d).",
                    votes, target_quorum, granted_by, self.node_id, new_term
                )

                if not self._is_running:
                    self.start_monitor()

                self._update_controller_json_local(self.node_url)

                if self.on_promotion_callback:
                    try:
                        self.on_promotion_callback()
                    except Exception as e:
                        controller_logger.error("HA_CALLBACK_ERROR", "Error in on_promotion_callback: %s", e)

                self._broadcast_state_replication_async()
                return True
            elif self.auto_promotion_enabled and len(remote_voters) > 0 and votes >= 1 and rejections == 0 and (not self.current_lease.is_valid() or self.missed_checks >= self.max_missed_checks):
                # Sole survivor promotion: all remote peers are dead and current leader lease expired
                now = time.time()
                self.current_lease = LeaderLease(
                    term=new_term,
                    leader_id=self.node_id,
                    leader_url=self.node_url,
                    lease_expires_at=now + self.lease_duration_sec,
                    state_version=self.state_version,
                    last_renewed_at=get_current_iso_timestamp()
                )
                self.current_lease.save_to_file(self.lease_file)
                self.state = HAState.LEADER
                self.missed_checks = 0

                self.last_transition = {
                    "timestamp": get_current_iso_timestamp(),
                    "reason": f"Sole survivor promotion: all {len(remote_voters)} remote voters unreachable, leader dead",
                    "from_node": self.current_leader_id if self.current_leader_id != self.node_id else None,
                    "to_node": self.node_id,
                    "term": new_term
                }

                controller_logger.warning(
                    "HA_SOLE_SURVIVOR_PROMOTION",
                    "All %d remote voters unreachable and leader lease expired. Node %s is assuming LEADER as sole survivor (Term %d).",
                    len(remote_voters), self.node_id, new_term
                )

                self._update_controller_json_local(self.node_url)

                if not self._is_running:
                    self.start_monitor()

                if self.on_promotion_callback:
                    try:
                        self.on_promotion_callback()
                    except Exception as e:
                        controller_logger.error("HA_CALLBACK_ERROR", "Error in on_promotion_callback: %s", e)

                return True
            else:
                self.state = HAState.STANDBY
                controller_logger.warning(
                    "HA_QUORUM_LOST",
                    "Quorum NOT reached (%d/%d votes: %s). Node %s cannot assume leadership. Holding STANDBY.",
                    votes, target_quorum, granted_by, self.node_id
                )
                return False


    def elect_self(self, reason: str = "Leader failure detected"):
        """Promotes local node to LEADER and acquires lease."""
        with self._lock:
            self.state = HAState.CANDIDATE
            new_term = self.current_lease.term + 1
            now = time.time()

            controller_logger.info(
                "HA_ELECTION",
                "Initiating election: Promoting %s to LEADER (Term %d). Reason: %s",
                self.node_id, new_term, reason
            )

            self.current_lease = LeaderLease(
                term=new_term,
                leader_id=self.node_id,
                leader_url=self.node_url,
                lease_expires_at=now + self.lease_duration_sec,
                state_version=self.state_version,
                last_renewed_at=get_current_iso_timestamp()
            )
            self.current_lease.save_to_file(self.lease_file)
            self.state = HAState.LEADER
            self.missed_checks = 0

            # Ensure monitor thread is running to actively renew the lease
            if not self._is_running:
                self.start_monitor()

            self._update_controller_json_local(self.node_url)

            # Execute promotion hook
            if self.on_promotion_callback:
                try:
                    self.on_promotion_callback()
                except Exception as e:
                    controller_logger.error("HA_CALLBACK_ERROR", "Error in on_promotion_callback: %s", e)


    def step_down(self, new_term: int, new_leader_id: str, new_leader_url: str):
        """Demotes local node from LEADER to STANDBY to avoid split-brain."""
        with self._lock:
            was_leader = (self.state == HAState.LEADER)
            self.state = HAState.STANDBY
            now = time.time()
            self.current_lease = LeaderLease(
                term=new_term,
                leader_id=new_leader_id,
                leader_url=new_leader_url,
                lease_expires_at=now + self.lease_duration_sec,
                state_version=self.state_version
            )
            self.current_lease.save_to_file(self.lease_file)
            controller_logger.info(
                "HA_STEP_DOWN",
                "Stepping down to STANDBY (Term %d). Active leader is %s at %s.",
                new_term, new_leader_id, new_leader_url
            )

            self._update_controller_json_local(new_leader_url)

            if was_leader and self.on_demotion_callback:
                try:
                    self.on_demotion_callback()
                except Exception as e:
                    controller_logger.error("HA_CALLBACK_ERROR", "Error in on_demotion_callback: %s", e)

