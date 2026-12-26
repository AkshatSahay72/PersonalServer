"""Regression tests for missing stdlib imports in HA consensus and node routes."""
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def test_consensus_mixin_imports_secrets():
    src = (ROOT / "config" / "ha" / "consensus_mixin.py").read_text(encoding="utf-8")
    assert "import secrets" in src


def test_node_routes_imports_socket():
    src = (ROOT / "controller" / "http" / "node_routes.py").read_text(encoding="utf-8")
    assert "import socket" in src
