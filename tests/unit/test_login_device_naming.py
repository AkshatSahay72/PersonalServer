"""Tests for stable login device IDs, UA parsing, and custom device naming."""
from pathlib import Path
from unittest.mock import patch

import config.warnings_engine as we


def _use_tmp_files(tmp_path: Path):
    return (
        patch.object(we, "WARNINGS_FILE", tmp_path / "warnings.json"),
        patch.object(we, "LOGINS_FILE", tmp_path / "logins.json"),
        patch.object(we, "TRUSTED_FILE", tmp_path / "trusted.json"),
    )


def test_parse_user_agent_label():
    assert we.parse_user_agent_label("Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0 Safari/537.36") == "Chrome on Windows"
    assert we.parse_user_agent_label("Mozilla/5.0 (Linux; Android 16; wv) AppleWebKit/537.36") == "Bridge App on Android"
    assert we.parse_user_agent_label("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0) Safari/604.1") == "Safari on iPhone"


def test_ipv6_rotation_same_device_no_phantom_alert(tmp_path):
    p1, p2, p3 = _use_tmp_files(tmp_path)
    with p1, p2, p3:
        ua1 = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0 Safari/537.36"
        ua2 = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/132.0.0.0 Safari/537.36"
        ev1 = we.record_login_activity("u@example.com", "2401:4900:ae4b::1", "IN", ua1)
        assert ev1["new_device"] is True
        we.mark_device_trusted(ev1["device_id"], "HP Laptop")
        ev2 = we.record_login_activity("u@example.com", "2401:4900:ae4b::999", "IN", ua2)
        assert ev2["device_id"] == ev1["device_id"]
        assert ev2["new_device"] is False
        assert ev2["trusted"] is True
        assert ev2["device_name"] == "HP Laptop"

        # Rename anytime
        we.rename_login_device(ev1["device_id"], "Work Chrome")
        ev3 = we.record_login_activity("u@example.com", "203.192.227.17", "IN", ua2)
        assert ev3["device_name"] == "Work Chrome"

        # Genuinely different device/OS still warns
        ev4 = we.record_login_activity("u@example.com", "203.192.227.17", "IN", "Mozilla/5.0 (iPhone) Safari/604.1")
        assert ev4["device_id"] != ev1["device_id"]
        assert ev4["new_device"] is True
