"""
PersonalServer HA State Replication Mixin
=========================================
Handles leader-to-standby snapshot export, non-destructive atomic store
synchronization, ``controller.json`` updates, and Cloudflare Tunnel token sync.
"""

import json
import sys
import threading
import time
import urllib.request
from pathlib import Path
from typing import Any, Dict, Optional

from config.ha.models import (
    BASE_DIR,
    HAState,
    LeaderLease,
    get_current_iso_timestamp,
    reload_cloudflared_process,
)
from config.platform_config import get_controller_paths
from config.structured_logger import controller_logger


class ReplicationMixin:
    """OOP mixin for cluster state snapshot export and standby replication."""

    def _broadcast_state_replication_async(self):
        """Asynchronously notifies standby controllers of updated state."""
        def _do_broadcast():
            try:
                voters = self.load_voting_members()
                snapshot = self.export_state_snapshot()
                payload_bytes = json.dumps(snapshot).encode("utf-8")
                token = self.auth_token
                for vid, v in voters.items():
                    if vid == self.node_id:
                        continue
                    v_url = v.get("url", "").rstrip("/")
                    if not v_url or is_local_url(v_url, self.node_url):
                        continue
                    req = urllib.request.Request(
                        f"{v_url}/ha/replicate",
                        data=payload_bytes,
                        headers={
                            "Content-Type": "application/json",
                            "User-Agent": "PersonalServer-HAReplication/1.0",
                            "Authorization": f"Bearer {token}" if token else ""
                        },
                        method="POST"
                    )
                    try:
                        with urllib.request.urlopen(req, timeout=2.0) as resp:
                            pass
                    except Exception:
                        pass
            except Exception:
                pass

        threading.Thread(target=_do_broadcast, daemon=True, name="HAReplicationThread").start()


    def _update_controller_json_local(self, leader_url: str):
        """Updates local config/controller.json so router and agents point to active leader."""
        try:
            p = getattr(self, "paths", None) or get_controller_paths()
            cfg_dir = getattr(p, "config_dir", BASE_DIR / "config")
            ctrl_file = cfg_dir / "controller.json"
            clean_url = leader_url.rstrip("/")
            candidates = list(getattr(self, "candidate_urls", [clean_url]))
            if clean_url not in candidates:
                candidates.insert(0, clean_url)
            data = {
                "url": clean_url,
                "urls": candidates,
                "dashboard_url": clean_url.replace(":8000", ":8080")
            }
            with open(ctrl_file, "w", encoding="utf-8") as f:
                json.dump(data, f, indent=2)
            controller_logger.info("HA_CONFIG_SYNC", "Updated config/controller.json -> %s", clean_url)
        except Exception as e:
            controller_logger.warning("HA_CONFIG_SYNC_ERROR", "Failed updating controller.json: %s", e)

    def _read_local_cloudflared_token(self) -> Optional[str]:
        """Reads local config/secrets/cloudflared.token if present."""
        try:
            p = getattr(self, "paths", None) or get_controller_paths()
            cf_token_file = getattr(p, "config_dir", BASE_DIR / "config") / "secrets" / "cloudflared.token"
            if cf_token_file.exists():
                return cf_token_file.read_text(encoding="utf-8").strip()
        except Exception:
            pass
        return None

    def update_cloudflared_token(self, new_token: str) -> bool:
        """
        Updates the Cloudflare Tunnel token across the cluster.
        Saves locally, reloads local tunnel if active, increments state version,
        and broadcasts replication to all standbys.
        """
        token_str = str(new_token).strip()
        if not token_str:
            return False
        p = getattr(self, "paths", None) or get_controller_paths()
        cf_token_file = getattr(p, "config_dir", BASE_DIR / "config") / "secrets" / "cloudflared.token"
        with self._lock:
            try:
                cf_token_file.parent.mkdir(parents=True, exist_ok=True)
                cf_token_file.write_text(token_str, encoding="utf-8")
                self._cached_cloudflared_token = token_str
                self.state_version += 1
                controller_logger.info("HA_TOKEN_UPDATE", "Updated Cloudflare token locally (version %d)", self.state_version)
            except Exception as e:
                controller_logger.error("HA_TOKEN_UPDATE_ERR", "Failed saving token: %s", e)
                return False
        reload_cloudflared_process(p)
        if self.is_leader:
            self._broadcast_state_replication_async()
        return True


    def register_standby_heartbeat(self, standby_id: str, standby_url: str, standby_version: int):
        """Records a standby node's liveness and sync status on the leader."""
        with self._lock:
            self.standby_nodes[standby_id] = {
                "node_id": standby_id,
                "url": standby_url,
                "state_version": standby_version,
                "last_seen_at": get_current_iso_timestamp(),
                "in_sync": (standby_version >= self.state_version)
            }

    def _fetch_sync_snapshot_unlocked(self, leader_url: str, auth_token: Optional[str] = None) -> Optional[Dict[str, Any]]:
        """
        Fetches cluster state snapshot from leader HTTP endpoint OUTSIDE the lock.
        Returns the snapshot dict or None on failure.
        """
        token = auth_token or self.auth_token
        url = f"{leader_url.rstrip('/')}/ha/sync"
        req = urllib.request.Request(
            url,
            headers={
                "User-Agent": "PersonalServer-HAManager/1.0",
                "Authorization": f"Bearer {token}" if token else ""
            }
        )
        try:
            with urllib.request.urlopen(req, timeout=4) as resp:
                if resp.status != 200:
                    return None
                return json.loads(resp.read().decode("utf-8"))
        except Exception as e:
            controller_logger.warning("HA_SYNC_FAILED", "Failed to fetch cluster state snapshot from %s: %s", leader_url, e)
            return None

    def _apply_sync_snapshot_locked(self, payload: Dict[str, Any], leader_url: str) -> bool:
        """
        Applies a fetched cluster state snapshot atomically to local storage UNDER self._lock.
        Assumes self._lock is already held by caller.
        """
        remote_term = payload.get("term", 0)
        remote_version = payload.get("state_version", 0)

        if remote_term < self.current_term and self.state == HAState.LEADER:
            return False  # Do not overwrite leader with older term

        try:
            p = getattr(self, "paths", None) or get_controller_paths()
            p.ensure_directories()
            from controller.stores.base import atomic_save_json
            stores_to_sync = [
                ("nodes", p.nodes_file, p.backup_nodes_file),
                ("jobs", p.jobs_file, p.backup_jobs_file),
                ("apps", p.apps_file, p.backup_apps_file),
                ("workflows", p.workflows_file, p.backup_workflows_file),
                ("shares", p.shares_file, p.backup_shares_file),
                ("artifacts", p.artifacts_file, p.backup_artifacts_file),
                ("onboarding_codes", p.onboarding_codes_file, p.backup_onboarding_codes_file),
                ("voters", getattr(p, "voters_file", p.data_dir / "voters.json"), getattr(p, "backup_voters_file", p.data_dir / "voters.json.bak")),
            ]
            protected_keys = {
                "jobs": "jobs",
                "apps": "applications",
                "workflows": "workflows",
                "shares": "shares",
                "artifacts": "artifacts",
                "onboarding_codes": "codes",
            }
            for key, target_path, backup_path in stores_to_sync:
                if key in payload and payload[key] is not None:
                    incoming = payload[key]
                    if key in protected_keys and target_path.exists():
                        inner_k = protected_keys[key]
                        incoming_items = incoming.get(inner_k, {}) if isinstance(incoming, dict) else {}
                        if not incoming_items:
                            try:
                                with open(target_path, "r", encoding="utf-8") as lf:
                                    local_data = json.load(lf)
                                local_items = local_data.get(inner_k, {}) if isinstance(local_data, dict) else {}
                                if local_items:
                                    controller_logger.warning(
                                        "HA_SYNC_PROTECTED",
                                        "Skipped overwriting non-empty local %s (%d items) with empty snapshot from %s",
                                        key, len(local_items), leader_url
                                    )
                                    continue
                            except Exception:
                                pass
                    atomic_save_json(target_path, backup_path, incoming, bump_ha=False)

            self.state_version = remote_version
            self.last_sync_timestamp = get_current_iso_timestamp()

            self.current_lease = LeaderLease(
                term=remote_term,
                leader_id=payload.get("leader_id", ""),
                leader_url=leader_url,
                lease_expires_at=time.time() + self.lease_duration_sec,
                state_version=remote_version
            )
            self.current_lease.save_to_file(self.lease_file)

            if "cloudflared_token" in payload and payload["cloudflared_token"]:
                new_token = str(payload["cloudflared_token"]).strip()
                cf_token_file = getattr(p, "config_dir", BASE_DIR / "config") / "secrets" / "cloudflared.token"
                existing_token = None
                if cf_token_file.exists():
                    try:
                        existing_token = cf_token_file.read_text(encoding="utf-8").strip()
                    except Exception:
                        pass
                if new_token and new_token != existing_token:
                    try:
                        cf_token_file.parent.mkdir(parents=True, exist_ok=True)
                        cf_token_file.write_text(new_token, encoding="utf-8")
                        self._cached_cloudflared_token = new_token
                        controller_logger.info("HA_TOKEN_SYNC", "Synchronized updated Cloudflare Tunnel token from leader")
                        hm = sys.modules.get("config.ha_manager")
                        (hm.reload_cloudflared_process if hm else reload_cloudflared_process)(p)
                    except Exception as e:
                        controller_logger.warning("HA_TOKEN_SYNC_ERROR", "Failed saving cloudflared token: %s", e)

            self._update_controller_json_local(leader_url)

            controller_logger.info(
                "HA_SYNC",
                "Synchronized cluster state from leader %s (State Version: %d, Term: %d)",
                leader_url, remote_version, remote_term
            )
            return True
        except Exception as e:
            controller_logger.warning("HA_SYNC_FAILED", "Failed to apply cluster state snapshot from %s: %s", leader_url, e)
            return False

    def sync_state_from_leader(self, leader_url: str, auth_token: Optional[str] = None) -> bool:
        """Pulls full cluster database snapshot from leader and stores locally without holding lock during fetch."""
        payload = self._fetch_sync_snapshot_unlocked(leader_url, auth_token)
        if not payload:
            return False
        with self._lock:
            return self._apply_sync_snapshot_locked(payload, leader_url)

    def export_state_snapshot(self) -> Dict[str, Any]:
        """Exports complete database snapshot for standby replication."""
        with self._lock:
            p = getattr(self, "paths", None) or get_controller_paths()
            def read_json_safe(fpath: Path, default_val: Any) -> Any:
                if fpath.exists():
                    try:
                        with open(fpath, "r", encoding="utf-8") as f:
                            return json.load(f)
                    except Exception:
                        pass
                return default_val

            cf_token_val = self._read_local_cloudflared_token()
            self._cached_cloudflared_token = cf_token_val
            et_val = None
            try:
                et_file = getattr(p, "enrollment_token_file", p.secrets_dir / "enrollment.token")
                if et_file.exists():
                    et_val = et_file.read_text(encoding="utf-8").strip() or None
            except Exception:
                pass

            return {
                "term": self.current_term,
                "state_version": self.state_version,
                "leader_id": self.node_id,
                "leader_url": self.node_url,
                "candidate_urls": list(getattr(self, "candidate_urls", []) or []),
                "nodes": read_json_safe(p.nodes_file, {"cluster_name": "PersonalServer", "nodes": {}}),
                "jobs": read_json_safe(p.jobs_file, {"jobs": {}}),
                "apps": read_json_safe(p.apps_file, {"applications": {}}),
                "workflows": read_json_safe(p.workflows_file, {"workflows": {}}),
                "shares": read_json_safe(p.shares_file, {"shares": {}}),
                "artifacts": read_json_safe(p.artifacts_file, {"artifacts": {}}),
                "onboarding_codes": read_json_safe(p.onboarding_codes_file, {"codes": {}}),
                "voters": read_json_safe(getattr(p, "voters_file", p.data_dir / "voters.json"), {"voters": {}}),
                "cloudflared_token": cf_token_val,
                "enrollment_token": et_val,
                "timestamp": get_current_iso_timestamp()
            }

