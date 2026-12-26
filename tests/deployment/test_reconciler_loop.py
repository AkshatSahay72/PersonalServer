"""Tests for leader-only AppReconciler loop tick (report vs enforce, respects STOPPED and Live)."""
from unittest.mock import patch

from controller.reconciler import AppReconciler
from controller.lease_sweeper import run_app_reconciler_tick


def test_reconciler_tick_report_mode_ignores_healthy_and_stopped():
    rec = AppReconciler(max_retries=3, base_backoff_sec=10.0)
    fake_db = {
        "apps": {
            "app-live": {"app_id": "app-live", "name": "exambuddy", "status": "RUNNING"},
            "app-stop": {"app_id": "app-stop", "name": "stopped-app", "status": "STOPPED"},
            "app-fail": {"app_id": "app-fail", "name": "broken-app", "status": "FAILED", "desired": {"status": "RUNNING"}},
        }
    }
    with patch("controller.stores.load_apps_db", return_value=fake_db):
        res = run_app_reconciler_tick(rec, mode="report")
    assert res["mode"] == "report"
    assert res["checked"] == 3
    assert len(res["actions"]) == 1
    assert res["actions"][0]["app_id"] == "app-fail"
    assert res["actions"][0]["enforced"] is False


def test_reconciler_tick_off_mode():
    rec = AppReconciler()
    res = run_app_reconciler_tick(rec, mode="off")
    assert res == {"mode": "off", "checked": 0, "actions": []}
