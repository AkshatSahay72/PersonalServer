#!/usr/bin/env python3
"""
Controller Blueprints & Application Routing
===========================================
Validation for PersonalServer application blueprints (personalserver.yaml / Dockerfile),
application route reservation and collision avoidance, dynamic host port allocation,
sandboxed GitHub source fetching, and application record secret masking.
"""

import json
import os
import re
import shutil
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any, Dict, Optional, Tuple

from common.storage_utils import resolve_safe_path, validate_app_id
from config.platform_config import get_controller_paths, get_platform_config
from controller.constants import PORT_RANGE_END, PORT_RANGE_START

BASE_DIR = Path(__file__).resolve().parent.parent
PATHS = get_controller_paths()
APP_STORAGE_ROOT = (PATHS.storage_dir / "applications").resolve()

RESERVED_ROUTES = {
    "/", "/api", "/static", "/storage", "/health", "/status",
    "/cluster", "/nodes", "/jobs", "/admin", "/login", "/ws", "/apps"
}


def resolve_safe_app_storage_path(app_id: str, rel_path: str = "") -> Tuple[Path, Path]:
    """
    Resolves and sandboxes paths strictly within the application's storage namespace:
    ~/PersonalServer/storage/applications/<app_id>/
    """
    validate_app_id(app_id)
    app_base = (APP_STORAGE_ROOT / app_id).resolve()

    # Initialize starter structure if app directory does not exist yet
    if not app_base.exists():
        app_base.mkdir(parents=True, exist_ok=True)
        readme_file = app_base / "README.md"
        if not readme_file.exists():
            readme_file.write_text(
                f"# Application: {app_id}\n\nManaged application storage namespace.\nPlace project files, Dockerfile, configurations, and assets here.\n",
                encoding="utf-8"
            )
        dockerfile = app_base / "Dockerfile"
        if not dockerfile.exists():
            dockerfile.write_text(
                "# PersonalServer Deployment Dockerfile\nFROM python:3.11-slim\nWORKDIR /app\nCOPY . .\nEXPOSE 8000\nCMD [\"python\", \"-m\", \"http.server\", \"8000\"]\n",
                encoding="utf-8"
            )

    try:
        target = resolve_safe_path(app_base, rel_path)
    except ValueError:
        raise ValueError("Access Denied: Path escapes application storage sandbox")

    return target, app_base


def allocate_host_port(apps_db: Dict[str, Any]) -> int:
    """
    Finds the lowest available host port in range PORT_RANGE_START to PORT_RANGE_END.
    """
    allocated = set()
    for app in apps_db.get("apps", {}).values():
        if app.get("status") != "DELETED" and "host_port" in app:
            try:
                allocated.add(int(app["host_port"]))
            except (ValueError, TypeError):
                pass
    for port in range(PORT_RANGE_START, PORT_RANGE_END + 1):
        if port not in allocated:
            return port
    raise RuntimeError(f"Port exhaustion: All host ports in range {PORT_RANGE_START}-{PORT_RANGE_END} are allocated.")


def validate_app_route(route_dict: Optional[Dict[str, Any]], apps_db: Dict[str, Any], current_app_id: Optional[str] = None) -> Optional[Dict[str, Any]]:
    """
    Validates application route metadata:
    - Path must match ^/[a-zA-Z0-9_-]+$
    - Path normalized to lowercase
    - Rejects reserved system routes
    - Enforces route path uniqueness across non-deleted applications
    """
    if route_dict is None:
        return None

    if not isinstance(route_dict, dict):
        raise ValueError("Route specification must be an object with 'path' field.")

    if not route_dict.get("enabled", True):
        raw_path = str(route_dict.get("path", "")).strip().lower()
        return {
            "enabled": False,
            "type": str(route_dict.get("type", "path")).lower(),
            "path": raw_path,
            "strip_prefix": bool(route_dict.get("strip_prefix", True)),
            "public_access": bool(route_dict.get("public_access", True))
        }

    path = str(route_dict.get("path") or "").strip().lower()
    if path in RESERVED_ROUTES:
        raise ValueError(f"Route path '{path}' is a reserved PersonalServer system path.")

    if not path or not re.match(r'^\/[a-zA-Z0-9_-]+$', path):
        raise ValueError("Invalid route path. Must start with '/' followed only by alphanumeric characters, dashes, or underscores.")

    for existing in apps_db.get("apps", {}).values():
        if existing.get("status") == "DELETED" or existing.get("app_id") == current_app_id:
            continue
        existing_route = existing.get("route")
        if existing_route and isinstance(existing_route, dict) and existing_route.get("enabled", True):
            if str(existing_route.get("path", "")).strip().lower() == path:
                raise ValueError(f"Route path '{path}' is already registered to application '{existing.get('name')}'.")

    return {
        "enabled": True,
        "type": str(route_dict.get("type", "path")).lower(),
        "path": path,
        "strip_prefix": bool(route_dict.get("strip_prefix", True)),
        "public_access": bool(route_dict.get("public_access", True)),
        "public_url": get_platform_config().get_app_public_url(path)
    }


def parse_yaml_or_json(content_str: str) -> Dict[str, Any]:
    """Parses YAML (using PyYAML if installed or built-in YAML subset parser) or JSON."""
    if not content_str or not isinstance(content_str, str):
        return {}
    content_str = content_str.strip()
    if content_str.startswith("{"):
        try:
            return json.loads(content_str)
        except Exception:
            pass
    try:
        import yaml
        return yaml.safe_load(content_str) or {}
    except ImportError:
        # Robust fallback parser for personalserver.yaml subset
        result: Dict[str, Any] = {"services": []}
        curr_service: Optional[Dict[str, Any]] = None
        curr_env_vars: Optional[list] = None
        for raw_line in content_str.splitlines():
            line = raw_line.strip()
            if not line or line.startswith("#"):
                continue
            if line.startswith("- type:"):
                curr_service = {"type": line.split(":", 1)[1].strip()}
                result["services"].append(curr_service)
                curr_env_vars = None
            elif curr_service is not None:
                if ":" in line:
                    k, v = line.split(":", 1)
                    k = k.strip().lstrip("- ")
                    v = v.strip().strip("'\"")
                    if k == "envVars":
                        curr_env_vars = []
                        curr_service["envVars"] = curr_env_vars
                    elif curr_env_vars is not None and k == "key":
                        curr_env_vars.append({"key": v, "sync": False})
                    elif k in ("name", "runtime", "rootDir", "dockerfile", "route"):
                        curr_service[k] = v
        return result


def parse_and_validate_blueprint(blueprint_input: Any, apps_db: Optional[Dict[str, Any]] = None, current_app_id: Optional[str] = None) -> Dict[str, Any]:
    """
    Validates PersonalServer Blueprint schema:
    services:
      - type: web
        name: <app_name>
        runtime: docker
        rootDir: .
        dockerfile: ./Dockerfile
        route: /<app_name>
        envVars:
          - key: KEY_NAME
            sync: false
    """
    if apps_db is None:
        apps_db = {"apps": {}}

    if isinstance(blueprint_input, str):
        data = parse_yaml_or_json(blueprint_input)
    elif isinstance(blueprint_input, dict):
        data = blueprint_input
    else:
        raise ValueError("Blueprint must be a YAML/JSON string or an object.")

    services = data.get("services")
    if not services or not isinstance(services, list) or len(services) == 0:
        raise ValueError("Blueprint must define at least one service under 'services'.")

    svc = services[0]
    if not isinstance(svc, dict):
        raise ValueError("Service definition must be an object.")

    svc_type = str(svc.get("type", "web")).strip().lower()
    if svc_type != "web":
        raise ValueError(f"Unsupported service type '{svc_type}'. Only 'web' is supported in this phase.")

    svc_name = str(svc.get("name", "")).strip()
    if not svc_name or not re.match(r'^[a-zA-Z0-9_-]+$', svc_name):
        raise ValueError("Service name must be non-empty and contain only alphanumeric characters, dashes, and underscores.")

    runtime = str(svc.get("runtime", "docker")).strip().lower()
    supported_runtimes = {"docker", "python", "node", "nodejs", "static", "web", "auto", "udocker"}
    if runtime not in supported_runtimes:
        raise ValueError(f"Unsupported runtime '{runtime}'. Supported: {', '.join(sorted(supported_runtimes))}.")
    if runtime in ("python", "node", "nodejs", "static", "web", "auto"):
        runtime = "docker"

    root_dir = str(svc.get("rootDir") or ".").strip().replace("\\", "/")
    if root_dir.startswith("/") or ".." in root_dir:
        raise ValueError("rootDir must be a relative path and cannot escape repository root.")

    dockerfile = str(svc.get("dockerfile") or "Dockerfile").strip().replace("\\", "/")
    if dockerfile.startswith("/") or ".." in dockerfile:
        raise ValueError("dockerfile must be a relative path within rootDir.")

    # Route validation
    route_path = svc.get("route")
    route_obj = None
    if route_path:
        route_dict = {"enabled": True, "type": "path", "path": route_path, "strip_prefix": True, "public_access": True}
        route_obj = validate_app_route(route_dict, apps_db, current_app_id)

    # Environment variables validation
    raw_env_vars = svc.get("envVars") or []
    validated_env_vars = []
    if isinstance(raw_env_vars, list):
        for ev in raw_env_vars:
            if isinstance(ev, dict) and "key" in ev:
                k = str(ev["key"]).strip()
                if not re.match(r'^[a-zA-Z_][a-zA-Z0-9_]*$', k):
                    raise ValueError(f"Invalid environment variable name '{k}'.")
                validated_env_vars.append({"key": k, "sync": bool(ev.get("sync", False))})
            elif isinstance(ev, str):
                k = ev.strip()
                if not re.match(r'^[a-zA-Z_][a-zA-Z0-9_]*$', k):
                    raise ValueError(f"Invalid environment variable name '{k}'.")
                validated_env_vars.append({"key": k, "sync": False})

    sanitized_blueprint = {
        "version": "1.0",
        "services": [
            {
                "type": "web",
                "name": svc_name,
                "runtime": "docker",
                "rootDir": root_dir,
                "dockerfile": dockerfile,
                "route": route_obj.get("path") if route_obj else f"/{svc_name.lower()}",
                "envVars": validated_env_vars
            }
        ]
    }
    return sanitized_blueprint


def normalize_root_directory(root_directory: Optional[str]) -> str:
    """Normalize user-supplied repo root directory so '/backend' becomes 'backend'.

    Leading slashes are stripped so Path(repo_dir) / root never escapes to host '/'.
    Real parent-directory escapes ('..') are still rejected by resolved.relative_to().
    """
    raw = str(root_directory or ".").strip().replace("\\", "/")
    while raw.startswith("/"):
        raw = raw[1:]
    while raw.startswith("./"):
        raw = raw[2:]
    raw = raw.rstrip("/")
    return raw if raw else "."


def _dockerfile_needs_repo_root(df_path: Path) -> bool:
    """Return True if a subdir Dockerfile copies paths relative to repo root."""
    try:
        text = df_path.read_text(encoding="utf-8", errors="replace")
    except Exception:
        return False
    sub_name = df_path.parent.name
    for line in text.splitlines():
        s = line.strip()
        if not s.upper().startswith("COPY "):
            continue
        if f" {sub_name} " in s or f" {sub_name}/" in s or s.startswith("COPY requirements.txt") or s.startswith("COPY database"):
            return True
    return False


def _parse_render_yaml(text: str, repo_name: str) -> Optional[Dict[str, Any]]:
    """Minimal pure-stdlib parser for Render's render.yaml service definitions."""
    services = []
    cur: Optional[Dict[str, Any]] = None
    cur_env: Optional[Dict[str, Any]] = None
    in_env_vars = False

    for raw in text.splitlines():
        line = raw.rstrip()
        stripped = line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        indent = len(line) - len(line.lstrip(" "))

        if stripped.startswith("- type:"):
            if cur:
                services.append(cur)
            cur = {
                "type": stripped.split(":", 1)[1].strip(),
                "name": repo_name,
                "runtime": "python",
                "rootDir": ".",
                "envVars": [],
            }
            cur_env = None
            in_env_vars = False
            continue
        if cur is None:
            continue

        if stripped == "envVars:":
            in_env_vars = True
            cur_env = None
            continue

        if in_env_vars:
            if stripped.startswith("- key:"):
                cur_env = {"key": stripped.split(":", 1)[1].strip().strip("\"'")}
                cur["envVars"].append(cur_env)
                continue
            if cur_env is not None and indent >= 6 and ":" in stripped:
                ek, ev = stripped.split(":", 1)
                ek = ek.strip()
                ev = ev.strip().strip("\"'")
                if ek == "value":
                    cur_env["value"] = ev
                elif ek == "sync":
                    cur_env["sync"] = ev.lower() == "true"
                continue
            if indent <= 4:
                in_env_vars = False
                cur_env = None

        if ":" in stripped:
            k, v = stripped.split(":", 1)
            k = k.strip()
            v = v.strip().strip("\"'")
            if k in ("name", "runtime", "env", "buildCommand", "startCommand", "healthCheckPath", "dockerfilePath", "dockerContext"):
                if k == "env":
                    cur["runtime"] = v
                else:
                    cur[k] = v
            elif k == "rootDir":
                cur["rootDir"] = normalize_root_directory(v)

    if cur:
        services.append(cur)
    if not services:
        return None
    for s in services:
        s.setdefault("route", f"/{s.get('name', repo_name)}")
    return {"version": "1.0", "source": "render.yaml", "services": services}


def fetch_github_source(
    app_id: str,
    repository: str,
    branch: str = "main",
    root_directory: str = ".",
    commit_sha: Optional[str] = None,
    dockerfile_path: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Fetches GitHub source repository into sandboxed application storage directory:
    storage/applications/<app_id>/source/
    Ensures safe unpacking and zero path traversal.
    Supports branch names, commit SHAs, and native Python applications.
    """
    if not re.match(r'^[a-zA-Z0-9_.-]+/[a-zA-Z0-9_.-]+$', repository.strip()):
        raise ValueError("Invalid repository format. Expected 'owner/repository'.")

    branch = branch.strip() or "main"
    if not re.match(r'^[a-zA-Z0-9_./-]+$', branch) or ".." in branch:
        raise ValueError("Invalid branch name.")

    target_source_dir, app_base = resolve_safe_app_storage_path(app_id, "source")
    target_source_dir.mkdir(parents=True, exist_ok=True)

    # Check local test fixture directories (e.g. tests/fixtures/sample_repo)
    repo_leaf = repository.split("/")[-1]
    fixture_dir = BASE_DIR / "tests" / "fixtures" / repo_leaf
    resolved_commit = commit_sha.strip() if commit_sha else ("main" if branch == "main" else branch)

    try:
        from common.dns_utils import enable_dns_fallback
        enable_dns_fallback()
    except Exception:
        pass

    if fixture_dir.exists() and fixture_dir.is_dir():
        shutil.copytree(fixture_dir, target_source_dir, dirs_exist_ok=True)
    else:
        if commit_sha:
            ref_path = commit_sha.strip()
            url = f"https://codeload.github.com/{repository}/tar.gz/{ref_path}"
        elif re.match(r'^[0-9a-fA-F]{40}$', branch):
            url = f"https://codeload.github.com/{repository}/tar.gz/{branch}"
        else:
            url = f"https://codeload.github.com/{repository}/tar.gz/refs/heads/{branch}"

        def _download_github_tarball(download_url: str) -> bytes:
            req = urllib.request.Request(download_url, headers={"User-Agent": "PersonalServer-SourceDeployer/1.0"})
            try:
                with urllib.request.urlopen(req, timeout=30) as resp:
                    return resp.read()
            except urllib.error.HTTPError:
                raise
            except urllib.error.URLError as e:
                if "unknown url type" not in str(e.reason).lower():
                    raise
                import shutil as _shutil
                import subprocess as _subprocess
                curl_bin = _shutil.which("curl")
                if not curl_bin:
                    raise
                proc = _subprocess.run(
                    [curl_bin, "-sSL", "-w", "\n__HTTP_CODE__:%{http_code}", "--max-time", "30",
                     "-H", "User-Agent: PersonalServer-SourceDeployer/1.0", download_url],
                    capture_output=True,
                    timeout=35,
                )
                if proc.returncode != 0:
                    raise urllib.error.URLError(proc.stderr.decode("utf-8", "ignore").strip() or f"curl failed ({proc.returncode})")
                marker = b"\n__HTTP_CODE__:"
                raw = proc.stdout
                if marker in raw:
                    body, code_raw = raw.rsplit(marker, 1)
                    try:
                        code = int(code_raw.strip())
                    except ValueError:
                        code = 0
                    if code >= 400:
                        raise urllib.error.HTTPError(download_url, code, f"HTTP {code}", None, None)
                    return body
                return raw

        try:
            import io
            import tarfile
            tar_bytes = _download_github_tarball(url)
            tar_fp = io.BytesIO(tar_bytes)
            with tarfile.open(fileobj=tar_fp, mode="r:gz") as tar:
                members = tar.getmembers()
                if not members:
                    raise ValueError("Empty repository archive.")
                top_name = members[0].name.split("/")[0]
                root_prefix = top_name + "/"
                if "-" in top_name:
                    cand_sha = top_name.split("-")[-1]
                    if cand_sha and re.match(r'^[0-9a-fA-F]{7,40}$', cand_sha):
                        resolved_commit = cand_sha

                for member in members:
                    rel_path = member.name[len(root_prefix):] if member.name.startswith(root_prefix) else member.name
                    if not rel_path or rel_path.startswith("/") or ".." in rel_path:
                        continue
                    member.name = rel_path
                    dest_path = (target_source_dir / rel_path).resolve()
                    dest_path.relative_to(target_source_dir)
                    tar.extract(member, path=target_source_dir)
        except urllib.error.HTTPError as e:
            if e.code == 404:
                target_desc = f"commit '{commit_sha}'" if commit_sha else f"branch '{branch}'"
                raise RuntimeError(f"Repository '{repository}' or {target_desc} not found on GitHub (404).")
            raise RuntimeError(f"GitHub returned HTTP {e.code}: {e.reason}")
        except urllib.error.URLError as e:
            raise RuntimeError(f"Failed to connect to GitHub: {e.reason}")
        except Exception as e:
            raise RuntimeError(f"Failed to fetch GitHub repository '{repository}': {e}")

    # Normalize leading '/' so '/backend' never escapes to host root '/backend'
    root_directory = normalize_root_directory(root_directory)
    resolved_root = (target_source_dir / root_directory).resolve()
    try:
        resolved_root.relative_to(target_source_dir)
    except ValueError:
        raise ValueError("Access Denied: rootDirectory escapes source repository.")

    blueprint = None
    bp_file = resolved_root / "personalserver.yaml"
    if not bp_file.exists():
        bp_file = resolved_root / "personalserver.yml"

    render_file = resolved_root / "render.yaml"
    if not render_file.exists():
        render_file = resolved_root / "render.yml"
    if not render_file.exists():
        root_render = target_source_dir / "render.yaml"
        if root_render.exists():
            render_file = root_render

    is_blueprint_file = bp_file.exists()
    is_render_file = (not is_blueprint_file) and render_file.exists()

    # Check explicit dockerfile_path, then resolved_root/Dockerfile, then common subdirs
    clean_df = normalize_root_directory(dockerfile_path or "Dockerfile")
    if clean_df == ".":
        clean_df = "Dockerfile"
    dockerfile_file = (resolved_root / clean_df)
    if not dockerfile_file.exists():
        dockerfile_file = (target_source_dir / clean_df)

    recommended_root = root_directory
    recommended_df = clean_df
    if not dockerfile_file.exists() and root_directory == ".":
        for cand in ("backend/Dockerfile", "server/Dockerfile", "api/Dockerfile"):
            cand_path = target_source_dir / cand
            if cand_path.exists():
                dockerfile_file = cand_path
                recommended_df = cand
                if _dockerfile_needs_repo_root(cand_path):
                    recommended_root = "."
                else:
                    recommended_root = str(cand_path.parent.relative_to(target_source_dir)).replace("\\", "/")
                break
    elif dockerfile_file.exists() and root_directory != ".":
        if _dockerfile_needs_repo_root(dockerfile_file):
            recommended_root = "."
            recommended_df = str(dockerfile_file.relative_to(target_source_dir)).replace("\\", "/")

    dockerfile_found = dockerfile_file.exists()
    if dockerfile_found:
        try:
            recommended_df = str(dockerfile_file.resolve().relative_to(target_source_dir)).replace("\\", "/")
        except ValueError:
            pass

    app_name = repository.split("/")[-1].lower().replace(".", "-")
    if is_blueprint_file:
        try:
            blueprint = parse_and_validate_blueprint(bp_file.read_text(encoding="utf-8"))
        except Exception as e:
            raise ValueError(f"Invalid blueprint file {bp_file.name}: {e}")
    elif is_render_file:
        parsed_render = _parse_render_yaml(render_file.read_text(encoding="utf-8", errors="replace"), app_name)
        if parsed_render:
            blueprint = parsed_render
            if dockerfile_found:
                blueprint["services"][0]["dockerfile"] = recommended_df
                blueprint["services"][0]["rootDir"] = recommended_root
    elif (resolved_root / "app.py").exists() or (resolved_root / "main.py").exists() or (resolved_root / "server.py").exists():
        blueprint = {
            "version": "1.0",
            "services": [
                {
                    "type": "web",
                    "name": app_name,
                    "runtime": "python",
                    "rootDir": recommended_root,
                    "route": f"/{app_name}",
                    "envVars": []
                }
            ]
        }
    elif dockerfile_found:
        blueprint = {
            "version": "1.0",
            "services": [
                {
                    "type": "web",
                    "name": app_name,
                    "runtime": "docker",
                    "rootDir": recommended_root,
                    "dockerfile": recommended_df,
                    "route": f"/{app_name}",
                    "envVars": []
                }
            ]
        }
    else:
        raise ValueError("No 'personalserver.yaml' blueprint, 'render.yaml', 'Dockerfile', or Python entrypoint (app.py/main.py) found in repository.")

    return {
        "status": "fetched",
        "repository": repository,
        "branch": branch,
        "root_directory": recommended_root,
        "dockerfile_path": recommended_df if dockerfile_found else "",
        "commit": resolved_commit[:8] if resolved_commit else "latest",
        "commit_full": resolved_commit if resolved_commit else "latest",
        "source_dir": str(target_source_dir),
        "blueprint": blueprint,
        "has_blueprint": is_blueprint_file,
        "has_render_yaml": is_render_file,
        "dockerfile_found": dockerfile_found
    }


def mask_app_record(app: Optional[Dict[str, Any]], reveal_secrets: bool = False) -> Optional[Dict[str, Any]]:
    """Returns a sanitized copy of application record with secret environment variables masked."""
    if not app or not isinstance(app, dict):
        return app
    app_copy = json.loads(json.dumps(app))

    # Mask env_vars object
    env_vars = app_copy.get("env_vars") or {}
    if isinstance(env_vars, dict):
        masked_env = {}
        for k, v in env_vars.items():
            if isinstance(v, dict):
                is_sec = bool(v.get("is_secret", True if any(s in k.lower() for s in ("key", "secret", "password", "token", "auth")) else False))
                val = v.get("value", "")
                masked_env[k] = {
                    "value": val if (reveal_secrets or not is_sec) else "********",
                    "is_secret": is_sec
                }
            else:
                is_sec = bool(any(s in k.lower() for s in ("key", "secret", "password", "token", "auth")))
                masked_env[k] = {
                    "value": str(v) if (reveal_secrets or not is_sec) else "********",
                    "is_secret": is_sec
                }
        app_copy["env_vars"] = masked_env

    # Mask legacy env dict
    raw_env = app_copy.get("env") or {}
    if isinstance(raw_env, dict):
        masked_raw = {}
        for k, v in raw_env.items():
            is_sec = bool(any(s in k.lower() for s in ("key", "secret", "password", "token", "auth")))
            masked_raw[k] = str(v) if (reveal_secrets or not is_sec) else "********"
        app_copy["env"] = masked_raw

    # Mask webhook secret
    wh = app_copy.get("webhook")
    if isinstance(wh, dict) and "secret" in wh and not reveal_secrets:
        wh_masked = dict(wh)
        wh_masked["secret"] = "••••••••"
        app_copy["webhook"] = wh_masked

    # Attach dynamic public URL from centralized PlatformConfig
    route = app_copy.get("route")
    if route and isinstance(route, dict) and route.get("enabled"):
        app_copy["public_url"] = get_platform_config().get_app_public_url(route.get("path"))
    else:
        app_copy["public_url"] = "-"

    return app_copy


__all__ = [
    "RESERVED_ROUTES",
    "resolve_safe_app_storage_path",
    "allocate_host_port",
    "validate_app_route",
    "parse_yaml_or_json",
    "parse_and_validate_blueprint",
    "fetch_github_source",
    "mask_app_record",
]
