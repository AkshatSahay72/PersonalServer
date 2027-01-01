"""Regression test: ContainerAdapter detects monorepo subdir Dockerfiles."""
import subprocess
from pathlib import Path
from unittest.mock import MagicMock, patch

from agent.runtime_adapters.container_adapter import ContainerRuntimeAdapter


def test_prepare_release_detects_backend_dockerfile(tmp_path: Path):
    """When root_directory='.' and backend/Dockerfile exists, build uses it."""
    backend_dir = tmp_path / "backend"
    backend_dir.mkdir(parents=True)
    df = backend_dir / "Dockerfile"
    df.write_text("FROM python:3.11-slim\nEXPOSE 8000\n", encoding="utf-8")

    adapter = ContainerRuntimeAdapter()
    fake_proc = MagicMock(returncode=0, stdout="", stderr="")

    with patch.object(adapter, "_resolve_docker_bin", return_value="docker"), \
         patch.object(subprocess, "run", return_value=fake_proc) as mock_run:
        ok, err = adapter.prepare_release(
            app_id="app-test",
            deployment_id="dep-12345678",
            release_dir=tmp_path,
            env_vars={},
        )

    assert ok is True, f"Expected success, got error: {err}"
    assert err is None
    cmd = mock_run.call_args[0][0]
    assert "-f" in cmd
    f_idx = cmd.index("-f")
    assert Path(cmd[f_idx + 1]).resolve() == df.resolve()
