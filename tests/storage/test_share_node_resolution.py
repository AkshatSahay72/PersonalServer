import json
import types
from pathlib import Path

from controller.stores.shares_store import (
    create_share,
    find_active_share,
    list_active_shares,
    revoke_share,
    _node_matches,
)


def _fake_paths(tmp_path: Path):
    data_dir = tmp_path / "data"
    data_dir.mkdir(parents=True, exist_ok=True)
    nodes_file = data_dir / "nodes.json"
    nodes_file.write_text(
        json.dumps(
            {
                "nodes": {
                    "server-5387a86bf36116b1": {
                        "node_id": "server-5387a86bf36116b1",
                        "name": "Vivo Y31",
                        "status": "ONLINE",
                    }
                }
            }
        ),
        encoding="utf-8",
    )
    return types.SimpleNamespace(
        data_dir=data_dir,
        nodes_file=nodes_file,
        shares_file=data_dir / "shares.json",
        backup_shares_file=data_dir / "shares.json.bak",
        ensure_directories=lambda: data_dir.mkdir(parents=True, exist_ok=True),
    )


def test_node_matches_display_name_and_id(tmp_path: Path):
    paths = _fake_paths(tmp_path)
    assert _node_matches("Vivo Y31", "server-5387a86bf36116b1", paths=paths)
    assert _node_matches("server-5387a86bf36116b1", "Vivo Y31", paths=paths)
    assert _node_matches("Vivo Y31", "", paths=paths)
    assert not _node_matches("Vivo Y31", "server-other", paths=paths)


def test_create_and_revoke_share_deduplicate_node_aliases(tmp_path: Path):
    paths = _fake_paths(tmp_path)
    s1 = create_share("Vivo Y31", "Resume", "Resume", is_dir=True, pin="1234", paths=paths)
    s2 = create_share("server-5387a86bf36116b1", "Resume", "Resume", is_dir=True, paths=paths)
    assert s1["share_id"] != s2["share_id"]

    active = list_active_shares(paths=paths)
    assert len(active) == 1
    assert active[0]["share_id"] == s2["share_id"]
    assert "pin_salt" not in active[0]
    assert "pin_hash" not in active[0]
    assert "expired" in active[0]

    # Empty node lookup finds the active share and preserves its owning node_id
    found = find_active_share("", "Resume", paths=paths)
    assert found is not None
    assert found["node_id"] == "server-5387a86bf36116b1"

    # Revoking by display name revokes the canonical node_id share
    assert revoke_share("Resume", "Vivo Y31", paths=paths) is True
    assert list_active_shares(paths=paths) == []
