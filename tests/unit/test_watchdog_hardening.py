"""Regression guards against recurring watchdog, Docker, and Live Call issues."""
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def test_watchdog_has_docker_systemd_fallback_and_android_self_guard():
    src = (ROOT / "scripts" / "failsafe_watchdog.sh").read_text(encoding="utf-8")
    assert 'sg docker -c "docker info"' in src
    assert "systemctl is-active --quiet docker" in src
    assert "ps-android-watchdog" in src


def test_live_call_wakes_bridge_service_and_retries_transient_ipc():
    src = (ROOT / "agent" / "hardware" / "live_call.py").read_text(encoding="utf-8")
    assert "start-foreground-service" in src
    assert "com.personalserver.bridge/.BridgeService" in src
    assert "for attempt in range(2):" in src


def test_gateway_returns_504_on_live_call_timeout_not_quorum_error():
    src = (ROOT / "services" / "node-api" / "gateway_mixin.py").read_text(encoding="utf-8")
    assert 'self.send_json(504,' in src
    assert '"/live-call/" in subpath' in src
