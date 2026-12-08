"""
PersonalServer High Availability (HA) Package
=============================================
Modular OOP HA subsystem split into models, consensus, replication, and monitoring.
"""

from config.ha.models import (
    DEFAULT_CLUSTER_VOTERS,
    HAFailureMode,
    HAState,
    LeaderLease,
    is_local_url,
    reload_cloudflared_process,
    resolve_controller_node_id,
    validate_peer_configuration,
)
from config.ha.consensus_mixin import ConsensusMixin
from config.ha.replication_mixin import ReplicationMixin
from config.ha.monitor_mixin import MonitorMixin

__all__ = [
    "HAState",
    "HAFailureMode",
    "LeaderLease",
    "DEFAULT_CLUSTER_VOTERS",
    "resolve_controller_node_id",
    "is_local_url",
    "validate_peer_configuration",
    "reload_cloudflared_process",
    "ConsensusMixin",
    "ReplicationMixin",
    "MonitorMixin",
]
