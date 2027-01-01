from pathlib import Path

from controller.blueprints import (
    _dockerfile_needs_repo_root,
    _parse_render_yaml,
    normalize_root_directory,
)


def test_normalize_root_directory():
    assert normalize_root_directory("/backend") == "backend"
    assert normalize_root_directory("./backend/") == "backend"
    assert normalize_root_directory("/") == "."
    assert normalize_root_directory("") == "."
    assert normalize_root_directory("../etc") == "../etc"  # still blocked by relative_to()


def test_dockerfile_needs_repo_root(tmp_path: Path):
    backend = tmp_path / "backend"
    backend.mkdir()
    df = backend / "Dockerfile"
    df.write_text("FROM python:3.12-slim\nCOPY requirements.txt .\nCOPY backend ./backend\nCOPY database ./database\n", encoding="utf-8")
    assert _dockerfile_needs_repo_root(df) is True

    df2 = backend / "Dockerfile"
    df2.write_text("FROM python:3.12-slim\nCOPY . .\n", encoding="utf-8")
    assert _dockerfile_needs_repo_root(df2) is False


def test_parse_render_yaml():
    sample = """
services:
  - type: web
    name: prayasnex-backend
    runtime: python
    plan: free
    buildCommand: pip install -r requirements.txt
    startCommand: uvicorn backend.app.main:app --host 0.0.0.0 --port $PORT
    healthCheckPath: /health
    envVars:
      - key: ENVIRONMENT
        value: production
      - key: GROQ_API_KEY
        sync: false
"""
    bp = _parse_render_yaml(sample, "prayasnex")
    assert bp is not None
    assert bp["source"] == "render.yaml"
    svc = bp["services"][0]
    assert svc["name"] == "prayasnex-backend"
    assert svc["runtime"] == "python"
    assert svc["healthCheckPath"] == "/health"
    assert svc["envVars"] == [
        {"key": "ENVIRONMENT", "value": "production"},
        {"key": "GROQ_API_KEY", "sync": False},
    ]
