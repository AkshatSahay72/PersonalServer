"""Tests for Render-like deployment state normalization, placement, reconciler, and webhook hardening."""
from pathlib import Path

from controller.reconciler import (
    AppReconciler,
    MINT_NODE_ID,
    can_run_standby,
    is_stateful_app,
    map_simple_status,
    normalize_app_state,
    select_deploy_node,
)


def test_old_app_record_loads_with_desired_and_actual():
    old = {
        "app_id": "app-legacy123",
        "name": "exambuddy",
        "status": "RUNNING",
        "node_id": MINT_NODE_ID,
        "host_port": 18000,
        "image": "ghcr.io/akshatsahay72/exambuddy:abc123",
    }
    norm = normalize_app_state(old)
    assert norm["desired"]["status"] == "RUNNING"
    assert norm["desired"]["image_ref"] == "ghcr.io/akshatsahay72/exambuddy:abc123"
    assert norm["actual"]["node_id"] == MINT_NODE_ID
    assert norm["actual"]["port"] == 18000
    assert norm["display_status"] == "Live"


def test_map_simple_status():
    assert map_simple_status("QUEUED") == "Queued"
    assert map_simple_status("FETCHING_SOURCE") == "Building"
    assert map_simple_status("BUILDING_IMAGE") == "Building"
    assert map_simple_status("HEALTH_CHECK") == "Deploying"
    assert map_simple_status("RUNNING") == "Live"
    assert map_simple_status("FAILED") == "Failed"
    assert map_simple_status("STOPPED") == "Stopped"


def test_stateful_app_pinned_to_mint_and_no_standby():
    db_app = {"app_id": "app-db1", "db_dependent": True, "status": "RUNNING"}
    assert is_stateful_app(db_app) is True
    assert can_run_standby(db_app) is False

    nodes = [
        {"node_id": "server-v2334-a531", "status": "ONLINE", "arch": "arm64", "capabilities": {"udocker": True}, "free_ram_mb": 9000},
        {"node_id": "server-5387a86bf36116b1", "status": "ONLINE", "arch": "arm64", "capabilities": {"udocker": True}, "free_ram_mb": 4000},
        {"node_id": MINT_NODE_ID, "status": "ONLINE", "arch": "x86_64", "capabilities": {"docker": True}, "free_ram_mb": 2000},
    ]
    chosen, err = select_deploy_node(db_app, nodes)
    assert err == "" and chosen["node_id"] == MINT_NODE_ID


def test_reconciler_respects_stopped_and_applies_backoff():
    rec = AppReconciler(max_retries=2, base_backoff_sec=10.0)
    stopped_app = {"app_id": "a1", "status": "STOPPED"}
    assert rec.needs_reconcile(stopped_app, now=0.0) == (False, "stopped_by_user")

    broken_app = {"app_id": "a2", "status": "FAILED", "desired": {"status": "RUNNING"}}
    assert rec.needs_reconcile(broken_app, now=0.0) == (True, "not_running")
    rec.record_attempt("a2", success=False, now=0.0)
    assert rec.needs_reconcile(broken_app, now=5.0) == (False, "backoff_active")
    assert rec.needs_reconcile(broken_app, now=11.0) == (True, "not_running")
    rec.record_attempt("a2", success=False, now=11.0)
    assert rec.needs_reconcile(broken_app, now=1000.0) == (False, "max_retries_exceeded")


def test_webhook_bypass_scoped_only_to_github_webhook_post():
    root = Path(__file__).resolve().parents[2]
    app_py = (root / "services" / "node-api" / "app.py").read_text(encoding="utf-8")
    routes_py = (root / "controller" / "http" / "app_routes.py").read_text(encoding="utf-8")
    gw_py = (root / "services" / "node-api" / "gateway_mixin.py").read_text(encoding="utf-8")
    assert 'if path == "/api/apps/github/webhook":' in app_py
    assert 'if gh_event == "workflow_run":' in routes_py
    assert 'wr_conclusion != "success"' in routes_py
    assert "X-Hub-Signature-256" in gw_py and "X-GitHub-Delivery" in gw_py
