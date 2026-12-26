"""Scenario tests for failsafe deployment gates, post-deploy watch, image pruning, and DB safety."""
from controller.reconciler import (
    DEPLOY_TIMEOUTS,
    PostDeployWatch,
    can_switch_route,
    check_migration_safety,
    check_pre_deploy_gates,
    compute_prunable_images,
    get_manual_db_rollback_steps,
    render_maintenance_page,
)


def test_pre_deploy_gates_reject_bad_conditions():
    app = {"name": "demo", "required_env": ["GROQ_API_KEY", "DB_URL"]}
    node = {"node_id": "server-mint-hp14s", "arch": "x86_64", "free_ram_mb": 512, "disk_used_pct": 40}

    ok, errs = check_pre_deploy_gates(app, node, provided_env={"GROQ_API_KEY": "x", "DB_URL": "y"}, available_arches=["amd64"])
    assert ok and errs == []

    # Failed CI
    ok, errs = check_pre_deploy_gates(app, node, ci_status="failure", provided_env={"GROQ_API_KEY": "x", "DB_URL": "y"})
    assert not ok and any("CI/tests" in e for e in errs)

    # Missing arch
    ok, errs = check_pre_deploy_gates(app, node, available_arches=["arm64"], provided_env={"GROQ_API_KEY": "x", "DB_URL": "y"})
    assert not ok and any("architecture" in e for e in errs)

    # Missing env var
    ok, errs = check_pre_deploy_gates(app, node, provided_env={"GROQ_API_KEY": "x"})
    assert not ok and any("DB_URL" in e for e in errs)

    # No leader
    ok, errs = check_pre_deploy_gates(app, node, has_active_leader=False, provided_env={"GROQ_API_KEY": "x", "DB_URL": "y"})
    assert not ok and any("leader" in e.lower() for e in errs)

    # Low disk (simulated 92%)
    ok, errs = check_pre_deploy_gates(app, {**node, "disk_used_pct": 92.0}, provided_env={"GROQ_API_KEY": "x", "DB_URL": "y"})
    assert not ok and any("Disk usage" in e for e in errs)

    # Low memory
    ok, errs = check_pre_deploy_gates(app, {**node, "free_ram_mb": 64.0}, provided_env={"GROQ_API_KEY": "x", "DB_URL": "y"})
    assert not ok and any("memory" in e.lower() for e in errs)


def test_repeated_health_checks_and_timeouts():
    assert set(DEPLOY_TIMEOUTS.keys()) == {"build", "pull", "start", "health_check"}
    assert can_switch_route([True, True]) is False
    assert can_switch_route([True, False, True, True]) is False
    assert can_switch_route([False, True, True, True]) is True


def test_post_deploy_watch_auto_rollback_on_crash_after_2_minutes():
    watch = PostDeployWatch(watch_window_sec=600.0, max_failures=3)
    watch.start_watch("app-1", "sha256:new", "sha256:old", now=0.0)
    assert watch.record_check("app-1", True, now=60.0) == (False, "healthy")
    assert watch.record_check("app-1", False, now=120.0)[0] is False
    assert watch.record_check("app-1", False, now=135.0)[0] is False
    should_rb, reason = watch.record_check("app-1", False, now=150.0)
    assert should_rb is True and "sha256:old" in reason


def test_image_pruning_protects_last_3_in_use_and_rollback():
    good = ["img5", "img4", "img3", "img2", "img1"]
    prunable = compute_prunable_images(good, in_use_images=["img2"], rollback_images=["img1"], keep=3)
    assert prunable == []
    prunable2 = compute_prunable_images(good, in_use_images=["img5"], rollback_images=["img4"], keep=3)
    assert prunable2 == ["img2", "img1"]


def test_post_deploy_watch_persists_across_restart(tmp_path):
    wf = tmp_path / "deploy_watch.json"
    w1 = PostDeployWatch(watch_window_sec=600.0, max_failures=2, watch_file=wf)
    w1.start_watch("app-persist", "sha256:new", "sha256:old", now=100.0)
    # Simulate controller restart / new leader loading from disk
    w2 = PostDeployWatch(watch_window_sec=600.0, max_failures=2, watch_file=wf)
    assert "app-persist" in w2.active_watches()
    assert w2.record_check("app-persist", False, now=150.0)[0] is False
    should_rb, reason = w2.record_check("app-persist", False, now=200.0)
    assert should_rb is True and "sha256:old" in reason
    assert "app-persist" not in w2.active_watches()


def test_migration_backup_gate_and_maintenance_page():
    app = {"name": "prayasnex", "runs_migrations": True}
    assert check_migration_safety(app, backup_verified=False)[0] is False
    assert check_migration_safety(app, backup_verified=True)[0] is True
    steps = get_manual_db_rollback_steps("prayasnex", "/backups/db.sql")
    assert "NOT auto-restored" in steps and "/backups/db.sql" in steps
    html = render_maintenance_page("prayasnex")
    assert "temporarily unavailable" in html.lower() and "Mint" in html
