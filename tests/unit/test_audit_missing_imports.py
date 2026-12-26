"""Regression test for missing stdlib imports found by full stability audit AST scan."""
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def test_audit_fixed_missing_imports():
    assert "import json" in (ROOT / "controller" / "http" / "app_routes.py").read_text(encoding="utf-8")
    assert "import time" in (ROOT / "services" / "node-api" / "gateway_mixin.py").read_text(encoding="utf-8")
    assert "import os" in (ROOT / "agent" / "device_runtime" / "providers" / "connectivity_provider.py").read_text(encoding="utf-8")
