"""Modular Storage OOP services for PersonalServer Node API.

Named ``storage_pkg`` to avoid colliding with the runtime ``storage/`` data directory.

Modules:
    placement.py: StoragePlacementService — node eligibility, free space, folder affinity.
    transfers.py: StorageTransferService — verified copy, move, and cross-node relocate.
"""

from .placement import (
    EXCLUDED_STORAGE_NODES,
    EXCLUDED_STORAGE_SERIALS,
    StoragePlacementService,
    format_storage_bytes_human,
    is_excluded_storage_node,
    parse_storage_size_bytes,
    parse_storage_used_pct,
)
from .transfers import StorageTransferService

__all__ = [
    "EXCLUDED_STORAGE_NODES",
    "EXCLUDED_STORAGE_SERIALS",
    "StoragePlacementService",
    "StorageTransferService",
    "format_storage_bytes_human",
    "is_excluded_storage_node",
    "parse_storage_size_bytes",
    "parse_storage_used_pct",
]
