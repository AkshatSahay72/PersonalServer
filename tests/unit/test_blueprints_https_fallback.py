"""Regression test for GitHub HTTPS curl fallback when Python lacks ssl."""
from pathlib import Path


def test_blueprints_has_curl_https_fallback():
    src = (Path(__file__).resolve().parents[2] / "controller" / "blueprints.py").read_text(encoding="utf-8")
    assert "_download_github_tarball" in src
    assert "unknown url type" in src
    assert "__HTTP_CODE__:" in src
