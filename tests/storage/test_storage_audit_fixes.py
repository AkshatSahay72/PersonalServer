"""Regression tests for bugs found in the live Storage audit."""
from pathlib import Path
import ast


STORAGE_MIXIN = Path(__file__).resolve().parents[2] / "services" / "node-api" / "storage_mixin.py"
STORAGE_JS = Path(__file__).resolve().parents[2] / "services" / "node-api" / "static" / "js" / "storage.js"
INDEX_HTML = Path(__file__).resolve().parents[2] / "services" / "node-api" / "static" / "index.html"


def test_storage_mixin_parses_cleanly():
    src = STORAGE_MIXIN.read_text(encoding="utf-8")
    ast.parse(src, filename=str(STORAGE_MIXIN))


def test_storage_mixin_binds_ensure_storage_root_and_base_dir():
    src = STORAGE_MIXIN.read_text(encoding="utf-8")
    tree = ast.parse(src)
    methods = {}
    for node in ast.walk(tree):
        if isinstance(node, ast.FunctionDef) and node.name in (
            "handle_storage_post",
            "handle_storage_delete",
            "_get_eligible_storage_candidates",
        ):
            methods[node.name] = node

    assert "handle_storage_post" in methods
    assert "handle_storage_delete" in methods
    assert "_get_eligible_storage_candidates" in methods

    post_src = ast.get_source_segment(src, methods["handle_storage_post"])
    assert "ensure_storage_root = app_mod.ensure_storage_root" in post_src
    assert "BASE_DIR = app_mod.BASE_DIR" in post_src

    del_src = ast.get_source_segment(src, methods["handle_storage_delete"])
    assert "ensure_storage_root = app_mod.ensure_storage_root" in del_src

    cand_src = ast.get_source_segment(src, methods["_get_eligible_storage_candidates"])
    assert "app_mod.BASE_DIR" in cand_src
    assert "app_mod.STORAGE_ROOT" in cand_src


def test_excluded_personal_phone_in_storage_mixin():
    src = STORAGE_MIXIN.read_text(encoding="utf-8")
    assert '"server-v2334-a531"' in src
    assert '"10BE3G0GNE0007P"' in src


def test_storage_ui_simplified_and_actions_restored():
    html = INDEX_HTML.read_text(encoding="utf-8")
    js = STORAGE_JS.read_text(encoding="utf-8")
    assert 'id="storage-node-select"' not in html
    assert 'id="explorer-node-list"' not in html
    assert "isClusterMode" in js
    assert "window.moveItem" in js
    assert "window.copyItem" in js


def test_storage_mixin_has_move_copy_and_no_undefined_parsed():
    src = STORAGE_MIXIN.read_text(encoding="utf-8")
    assert '"/storage/copy"' in src and '"/storage/move"' in src
    assert '"/storage/relocate"' in src
    assert "parsed.query" not in src
    assert "get_cluster_storage_nodes = app_mod.get_cluster_storage_nodes" in src



