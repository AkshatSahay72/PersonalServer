"""Managed App Deployments & Neon-Style PostgreSQL Provisioner.

Uses Docker on Linux hosts (HP / Mint Laptop, dedicated ext4 /mnt/ps-docker volume)
and udocker (unrooted PRoot userspace) on Android/Termux nodes.
Core cluster state remains zero-dependency Python stdlib JSON/SQLite WAL;
PostgreSQL here is strictly for user-deployed applications.
"""

import json
import os
import re
import secrets
import shutil
import socket
import subprocess
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

BASE_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = BASE_DIR / "controller" / "data"
DBS_FILE = DATA_DIR / "managed_databases.json"
DEPLOYS_FILE = DATA_DIR / "quick_deployments.json"
PG_VOLUME_ROOT = Path("/mnt/ps-docker/postgres")
BUILD_ROOT = Path("/mnt/DATA/personalserver-builds")
DEFAULT_PG_IMAGE = "postgres:16-alpine"


def _slug(name: str) -> str:
    s = re.sub(r"[^a-z0-9-]+", "-", (name or "").strip().lower()).strip("-")
    return s[:40] or f"app-{secrets.token_hex(3)}"


def _run(cmd: List[str], timeout: int = 120, cwd: Optional[str] = None) -> Tuple[int, str, str]:
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout, cwd=cwd)
        return proc.returncode, proc.stdout.strip(), proc.stderr.strip()
    except Exception as exc:
        return 1, "", str(exc)


def _find_free_port(start: int, end: int, used: set) -> int:
    for port in range(start, end + 1):
        if port in used:
            continue
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            try:
                s.bind(("0.0.0.0", port))
                return port
            except OSError:
                continue
    raise RuntimeError(f"No free port available in range {start}-{end}")


def _load_json(path: Path, key: str) -> Dict[str, Any]:
    if path.is_file():
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(data, dict) and isinstance(data.get(key), dict):
                return data
        except Exception:
            pass
    return {"version": 1, key: {}}


def _save_json(path: Path, data: Dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
    tmp.replace(path)


def _detect_host_ip() -> str:
    env_url = os.environ.get("PERSONALSERVER_NODE_URL", "")
    if env_url:
        m = re.search(r"//([^:/]+)", env_url)
        if m:
            return m.group(1)
    conf = BASE_DIR / "config" / "node.conf"
    if conf.is_file():
        for line in conf.read_text(encoding="utf-8", errors="ignore").splitlines():
            if line.startswith("PERSONALSERVER_NODE_URL="):
                m = re.search(r"//([^:/]+)", line.split("=", 1)[1].strip())
                if m:
                    return m.group(1)
    return "127.0.0.1"


def get_runtime_capabilities() -> Dict[str, Any]:
    is_android = os.path.exists("/data/data/com.termux") or os.path.exists("/system/build.prop")
    has_docker = bool(shutil.which("docker")) and not is_android
    has_udocker = bool(shutil.which("udocker"))
    docker_ok = False
    if has_docker:
        rc, _, _ = _run(["docker", "info"], timeout=5)
        docker_ok = (rc == 0)
    return {
        "is_android": is_android,
        "docker": has_docker,
        "docker_ready": docker_ok,
        "udocker": has_udocker,
        "postgres_supported": docker_ok,
        "host_ip": _detect_host_ip(),
        "docker_volume_root": str(PG_VOLUME_ROOT),
    }


# ---------------------------------------------------------------------------
# Managed PostgreSQL (Neon-style connection strings)
# ---------------------------------------------------------------------------

def list_databases() -> Dict[str, Any]:
    db_store = _load_json(DBS_FILE, "databases")
    items = []
    has_docker = bool(shutil.which("docker"))
    for db_id, rec in db_store["databases"].items():
        item = dict(rec)
        if has_docker and rec.get("container_name"):
            rc, out, _ = _run(["docker", "inspect", "-f", "{{.State.Status}}", rec["container_name"]], timeout=4)
            item["status"] = out.strip() if rc == 0 else "stopped"
        items.append(item)
    return {"success": True, "databases": items, "runtime": get_runtime_capabilities()}


def create_postgres_database(name: str, db_user: str = "", db_name: str = "", image: str = DEFAULT_PG_IMAGE) -> Dict[str, Any]:
    caps = get_runtime_capabilities()
    if not caps["docker_ready"]:
        return {"success": False, "error": "Docker is not ready on this node (use HP / Mint Laptop for managed PostgreSQL)."}

    slug = _slug(name)
    user = re.sub(r"[^a-z0-9_]", "_", (db_user or "ps_admin").lower())[:24] or "ps_admin"
    database = re.sub(r"[^a-z0-9_]", "_", (db_name or slug.replace("-", "_")).lower())[:32] or "appdb"
    password = secrets.token_urlsafe(18).replace("-", "a").replace("_", "b")
    container_name = f"ps-pg-{slug}"

    store = _load_json(DBS_FILE, "databases")
    if slug in store["databases"]:
        return {"success": False, "error": f"Database '{slug}' already exists."}

    used_ports = {int(r.get("port", 0)) for r in store["databases"].values()}
    port = _find_free_port(5433, 5499, used_ports)

    # Prefer native ext4 path under /mnt/ps-docker so Postgres chown/fsync works cleanly
    vol_dir = PG_VOLUME_ROOT / slug if PG_VOLUME_ROOT.parent.exists() else (BASE_DIR / "runtime" / "postgres" / slug)
    try:
        vol_dir.mkdir(parents=True, exist_ok=True)
    except PermissionError:
        vol_dir = BASE_DIR / "runtime" / "postgres" / slug
        vol_dir.mkdir(parents=True, exist_ok=True)

    cmd = [
        "docker", "run", "-d",
        "--name", container_name,
        "--restart", "unless-stopped",
        "-e", f"POSTGRES_USER={user}",
        "-e", f"POSTGRES_PASSWORD={password}",
        "-e", f"POSTGRES_DB={database}",
        "-p", f"{port}:5432",
        "-v", f"{vol_dir}:/var/lib/postgresql/data",
        image,
    ]
    rc, out, err = _run(cmd, timeout=180)
    if rc != 0:
        return {"success": False, "error": f"Failed starting PostgreSQL container: {err or out}"}

    host_ip = caps["host_ip"]
    conn_uri = f"postgresql://{user}:{password}@{host_ip}:{port}/{database}"
    rec = {
        "id": slug,
        "name": name or slug,
        "engine": "postgresql",
        "image": image,
        "container_name": container_name,
        "host": host_ip,
        "port": port,
        "user": user,
        "password": password,
        "database": database,
        "connection_uri": conn_uri,
        "volume_path": str(vol_dir),
        "status": "running",
        "created_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
    }
    store["databases"][slug] = rec
    _save_json(DBS_FILE, store)
    return {"success": True, "database": rec}


def delete_postgres_database(db_id: str) -> Dict[str, Any]:
    slug = _slug(db_id)
    store = _load_json(DBS_FILE, "databases")
    rec = store["databases"].get(slug)
    if not rec:
        return {"success": False, "error": f"Database '{slug}' not found."}
    if shutil.which("docker") and rec.get("container_name"):
        _run(["docker", "rm", "-f", rec["container_name"]], timeout=20)
    del store["databases"][slug]
    _save_json(DBS_FILE, store)
    return {"success": True, "deleted": slug}


# ---------------------------------------------------------------------------
# Quick Container Deploy (Docker on Linux, udocker on Android)
# ---------------------------------------------------------------------------

def list_quick_deployments() -> Dict[str, Any]:
    store = _load_json(DEPLOYS_FILE, "deployments")
    items = []
    has_docker = bool(shutil.which("docker"))
    for dep_id, rec in store["deployments"].items():
        item = dict(rec)
        if rec.get("runtime") == "docker" and has_docker and rec.get("container_name"):
            rc, out, _ = _run(["docker", "inspect", "-f", "{{.State.Status}}", rec["container_name"]], timeout=4)
            item["status"] = out.strip() if rc == 0 else "stopped"
        items.append(item)
    return {"success": True, "deployments": items, "runtime": get_runtime_capabilities()}


def _generate_fallback_dockerfile(src_dir: Path, container_port: int) -> bool:
    """Create a minimal Dockerfile if a cloned repo doesn't already include one."""
    if (src_dir / "Dockerfile").is_file():
        return True
    if (src_dir / "package.json").is_file():
        (src_dir / "Dockerfile").write_text(
            f"FROM node:18-alpine\nWORKDIR /app\nCOPY . .\nRUN npm install --omit=dev || true\nEXPOSE {container_port}\nCMD [\"npm\", \"start\"]\n",
            encoding="utf-8",
        )
        return True
    if (src_dir / "requirements.txt").is_file() or (src_dir / "app.py").is_file():
        (src_dir / "Dockerfile").write_text(
            f"FROM python:3.11-slim\nWORKDIR /app\nCOPY . .\nRUN if [ -f requirements.txt ]; then pip install --no-cache-dir -r requirements.txt; fi\nEXPOSE {container_port}\nCMD [\"python3\", \"app.py\"]\n",
            encoding="utf-8",
        )
        return True
    if (src_dir / "index.html").is_file():
        (src_dir / "Dockerfile").write_text(
            f"FROM python:3.11-alpine\nWORKDIR /app\nCOPY . .\nEXPOSE {container_port}\nCMD [\"python3\", \"-m\", \"http.server\", \"{container_port}\"]\n",
            encoding="utf-8",
        )
        return True
    return False


def deploy_quick_app(
    name: str,
    image: str = "",
    repo_url: str = "",
    container_port: int = 8080,
    env: Optional[Dict[str, str]] = None,
    runtime_pref: str = "auto",
) -> Dict[str, Any]:
    caps = get_runtime_capabilities()
    slug = _slug(name)
    container_port = max(1, min(65535, int(container_port or 8080)))
    env = env or {}

    use_udocker = (runtime_pref == "udocker") or (runtime_pref == "auto" and caps["is_android"] and caps["udocker"])
    store = _load_json(DEPLOYS_FILE, "deployments")
    used_ports = {int(r.get("host_port", 0)) for r in store["deployments"].values()}
    host_port = _find_free_port(10000, 10999, used_ports)

    if use_udocker:
        if not caps["udocker"]:
            return {"success": False, "error": "udocker is not installed on this Android node."}
        target_image = image.strip()
        if not target_image:
            return {"success": False, "error": "Android udocker deploy requires a pre-built container image reference."}
        cname = f"ps-{slug}"
        _run(["udocker", "rm", cname], timeout=15)
        rc, out, err = _run(["udocker", "pull", target_image], timeout=180)
        if rc != 0:
            return {"success": False, "error": f"udocker pull failed: {err or out}"}
        rc, out, err = _run(["udocker", "create", f"--name={cname}", target_image], timeout=60)
        if rc != 0:
            return {"success": False, "error": f"udocker create failed: {err or out}"}
        log_path = BASE_DIR / "logs" / f"udocker-{slug}.log"
        log_path.parent.mkdir(parents=True, exist_ok=True)
        run_cmd = ["udocker", "run", f"-p", f"{host_port}:{container_port}"]
        for k, v in env.items():
            run_cmd.extend(["-e", f"{k}={v}"])
        run_cmd.append(cname)
        with open(log_path, "ab") as lf:
            proc = subprocess.Popen(run_cmd, stdout=lf, stderr=lf, start_new_session=True)
        rec = {
            "id": slug,
            "name": name or slug,
            "runtime": "udocker",
            "image": target_image,
            "repo_url": repo_url,
            "container_name": cname,
            "pid": proc.pid,
            "host": caps["host_ip"],
            "host_port": host_port,
            "container_port": container_port,
            "url": f"http://{caps['host_ip']}:{host_port}",
            "status": "running",
            "created_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        }
        store["deployments"][slug] = rec
        _save_json(DEPLOYS_FILE, store)
        return {"success": True, "deployment": rec}

    # Linux Docker path (HP / Mint Laptop)
    if not caps["docker_ready"]:
        return {"success": False, "error": "Docker is not ready on this node."}

    target_image = image.strip()
    if repo_url.strip():
        BUILD_ROOT.mkdir(parents=True, exist_ok=True)
        src_dir = BUILD_ROOT / slug
        if src_dir.exists():
            shutil.rmtree(src_dir, ignore_errors=True)
        rc, out, err = _run(["git", "clone", "--depth", "1", repo_url.strip(), str(src_dir)], timeout=120)
        if rc != 0:
            return {"success": False, "error": f"git clone failed: {err or out}"}
        if not _generate_fallback_dockerfile(src_dir, container_port):
            return {"success": False, "error": "No Dockerfile, package.json, app.py, or index.html found in repository."}
        target_image = f"personalserver/{slug}:latest"
        rc, out, err = _run(["docker", "build", "-t", target_image, str(src_dir)], timeout=300)
        if rc != 0:
            return {"success": False, "error": f"docker build failed: {err or out}"}
    elif not target_image:
        return {"success": False, "error": "Provide either a GitHub repo_url or a Docker image."}

    cname = f"ps-app-{slug}"
    _run(["docker", "rm", "-f", cname], timeout=15)
    run_cmd = [
        "docker", "run", "-d",
        "--name", cname,
        "--restart", "unless-stopped",
        "-p", f"{host_port}:{container_port}",
    ]
    for k, v in env.items():
        run_cmd.extend(["-e", f"{k}={v}"])
    run_cmd.append(target_image)
    rc, out, err = _run(run_cmd, timeout=180)
    if rc != 0:
        return {"success": False, "error": f"docker run failed: {err or out}"}

    rec = {
        "id": slug,
        "name": name or slug,
        "runtime": "docker",
        "image": target_image,
        "repo_url": repo_url.strip(),
        "container_name": cname,
        "container_id": out[:12],
        "host": caps["host_ip"],
        "host_port": host_port,
        "container_port": container_port,
        "url": f"http://{caps['host_ip']}:{host_port}",
        "status": "running",
        "created_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
    }
    store["deployments"][slug] = rec
    _save_json(DEPLOYS_FILE, store)
    return {"success": True, "deployment": rec}


def manage_quick_deployment(dep_id: str, action: str) -> Dict[str, Any]:
    slug = _slug(dep_id)
    store = _load_json(DEPLOYS_FILE, "deployments")
    rec = store["deployments"].get(slug)
    if not rec:
        return {"success": False, "error": f"Deployment '{slug}' not found."}
    act = (action or "").lower()
    if rec.get("runtime") == "docker" and shutil.which("docker"):
        cname = rec.get("container_name", "")
        if act == "stop":
            _run(["docker", "stop", cname], timeout=20)
            rec["status"] = "stopped"
        elif act == "start":
            _run(["docker", "start", cname], timeout=20)
            rec["status"] = "running"
        elif act == "delete":
            _run(["docker", "rm", "-f", cname], timeout=20)
            del store["deployments"][slug]
            _save_json(DEPLOYS_FILE, store)
            return {"success": True, "deleted": slug}
        elif act == "logs":
            _, out, err = _run(["docker", "logs", "--tail", "80", cname], timeout=10)
            return {"success": True, "logs": out or err}
    elif act == "delete":
        pid = rec.get("pid")
        if pid:
            try:
                os.kill(int(pid), 15)
            except Exception:
                pass
        if shutil.which("udocker") and rec.get("container_name"):
            _run(["udocker", "rm", rec["container_name"]], timeout=15)
        del store["deployments"][slug]
        _save_json(DEPLOYS_FILE, store)
        return {"success": True, "deleted": slug}
    _save_json(DEPLOYS_FILE, store)
    return {"success": True, "deployment": rec}
