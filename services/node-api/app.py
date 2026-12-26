#!/usr/bin/env python3
"""
PersonalServer Node API & Web Operations Subsystem
=================================================
Hosts the Node API (:8080), Operations Web Interface,
and Restricted Local Storage Subsystem (~/PersonalServer/storage/).
"""

import os
import sys
import json
import re
import shutil
import hmac
import shlex
import urllib.request
import urllib.parse
import urllib.error
import subprocess
import threading
import time
import socket
import secrets
import zipfile
import tempfile
import shutil
from http.server import BaseHTTPRequestHandler, HTTPServer, ThreadingHTTPServer
from pathlib import Path
from datetime import datetime, timezone

HOST = "0.0.0.0"
PORT = 8080
# File upload size limit: None indicates unlimited (constrained only by available storage capacity)
# Can optionally be capped via the MAX_UPLOAD_BYTES environment variable (in bytes)
MAX_UPLOAD_BYTES = int(os.environ.get("MAX_UPLOAD_BYTES")) if os.environ.get("MAX_UPLOAD_BYTES") else None

# CCTV streaming viewer reference counter & lock (for automatic on-demand hardware release)
_active_stream_viewers = 0
_cctv_stream_lock = threading.Lock()

BASE_DIR = Path(__file__).resolve().parent.parent.parent
sys.path.insert(0, str(BASE_DIR))
sys.path.insert(0, str(Path(__file__).resolve().parent))
from gateway_mixin import GatewayMixin
from hardware_mixin import HardwareMixin
from storage_mixin import StorageMixin
import mimetypes
from common.time_utils import get_current_iso_timestamp
from common.crypto_utils import constant_time_compare
from common.storage_utils import (
    resolve_safe_path,
    sanitize_relative_path,
    get_unique_conflict_path,
)
from config.platform_config import get_platform_config
from controller.stores.shares_store import (
    load_shares_db,
    save_shares_db,
    get_share_by_id,
    find_active_share,
    find_active_folder_share_for_path,
    create_share,
    revoke_share,
)
from config.structured_logger import (
    extract_correlation_id,
    generate_correlation_id,
    redact_sensitive_text,
    redact_sensitive_data
)
CONFIG_FILE = BASE_DIR / "config" / "node.conf"
CONFIG_JSON = BASE_DIR / "config" / "node.json"
SECRETS_DIR = BASE_DIR / "config" / "secrets"
RUNTIME_DIR = BASE_DIR / "runtime"
AUTH_TOKEN_FILE = SECRETS_DIR / "auth.token"
STORAGE_ROOT = (BASE_DIR / "storage").resolve()
STATIC_DIR = (Path(__file__).resolve().parent / "static").resolve()

DEFAULT_CONTROLLER_URL = os.environ.get("PERSONALSERVER_CONTROLLER_URL", "http://127.0.0.1:8000")
DEFAULT_ROUTER_URL = os.environ.get("PERSONALSERVER_ROUTER_URL", "http://127.0.0.1:8088")
_CACHED_ACTIVE_CONTROLLER_URL = None
_CONTROLLER_URL_LOCK = threading.Lock()


class ProxyRedirectHandler(urllib.request.HTTPRedirectHandler):
    """Prevents proxy from auto-following redirects so they can be rewritten/forwarded to client."""
    def http_error_301(self, req, fp, code, msg, headers):
        return fp
    def http_error_302(self, req, fp, code, msg, headers):
        return fp
    def http_error_303(self, req, fp, code, msg, headers):
        return fp
    def http_error_307(self, req, fp, code, msg, headers):
        return fp
    def http_error_308(self, req, fp, code, msg, headers):
        return fp


PROXY_OPENER = urllib.request.build_opener(ProxyRedirectHandler)

DEFAULT_KNOWN_NODES = {}


def resolve_target_node_endpoint(node_param):
    if not node_param:
        return True, None
    param_str = str(node_param).strip()
    config = load_config()
    local_id = config.get("NODE_ID", config.get("node_id", ""))
    local_name = config.get("NODE_NAME", config.get("name", ""))

    # If explicitly referring to local node or cluster/auto defaults
    if param_str.lower() in ("local", "self", "local_node", "auto", "cluster", "all", "default", "none", "null") or (local_id and param_str == local_id) or (local_name and param_str == local_name):
        return True, None

    if param_str in DEFAULT_KNOWN_NODES:
        return False, DEFAULT_KNOWN_NODES[param_str].get("endpoint")

    # Dynamic lookup from controller to prevent arbitrary SSRF
    try:
        controller_url = get_configured_controller_url()
        req = urllib.request.Request(f"{controller_url}/nodes", headers={"User-Agent": "PersonalServer-NodeAPI/1.0"})
        with urllib.request.urlopen(req, timeout=2) as resp:
            data = json.loads(resp.read().decode("utf-8"))
            for n in data.get("nodes", []):
                if n.get("status") == "REMOVED":
                    continue
                nid = n.get("node_id", "")
                nname = n.get("name", "")
                if param_str in (nid, nname):
                    if nid == local_id or nname == local_name:
                        return True, None
                    if (n.get("status") or "").upper() == "OFFLINE":
                        return False, "OFFLINE"
                    caps = n.get("capabilities", {})
                    if isinstance(caps, dict) and caps.get("storage") is False:
                        return False, "UNSUPPORTED"
                    endpoint = n.get("endpoint")
                    if endpoint:
                        return False, endpoint
                    node_ip = n.get("ip") or n.get("tailscale_ip") or n.get("host")
                    port = n.get("port", 8080)
                    if node_ip:
                        if node_ip in ("127.0.0.1", "localhost", "0.0.0.0") and port == 8080 and nid == local_id:
                            return True, None
                        return False, f"http://{node_ip}:{port}"
    except Exception:
        pass

    # Reject unknown or arbitrary target
    return False, "INVALID"


def get_cluster_storage_nodes():
    config = load_config()
    controller_url = get_configured_controller_url()
    local_node_id = config.get("NODE_ID", config.get("node_id", "server-5387a86bf36116b1"))
    local_node_name = config.get("NODE_NAME", config.get("name", "vivo-y31"))

    local_sys = get_system_info()
    local_storage = local_sys.get("storage", {})

    nodes_result = []

    try:
        req = urllib.request.Request(f"{controller_url}/nodes", headers={"User-Agent": "PersonalServer-NodeAPI/1.0"})
        with urllib.request.urlopen(req, timeout=3) as resp:
            data = json.loads(resp.read().decode("utf-8"))
            for n in data.get("nodes", []):
                if n.get("status") == "REMOVED":
                    continue
                nid = n.get("node_id", "")
                nname = n.get("name", nid)
                is_local = (nid == local_node_id or nname == local_node_name)

                caps = n.get("capabilities", {})
                storage_supported = True
                if isinstance(caps, dict) and caps.get("storage") is False:
                    storage_supported = False

                storage_obj = {}
                if is_local:
                    storage_obj = local_storage
                else:
                    hb_sys = n.get("last_heartbeat", {}).get("system", {})
                    hb_st = hb_sys.get("storage", {})
                    if isinstance(hb_st, dict) and hb_st.get("total"):
                        storage_obj = hb_st
                    elif isinstance(hb_st, str) and "/" in hb_st:
                        try:
                            used_val, rest = hb_st.split("/", 1)
                            total_val = rest.split()[0] if " " in rest else rest
                            pct_val = rest.split("(")[1].rstrip(")") if "(" in rest else ""
                            avail_val = "-"
                            try:
                                def _sz_b(s):
                                    s = str(s).strip().upper()
                                    for suf, m in (("TB", 1024**4), ("T", 1024**4), ("GB", 1024**3), ("G", 1024**3), ("MB", 1024**2), ("M", 1024**2), ("KB", 1024), ("K", 1024)):
                                        if s.endswith(suf):
                                            return float(s[:-len(suf)]) * m
                                    return float(s)
                                diff_b = max(0.0, _sz_b(total_val) - _sz_b(used_val))
                                if diff_b >= 1024**3:
                                    avail_val = f"{diff_b / (1024**3):.1f}G"
                                elif diff_b >= 1024**2:
                                    avail_val = f"{diff_b / (1024**2):.0f}M"
                            except Exception:
                                pass
                            storage_obj = {
                                "total": total_val,
                                "used": used_val,
                                "available": avail_val,
                                "used_percent": pct_val
                            }
                        except Exception:
                            storage_obj = {"raw": hb_st}
                    else:
                        st_gb = n.get("resources", {}).get("storage_gb", 0)
                        storage_obj = {
                            "total": f"{st_gb}G" if st_gb else "N/A",
                            "used": "N/A",
                            "available": f"{st_gb}G" if st_gb else "N/A",
                            "used_percent": "N/A"
                        }

                nodes_result.append({
                    "node_id": nid,
                    "name": nname,
                    "role": n.get("role", "compute"),
                    "status": n.get("status", "UNKNOWN"),
                    "last_seen": n.get("last_seen") or n.get("last_heartbeat", {}).get("timestamp") or "",
                    "is_local": is_local,
                    "storage_supported": storage_supported,
                    "storage": storage_obj
                })
    except Exception:
        nodes_result = [{
            "node_id": local_node_id,
            "name": local_node_name,
            "role": config.get("NODE_ROLE", "compute"),
            "status": "ONLINE",
            "is_local": True,
            "storage": local_storage
        }]

    return {"nodes": nodes_result, "count": len(nodes_result)}


def ensure_storage_root():
    """Ensure the restricted storage root directory exists."""
    STORAGE_ROOT.mkdir(parents=True, exist_ok=True)
    try:
        os.chmod(STORAGE_ROOT, 0o700)
    except Exception:
        pass
    return STORAGE_ROOT


def get_controller_auth_token():
    """Load enrollment token or node auth token for controller communication."""
    try:
        reg_file = RUNTIME_DIR / "registration.json"
        if reg_file.exists():
            with open(reg_file, "r", encoding="utf-8") as f:
                reg_data = json.load(f)
                if reg_data.get("auth_token"):
                    return reg_data["auth_token"].strip()
    except Exception:
        pass

    enrollment_file = SECRETS_DIR / "enrollment.token"
    if enrollment_file.exists():
        try:
            token = enrollment_file.read_text(encoding="utf-8").strip()
            if token:
                return token
        except Exception:
            pass
    return get_auth_token()


def get_auth_token():
    """Load or generate storage/web authentication token."""
    SECRETS_DIR.mkdir(parents=True, exist_ok=True)
    if AUTH_TOKEN_FILE.exists():
        try:
            token = AUTH_TOKEN_FILE.read_text(encoding="utf-8").strip()
            if token:
                return token
        except Exception:
            pass
    
    # Check node.conf
    conf = load_config()
    if conf.get("AUTH_TOKEN"):
        return conf.get("AUTH_TOKEN")
    
    # Generate default
    import secrets
    token = secrets.token_hex(20)
    try:
        AUTH_TOKEN_FILE.write_text(token + "\n", encoding="utf-8")
        os.chmod(AUTH_TOKEN_FILE, 0o600)
    except Exception:
        pass
    return token


def load_config():
    config = {}
    if CONFIG_JSON.exists():
        try:
            with open(CONFIG_JSON, "r", encoding="utf-8") as f:
                config = json.load(f)
        except Exception:
            pass

    if CONFIG_FILE.exists():
        try:
            with open(CONFIG_FILE, "r", encoding="utf-8") as file:
                for line in file:
                    line = line.strip()
                    if not line or line.startswith("#"):
                        continue
                    if "=" in line:
                        key, value = line.split("=", 1)
                        config[key.strip()] = value.strip()
        except Exception:
            pass

    return config


def get_configured_controller_url():
    """Resolves controller URL following registration state, controller.json, config, or default."""
    try:
        reg_file = RUNTIME_DIR / "registration.json"
        if reg_file.exists():
            with open(reg_file, "r", encoding="utf-8") as f:
                reg_state = json.load(f)
                if reg_state.get("controller_url"):
                    return reg_state["controller_url"].rstrip("/")
    except Exception:
        pass

    try:
        ctrl_json = BASE_DIR / "config" / "controller.json"
        if ctrl_json.exists():
            with open(ctrl_json, "r", encoding="utf-8") as f:
                cj = json.load(f)
                if cj.get("url"):
                    return cj["url"].rstrip("/")
    except Exception:
        pass

    config = load_config()
    if config.get("CONTROLLER_URL"):
        return config["CONTROLLER_URL"].rstrip("/")

    return DEFAULT_CONTROLLER_URL.rstrip("/")


def command(cmd):
    """Safely executes an administrative command without shell interpretation."""
    try:
        if isinstance(cmd, str):
            cmd_args = shlex.split(cmd)
        else:
            cmd_args = list(cmd)
        return subprocess.check_output(
            cmd_args,
            shell=False,
            text=True,
            stderr=subprocess.DEVNULL
        ).strip()
    except Exception:
        return ""


def get_system_info():
    try:
        cpu_cores = os.cpu_count() or 1
    except Exception:
        cpu_cores = 1

    try:
        load_average = list(os.getloadavg())
    except (AttributeError, OSError):
        uptime_output = command("uptime")
        load_match = re.search(
            r"load average:\s*([\d.]+),\s*([\d.]+),\s*([\d.]+)",
            uptime_output
        )
        if load_match:
            load_average = [
                float(load_match.group(1)),
                float(load_match.group(2)),
                float(load_match.group(3))
            ]
        else:
            load_average = [0.0, 0.0, 0.0]

    memory_output = command("free -h")
    memory = {"total": "N/A", "used": "N/A", "available": "N/A"}
    for line in memory_output.splitlines():
        if line.startswith("Mem:"):
            parts = line.split()
            if len(parts) >= 7:
                memory = {"total": parts[1], "used": parts[2], "available": parts[6]}
            elif len(parts) >= 4:
                memory = {"total": parts[1], "used": parts[2], "available": parts[3]}

    storage = {"total": "N/A", "used": "N/A", "available": "N/A", "used_percent": "N/A"}
    try:
        ensure_storage_root()
        usage = shutil.disk_usage(str(STORAGE_ROOT))
        total_gb = usage.total / (1024 ** 3)
        used_gb = usage.used / (1024 ** 3)
        free_gb = usage.free / (1024 ** 3)
        pct = (usage.used / usage.total * 100) if usage.total > 0 else 0
        storage = {
            "total": f"{total_gb:.1f}G",
            "used": f"{used_gb:.1f}G",
            "available": f"{free_gb:.1f}G",
            "used_percent": f"{pct:.0f}%"
        }
    except Exception:
        pass

    try:
        from config.node_telemetry import collect_comprehensive_telemetry
        telem = collect_comprehensive_telemetry()
    except Exception:
        telem = {}

    return {
        "cpu_cores": cpu_cores,
        "load_average": load_average,
        "memory": memory,
        "storage": storage,
        "battery": telem.get("battery", {}),
        "network": telem.get("network", {}),
        "cpu_details": telem.get("cpu_details", {}),
        "thermals": telem.get("thermals", {})
    }


def get_health(correlation_id=None):
    config = load_config()
    release_info = {}
    release_state_file = RUNTIME_DIR / "release_state.json"
    if release_state_file.exists():
        try:
            with open(release_state_file, "r", encoding="utf-8") as rf:
                s = json.load(rf)
                release_info = {
                    "installed_commit": s.get("installed_commit"),
                    "installed_branch": s.get("installed_branch"),
                    "channel": s.get("channel", "release/stable"),
                    "status": s.get("status", "INSTALLED"),
                    "update_available": s.get("target_commit") is not None and s.get("target_commit") != s.get("installed_commit")
                }
        except Exception:
            pass
    return {
        "status": "online",
        "node": {
            "id": config.get("NODE_ID", config.get("node_id", "unknown")),
            "name": config.get("NODE_NAME", config.get("name", "unknown")),
            "role": config.get("NODE_ROLE", config.get("role", "compute"))
        },
        "release": release_info,
        "system": get_system_info(),
        "correlation_id": correlation_id or generate_correlation_id(),
        "timestamp": get_current_iso_timestamp()
    }


def resolve_safe_storage_path(relative_path_str: str) -> Path:
    """
    Strictly resolves and validates path within STORAGE_ROOT.
    Rejects path traversal, absolute path escapes, null bytes, symlink escape,
    and outside directory access.
    """
    ensure_storage_root()
    return resolve_safe_path(STORAGE_ROOT, relative_path_str)


RESERVED_STORAGE_ROUTES = {
    "nodes", "list", "download", "usage", "share", "shares",
    "s", "mkdir", "upload", "rename", "preview", "preview-doc",
    "recent", "large", "pins", "shortcuts", "trash", "replicas",
    "apps", "bulk", "replication", "cluster"
}


class _ModuleProxy:
    """Exposes module globals dynamically even when loaded via importlib without sys.modules registration."""
    def __init__(self, ns):
        super().__setattr__("_ns", ns)

    def __getattr__(self, name):
        return self._ns[name]

    def __setattr__(self, name, value):
        self._ns[name] = value


_THIS_MODULE = _ModuleProxy(globals())


class NodeAPIHandler(StorageMixin, HardwareMixin, GatewayMixin, BaseHTTPRequestHandler):
    """Unified Node API HTTP request handler delegating to modular domain mixins."""

    def _app(self):
        """Returns this module proxy so mixins honor dynamic test monkeypatches."""
        return _THIS_MODULE

    def send_json(self, status_code, data):
        corr_id = getattr(self, "current_correlation_id", None) or extract_correlation_id(self.headers)
        if corr_id and isinstance(data, dict) and "correlation_id" not in data:
            data["correlation_id"] = corr_id
        body = json.dumps(data, indent=2).encode("utf-8")
        self.send_response(status_code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        if corr_id:
            self.send_header("X-Correlation-ID", corr_id)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Auth-Token, X-Correlation-ID, X-Request-ID")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS")
        self.end_headers()
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, TimeoutError, socket.timeout):
            self.close_connection = True

    def get_public_base_url(self):
        try:
            pcfg = get_platform_config()
            if pcfg and pcfg.admin_url:
                return pcfg.admin_url.rstrip("/")
        except Exception:
            pass
        host_hdr = self.headers.get("Host", "")
        if host_hdr:
            proto = "https" if (self.headers.get("X-Forwarded-Proto") == "https" or "server." in host_hdr) else "http"
            return f"{proto}://{host_hdr}"
        return "https://server.akshatsahay.in"

    def do_OPTIONS(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        if path.startswith("/demo-app/") or path.startswith("/recallflow/") or path.startswith("/apps/"):
            content_len = int(self.headers.get("Content-Length", 0))
            body_bytes = self.rfile.read(content_len) if content_len > 0 else None
            self.proxy_to_router("OPTIONS", self.path, body_bytes=body_bytes)
            return
        self.send_response(204)
        self.send_header("Content-Length", "0")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Auth-Token, X-Correlation-ID, X-Request-ID")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS")
        self.end_headers()

    def check_auth(self, require_explicit: bool = False):
        """Token and origin check for administrative storage endpoints."""
        expected_token = get_auth_token()
        controller_token = get_controller_auth_token()
        auth_header = self.headers.get("Authorization", "")
        token = ""
        if auth_header.startswith("Bearer "):
            token = auth_header[7:].strip()
        if not token:
            token = self.headers.get("X-Auth-Token", "").strip()

        # Strict Cloudflare Access authentication verification:
        # NEVER trust Cf-Access-Authenticated-User-Email alone.
        # If ANY Cloudflare or forged email header is present, require a verified RS256 JWT.
        cf_jwt = (self.headers.get("Cf-Access-Jwt-Assertion") or "").strip()
        cf_email = (self.headers.get("Cf-Access-Authenticated-User-Email") or "").strip()
        is_proxied_public = bool(
            self.headers.get("Cf-Ray")
            or self.headers.get("CF-Connecting-IP")
            or self.headers.get("Cf-Connecting-Ip")
            or cf_email
            or cf_jwt
        )
        if is_proxied_public:
            if cf_jwt:
                try:
                    from config.warnings_engine import verify_cf_access_jwt
                    ok_jwt, _claims, _reason = verify_cf_access_jwt(cf_jwt)
                    if ok_jwt:
                        return True
                except Exception:
                    pass
            # Also allow valid explicit node-to-node Bearer token even if proxied headers exist
            # (falls through to token check below, then denies if missing/invalid).

        # If token matches configured auth token, registered controller token, or cluster enrollment token
        enrollment_file = SECRETS_DIR / "enrollment.token"
        enrollment_token = ""
        if enrollment_file.exists():
            try:
                enrollment_token = enrollment_file.read_text(encoding="utf-8").strip()
            except Exception:
                pass

        if token and (
            constant_time_compare(token, expected_token)
            or constant_time_compare(token, controller_token)
            or (enrollment_token and constant_time_compare(token, enrollment_token))
        ):
            return True

        # If any Cloudflare/forged header was present without a verified JWT or valid node token, ALWAYS deny
        if is_proxied_public:
            return False

        # If an explicit auth token was supplied but failed validation, deny
        if auth_header or self.headers.get("X-Auth-Token"):
            return False

        # If explicit authentication is required (e.g. unshared files on public file routes)
        if require_explicit:
            return False

        # Allow direct local loopback or Tailscale private mesh access (when not public proxied)
        client_ip = self.client_address[0]
        if not is_proxied_public and (client_ip in ("127.0.0.1", "::1", "localhost") or client_ip.startswith("100.")):
            return True

        # Deny unauthenticated external requests
        return False

    def read_json_body(self):
        try:
            content_len = int(self.headers.get("Content-Length", 0))
            if content_len == 0:
                return {}
            raw = self.rfile.read(content_len).decode("utf-8")
            return json.loads(raw)
        except Exception:
            return None

    def do_GET(self):
        self.current_correlation_id = extract_correlation_id(self.headers)
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        query = urllib.parse.parse_qs(parsed.query)

        # 0. Custom Domain / Path Route Intercept (M6)
        from common.domain_routes import match_custom_domain_route
        if match_custom_domain_route(self.headers.get("Host", ""), path)[0] is not None:
            self.proxy_to_router("GET", self.path)
            return

        if path == "/api/mobile/update/manifest":
            if not self.check_auth(require_explicit=True):
                self.send_json(401, {"error": "Unauthorized: verified Cloudflare Access JWT or node token required", "auth_required": True})
                return
            from config.remote_actions import get_update_manifest
            manifest = get_update_manifest()
            if not manifest:
                self.send_json(404, {"error": "No release APK published yet"})
                return
            self.send_json(200, manifest)
            return

        if path == "/api/mobile/update/apk":
            if not self.check_auth(require_explicit=True):
                self.send_json(401, {"error": "Unauthorized: verified Cloudflare Access JWT or node token required", "auth_required": True})
                return
            from config.remote_actions import APK_FILE
            if not APK_FILE.exists():
                self.send_json(404, {"error": "Release APK not found"})
                return
            data = APK_FILE.read_bytes()
            self.send_response(200)
            self.send_header("Content-Type", "application/vnd.android.package-archive")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Content-Disposition", 'attachment; filename="PersonalServerNativeBridge-release.apk"')
            self.end_headers()
            self.wfile.write(data)
            return

        if path == "/api/mobile/actions/audit":
            if not self.check_auth(require_explicit=True):
                self.send_json(401, {"error": "Unauthorized", "auth_required": True})
                return
            from config.remote_actions import get_audit_log
            self.send_json(200, {"events": get_audit_log()})
            return

        if path == "/api/mobile/alerts":
            from config.warnings_engine import verify_cf_access_jwt, record_login_activity, get_alerts_payload
            jwt_hdr = (self.headers.get("Cf-Access-Jwt-Assertion") or "").strip()
            if jwt_hdr:
                ok, claims, reason = verify_cf_access_jwt(jwt_hdr)
                if not ok:
                    self.send_json(401, {"error": f"Cloudflare Access JWT rejected: {reason}", "auth_required": True})
                    return
                email = str((claims or {}).get("email") or "unknown")
                ip = (self.headers.get("CF-Connecting-IP") or self.client_address[0] or "").strip()
                country = (self.headers.get("CF-IPCountry") or "").strip()
                ua = (self.headers.get("User-Agent") or "").strip()
                src = "app" if ("Alerts" in ua or "Bridge" in ua) else "dashboard"
                record_login_activity(email=email, ip=ip, country=country, user_agent=ua, source=src)
            elif not self.check_auth(require_explicit=True):
                self.send_json(401, {"error": "Unauthorized: verified Cloudflare Access JWT or node token required", "auth_required": True})
                return
            self.send_json(200, get_alerts_payload())
            return

        if path == "/api/health-summary":
            def _rj(fp):
                try:
                    return json.loads(fp.read_text(encoding="utf-8")) if fp.exists() else None
                except Exception:
                    return None
            git_sha = ""
            try:
                res = subprocess.run(["git", "-C", str(BASE_DIR), "rev-parse", "--short", "HEAD"], capture_output=True, text=True, timeout=2)
                if res.returncode == 0:
                    git_sha = (res.stdout or "").strip()
            except Exception:
                pass
            disk_info = {}
            try:
                u = shutil.disk_usage(str(STORAGE_ROOT if STORAGE_ROOT.exists() else BASE_DIR))
                pct = round((u.used / u.total) * 100.0, 1) if u.total > 0 else 0.0
                disk_info = {"used_percent": pct, "free_bytes": u.free, "total_bytes": u.total, "warning": pct >= 80.0, "blocked": pct >= 90.0}
            except Exception:
                pass
            eh = _rj(BASE_DIR / "controller" / "data" / "election_history.json") or {"events": []}
            self.send_json(200, {
                "git_sha": git_sha,
                "disk": disk_info,
                "last_repair": _rj(RUNTIME_DIR / "last_repair.json"),
                "last_backup": _rj(RUNTIME_DIR / "last_backup.json"),
                "adb_repair": _rj(RUNTIME_DIR / "adb_repair.json"),
                "elections_recent": (eh.get("events") or [])[-10:],
            })
            return

        if path == "/manifest.json":
            manifest_file = STATIC_DIR / "manifest.json"
            if manifest_file.exists():
                content = manifest_file.read_bytes()
                self.send_response(200)
                self.send_header("Content-Type", "application/manifest+json; charset=utf-8")
                self.send_header("Content-Length", str(len(content)))
                self.send_header("Cache-Control", "no-cache")
                self.end_headers()
                self.wfile.write(content)
                return

        if path == "/sw.js":
            sw_file = STATIC_DIR / "sw.js"
            if sw_file.exists():
                content = sw_file.read_bytes()
                self.send_response(200)
                self.send_header("Content-Type", "application/javascript; charset=utf-8")
                self.send_header("Content-Length", str(len(content)))
                self.send_header("Service-Worker-Allowed", "/")
                self.send_header("Cache-Control", "no-cache")
                self.end_headers()
                self.wfile.write(content)
                return

        # 1. UI Root
        if path == "/":
            index_file = STATIC_DIR / "index.html"
            if index_file.exists():
                content = index_file.read_bytes()
                self.send_response(200)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(content)))
                self.send_header("Cache-Control", "no-cache, no-store, must-revalidate")
                self.send_header("Pragma", "no-cache")
                self.send_header("Expires", "0")
                self.end_headers()
                try:
                    self.wfile.write(content)
                except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, TimeoutError, socket.timeout):
                    self.close_connection = True
                return
            else:
                self.send_json(200, get_health())
                return

        # 1b. Live CCTV Camera Web Viewer
        if path in ("/live-viewer", "/camera", "/cctv", "/viewer"):
            viewer_file = STATIC_DIR / "live_viewer.html"
            if viewer_file.exists():
                content = viewer_file.read_bytes()
                self.send_response(200)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(content)))
                self.end_headers()
                try:
                    self.wfile.write(content)
                except Exception:
                    self.close_connection = True
                return

        # 2. Static Files (/static/style.css, /static/app.js)
        if path.startswith("/static/"):
            rel_subpath = path[len("/static/"):].lstrip("/").replace("\\", "/")
            try:
                static_root = STATIC_DIR.resolve()
                static_file = (static_root / rel_subpath).resolve()
                static_file.relative_to(static_root)
            except Exception:
                self.send_json(403, {"error": "Invalid static path"})
                return
            rel_name = static_file.name
            if static_file.exists() and static_file.is_file():
                content = static_file.read_bytes()
                content_type = "text/plain"
                if rel_name.endswith(".css"):
                    content_type = "text/css"
                elif rel_name.endswith(".js"):
                    content_type = "application/javascript"
                elif rel_name.endswith(".html"):
                    content_type = "text/html"
                elif rel_name.endswith(".json"):
                    content_type = "application/json"
                elif rel_name.endswith(".apk"):
                    content_type = "application/vnd.android.package-archive"

                self.send_response(200)
                self.send_header("Content-Type", content_type)
                self.send_header("Content-Length", str(len(content)))
                self.send_header("Cache-Control", "no-cache, no-store, must-revalidate")
                self.send_header("Pragma", "no-cache")
                self.send_header("Expires", "0")
                self.end_headers()
                try:
                    self.wfile.write(content)
                except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, TimeoutError, socket.timeout):
                    self.close_connection = True
                return
            else:
                self.send_json(404, {"error": "Static file not found"})
                return

        # 3. Node Health / Status
        if path in ("/health", "/status"):
            self.send_json(200, get_health(self.current_correlation_id))
            return

        # 3b. Node Hardware Capabilities: GET /hardware or /api/hardware
        if self.handle_hardware_get(path, query):
            return

        if self.handle_storage_get(path, query):
            return

        if path == "/api/session":
            cf_email = self.headers.get("Cf-Access-Authenticated-User-Email") or self.headers.get("cf-access-authenticated-user-email")
            is_proxied_public = bool(self.headers.get("Cf-Ray") or self.headers.get("Cf-Connecting-Ip"))
            client_ip = self.client_address[0]
            is_direct_private = not is_proxied_public and (client_ip in ("127.0.0.1", "::1", "localhost") or client_ip.startswith("100."))

            if cf_email:
                self.send_json(200, {
                    "authenticated": True,
                    "user": cf_email,
                    "auth_method": "cloudflare-access"
                })
            elif is_direct_private:
                self.send_json(200, {
                    "authenticated": True,
                    "user": "Local Admin",
                    "auth_method": "tailscale-private"
                })
            else:
                self.send_json(200, {
                    "authenticated": False,
                    "user": "Unauthenticated",
                    "auth_method": "none"
                })
            return

        # 8. Services Status: GET /api/services
        if path == "/api/services":
            controller_url = get_configured_controller_url()
            controller_connected = False
            try:
                with urllib.request.urlopen(f"{controller_url}/health", timeout=2) as r:
                    if r.status == 200:
                        controller_connected = True
            except Exception:
                pass

            self.send_json(200, {
                "node_api": "running",
                "cloudflare": "connected",
                "controller": "connected" if controller_connected else "disconnected"
            })
            return

        # 8a. Live Diagnostics / Hardware & Speed Test: GET /diagnostics or GET /api/diagnostics
        if path in ("/diagnostics", "/api/diagnostics"):
            if not self.check_auth():
                self.send_json(401, {"error": "Unauthorized: Owner authentication required"})
                return
            try:
                from config.node_telemetry import run_live_diagnostics
                config = load_config()
                node_id = config.get("NODE_ID", config.get("node_id", "unknown"))
                diag_res = run_live_diagnostics()
                self.send_json(200, {"node_id": node_id, "diagnostics": diag_res})
            except Exception as e:
                self.send_json(500, {"error": f"Diagnostics error: {e}"})
            return

        # 8a1. Live Call Multiplexed WebSocket: GET /api/nodes/<node_id>/live-call/ws
        norm_path = path.rstrip("/")
        if (norm_path.startswith("/api/nodes/") or norm_path.startswith("/nodes/")) and norm_path.endswith("/live-call/ws"):
            if not self.check_auth():
                self.send_json(401, {"error": "Unauthorized: Owner authentication required"})
                return
            parts = norm_path.strip("/").split("/")
            nid = parts[-3] if len(parts) >= 4 else "local"
            self.proxy_live_call_ws(nid, query)
            return

        # 8a2. Node Diagnostics: GET /api/nodes/<node_id>/diagnostics or /nodes/<node_id>/diagnostics
        if (norm_path.startswith("/api/nodes/") or norm_path.startswith("/nodes/")) and norm_path.endswith("/diagnostics"):
            if not self.check_auth():
                self.send_json(401, {"error": "Unauthorized: Owner authentication required"})
                return
            parts = norm_path.strip("/").split("/")
            nid = parts[-2]
            config = load_config()
            local_id = config.get("NODE_ID", config.get("node_id", ""))
            local_name = config.get("NODE_NAME", config.get("name", ""))
            if nid in ("local", "self", local_id, local_name):
                try:
                    from config.node_telemetry import run_live_diagnostics
                    diag_res = run_live_diagnostics()
                    self.send_json(200, {"node_id": local_id or nid, "diagnostics": diag_res})
                    return
                except Exception as e:
                    self.send_json(500, {"error": f"Diagnostics error: {e}"})
                    return
            subpath = norm_path[4:] if norm_path.startswith("/api/") else norm_path
            self.proxy_to_controller("GET", subpath, parsed.query)
            return

        # 8b. Private Tailscale-Only QR/Link Enrollment Helper Page: GET /enroll
        if path == "/enroll":
            is_proxied_public = bool(self.headers.get("Cf-Ray") or self.headers.get("Cf-Connecting-Ip"))
            client_ip = self.client_address[0] if self.client_address else ""
            is_private_mesh = (not is_proxied_public) and (
                client_ip in ("127.0.0.1", "::1", "localhost")
                or client_ip.startswith("100.")
                or client_ip.startswith("192.168.")
                or client_ip.startswith("10.")
                or client_ip.startswith("172.")
            )
            if not is_private_mesh:
                self.send_json(403, {"error": "Enrollment links are restricted to the private Tailscale network."})
                return

            session_id = (query.get("session", [""])[0] or "").strip()
            active_leader = self._resolve_active_controller_base()
            safe_sess = session_id.replace("<", "").replace(">", "").replace('"', "")
            safe_leader = active_leader.replace("<", "").replace(">", "").replace('"', "")
            html_doc = f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>PersonalServer Private Node Enrollment</title>
<style>
body{{font-family:system-ui,sans-serif;background:#0d1117;color:#e6edf3;padding:20px;max-width:680px;margin:0 auto;}}
.card{{background:#161b22;border:1px solid #30363d;border-radius:8px;padding:18px;}}
code,pre{{font-family:monospace;background:#0d1117;border:1px solid #30363d;border-radius:6px;padding:12px;display:block;overflow-x:auto;font-size:13px;}}
.btn{{background:#238636;color:#fff;border:none;border-radius:6px;padding:8px 14px;cursor:pointer;font-weight:600;margin-top:8px;}}
.muted{{color:#8b949e;font-size:13px;}}
</style>
</head>
<body>
<div class="card">
<h2>PersonalServer Private Node Enrollment</h2>
<p class="muted">Tailscale Private Mesh Helper · Session: <span id="sess">{safe_sess or 'unknown'}</span></p>
<p>Active Controller Leader: <strong>{safe_leader}</strong></p>
<p class="muted">Paste this single-use command on Android/Termux or Linux (code read from local URL fragment only):</p>
<pre id="cmd-box">Loading code from URL fragment...</pre>
<button class="btn" onclick="navigator.clipboard?.writeText(document.getElementById('cmd-box').textContent)">Copy Command</button>
</div>
<script>
const hash = new URLSearchParams((window.location.hash || '').replace(/^#/, ''));
const code = (hash.get('code') || '').trim();
const sess = document.getElementById('sess').textContent.trim();
const leader = {json.dumps(active_leader)};
document.getElementById('cmd-box').textContent = code
  ? "cd ~/PersonalServer && printf '%s\\\\n' '" + code + "' | python3 agent/node-agent.py onboard --controller " + leader + " --code -"
  : "Missing enrollment code in URL fragment (#code=PS-XXXX-XXXX). Open the Recruit Node wizard on the dashboard.";
</script>
</body></html>""".encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(html_doc)))
            self.end_headers()
            self.wfile.write(html_doc)
            return

        # 8c. Authenticated Leader-Aware Enrollment Readiness: GET /api/enrollment/readiness
        if path == "/api/enrollment/readiness":
            if not self.check_auth():
                self.send_json(401, {"error": "Unauthorized: Owner authentication required"})
                return
            active_ctrl = self._resolve_active_controller_base()
            gw_url = self._get_private_gateway_url()
            ctrl_token = get_controller_auth_token()
            hdrs = {"User-Agent": "PersonalServer-WebGateway/1.0"}
            if ctrl_token:
                hdrs["Authorization"] = f"Bearer {ctrl_token}"
            try:
                req = urllib.request.Request(f"{active_ctrl}/enrollment/readiness", headers=hdrs, method="GET")
                with urllib.request.urlopen(req, timeout=5) as resp:
                    payload = json.loads(resp.read().decode("utf-8"))
                    payload["gateway_private_url"] = gw_url
                    payload["discovered_leader_url"] = active_ctrl
                    self.send_json(200, payload)
                    return
            except Exception as e:
                self.send_json(200, {
                    "leader_available": False,
                    "recruitment_ready": False,
                    "role": "unreachable",
                    "leader_url": active_ctrl,
                    "gateway_private_url": gw_url,
                    "lease_valid": False,
                    "tailscale_private_required": True,
                    "blockers": [f"Active controller leader unreachable at {active_ctrl}: {e}"],
                })
                return

        # 8d. Explicit auth enforcement on sensitive enrollment & diagnostic proxy routes
        if path.startswith("/api/enrollment/") or path.startswith("/enrollment/"):
            if not self.check_auth():
                self.send_json(401, {"error": "Unauthorized: Owner authentication required"})
                return
            subpath = path[4:] if path.startswith("/api/") else path
            self.proxy_to_controller("GET", subpath, parsed.query)
            return

        # 8e. Platform Configuration: GET /api/platform or GET /api/config/platform
        if path in ("/api/platform", "/api/config/platform"):
            self.send_json(200, get_platform_config().to_dict())
            return

        if path == "/api/domains/routes":
            if not self.check_auth():
                self.send_json(401, {"error": "Unauthorized: Owner authentication required"})
                return
            from common.domain_routes import is_cf_configured, load_domain_routes
            pcfg = get_platform_config()
            self.send_json(200, {
                "domain": pcfg.primary_domain,
                "admin_host": pcfg.admin_host,
                "api_host": pcfg.api_host,
                "cf_configured": is_cf_configured(),
                "routes": load_domain_routes(),
            })
            return

        if path == "/api/maintenance/status":
            if not self.check_auth():
                self.send_json(401, {"error": "Unauthorized: Owner authentication required"})
                return
            from config.maintenance_manager import get_maintenance_status
            self.send_json(200, get_maintenance_status())
            return

        if path == "/api/maintenance/updates":
            if not self.check_auth():
                self.send_json(401, {"error": "Unauthorized: Owner authentication required"})
                return
            from config.maintenance_manager import check_git_updates
            self.send_json(200, check_git_updates())
            return

        # 8f. Cluster Utilization and Cluster Info Proxy
        if path in ("/cluster/utilization", "/cluster", "/nodes") or path.startswith("/cluster/") or path.startswith("/nodes/"):
            if not self.check_auth():
                self.send_json(401, {"error": "Unauthorized: Owner authentication required"})
                return
            self.proxy_to_controller("GET", path, parsed.query)
            return

        # 9. Proxy to Controller for UI: /api/cluster, /api/nodes, /api/jobs, /api/jobs/<job_id>
        if path.startswith("/api/"):
            if not self.check_auth():
                self.send_json(401, {"error": "Unauthorized: Owner authentication required"})
                return
            subpath = path[4:]  # /api/cluster -> /cluster, /api/jobs -> /jobs
            self.proxy_to_controller("GET", subpath, parsed.query)
            return

        # Fall through to PersonalServer Application Router (/demo-app/*, /recallflow/*, etc.)
        self.proxy_to_router("GET", self.path)

    def do_POST(self):
        self.current_correlation_id = extract_correlation_id(self.headers)
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        query = urllib.parse.parse_qs(parsed.query)

        # ONLY POST /api/apps/github/webhook bypasses Cloudflare Access JWT;
        # authentication is strictly enforced via X-Hub-Signature-256 HMAC on the controller.
        if path == "/api/apps/github/webhook":
            content_len = int(self.headers.get("Content-Length", 0))
            body_bytes = self.rfile.read(content_len) if content_len > 0 else b""
            self.proxy_to_controller("POST", "/apps/github/webhook", parsed.query, body_bytes=body_bytes)
            return

        # 0a. Node Hardware Capabilities: POST /hardware or /api/hardware
        if self.handle_hardware_post(path, query):
            return

        if self.handle_storage_post(path, query):
            return

        if path == "/api/mobile/actions":
            from config.warnings_engine import verify_cf_access_jwt
            from config.remote_actions import run_remote_action
            jwt_hdr = (self.headers.get("Cf-Access-Jwt-Assertion") or "").strip()
            actor = "node-token"
            if jwt_hdr:
                ok, claims, reason = verify_cf_access_jwt(jwt_hdr)
                if not ok:
                    self.send_json(401, {"error": f"Cloudflare Access JWT rejected: {reason}", "auth_required": True})
                    return
                iat = (claims or {}).get("iat")
                if isinstance(iat, (int, float)) and (time.time() - float(iat)) > 86400:
                    self.send_json(401, {"error": "Recent sign-in required for remote actions (>24h old)", "auth_required": True})
                    return
                actor = str((claims or {}).get("email") or "operator")
            elif not self.check_auth(require_explicit=True):
                self.send_json(401, {"error": "Unauthorized: verified Cloudflare Access JWT or node token required", "auth_required": True})
                return
            body = self.read_json_body() or {}
            node_id = str(body.get("node_id") or "").strip()
            action = str(body.get("action") or "").strip()
            if not node_id or not action:
                self.send_json(400, {"error": "Missing 'node_id' or 'action'"})
                return
            cfg = load_config()
            local_nid = cfg.get("NODE_ID", cfg.get("node_id", ""))
            code, res = run_remote_action(node_id, action, actor=actor, local_node_id=local_nid)
            self.send_json(code, res)
            return

        if path in ("/api/warnings/ack", "/api/logins/trust", "/api/logins/rename", "/api/alerts/test"):
            from config.warnings_engine import verify_cf_access_jwt, acknowledge_warning, mark_device_trusted, rename_login_device, upsert_warning, resolve_warning
            jwt_hdr = (self.headers.get("Cf-Access-Jwt-Assertion") or "").strip()
            if jwt_hdr:
                ok, _claims, reason = verify_cf_access_jwt(jwt_hdr)
                if not ok:
                    self.send_json(401, {"error": f"Cloudflare Access JWT rejected: {reason}", "auth_required": True})
                    return
            elif not self.check_auth(require_explicit=True):
                self.send_json(401, {"error": "Unauthorized: verified Cloudflare Access JWT or node token required", "auth_required": True})
                return
            body = self.read_json_body() or {}
            if path == "/api/warnings/ack":
                key = str(body.get("key") or "").strip()
                if not key:
                    self.send_json(400, {"error": "Missing 'key'"})
                    return
                rec = acknowledge_warning(key)
                if not rec:
                    self.send_json(404, {"error": "Warning not found"})
                    return
                self.send_json(200, {"status": "acknowledged", "warning": rec})
                return
            if path == "/api/logins/trust":
                did = str(body.get("device_id") or "").strip()
                if not did:
                    self.send_json(400, {"error": "Missing 'device_id'"})
                    return
                self.send_json(200, mark_device_trusted(did, str(body.get("name") or "")))
                return
            if path == "/api/logins/rename":
                did = str(body.get("device_id") or "").strip()
                if not did:
                    self.send_json(400, {"error": "Missing 'device_id'"})
                    return
                self.send_json(200, rename_login_device(did, str(body.get("name") or "")))
                return
            if path == "/api/alerts/test":
                if body.get("resolve"):
                    rec = resolve_warning("test:verification")
                    self.send_json(200, {"status": "resolved", "warning": rec})
                else:
                    rec = upsert_warning(
                        key="test:verification",
                        severity=str(body.get("severity") or "warning"),
                        summary=str(body.get("summary") or "Test warning triggered from verification"),
                        node="cluster",
                        manual_step="Resolve via POST /api/alerts/test with {\"resolve\": true}",
                        category="test",
                    )
                    self.send_json(200, {"status": "active", "warning": rec})
                return

        if path.startswith("/api/domains/"):
            if not self.check_auth():
                self.send_json(401, {"error": "Unauthorized: Owner authentication required"})
                return
            body = self.read_json_body() or {}
            from common.domain_routes import (
                create_domain_route,
                delete_domain_route,
                save_cf_config,
                toggle_domain_route,
            )
            if path == "/api/domains/routes":
                ok, res = create_domain_route(body)
                self.send_json(201 if ok else 400, res)
                return
            if path == "/api/domains/routes/toggle":
                ok, res = toggle_domain_route(str(body.get("route_id") or ""), body.get("enabled"))
                self.send_json(200 if ok else 404, res)
                return
            if path == "/api/domains/routes/delete":
                ok, res = delete_domain_route(str(body.get("route_id") or ""))
                self.send_json(200 if ok else 404, res)
                return
            if path == "/api/domains/cloudflare":
                res = save_cf_config(
                    str(body.get("api_token") or ""),
                    str(body.get("zone_id") or ""),
                    str(body.get("tunnel_id") or ""),
                )
                self.send_json(200, res)
                return

        if path.startswith("/api/maintenance/"):
            if not self.check_auth():
                self.send_json(401, {"error": "Unauthorized: Owner authentication required"})
                return
            from config.maintenance_manager import run_dynamic_benchmark, run_maintenance_cycle
            if path == "/api/maintenance/run":
                cfg = load_config()
                nid = cfg.get("NODE_ID", cfg.get("node_id", "local"))
                self.send_json(200, run_maintenance_cycle(node_id=nid))
                return
            if path == "/api/maintenance/benchmark":
                self.send_json(200, {"success": True, "benchmark": run_dynamic_benchmark()})
                return

        if path.startswith("/api/") or path.startswith("/nodes/"):
            content_len = int(self.headers.get("Content-Length", 0))
            body_bytes = self.rfile.read(content_len) if content_len > 0 else None
            if not self.check_auth():
                self.send_json(401, {"error": "Unauthorized: Owner authentication required"})
                return
            subpath = path[4:] if path.startswith("/api/") else path
            norm_sub = subpath.rstrip("/")
            if norm_sub == "/enrollment/sessions" or norm_sub.endswith("/credentials/rotate"):
                try:
                    payload = json.loads(body_bytes.decode("utf-8")) if body_bytes else {}
                    if isinstance(payload, dict) and not payload.get("gateway_url"):
                        payload["gateway_url"] = self._get_private_gateway_url()
                        body_bytes = json.dumps(payload).encode("utf-8")
                except Exception:
                    pass
            self.proxy_to_controller("POST", subpath, parsed.query, body_bytes)
            return

        # Fall through to PersonalServer Application Router
        content_len = int(self.headers.get("Content-Length", 0))
        body_bytes = self.rfile.read(content_len) if content_len > 0 else None
        self.proxy_to_router("POST", self.path, body_bytes=body_bytes)

    def do_DELETE(self):
        self.current_correlation_id = extract_correlation_id(self.headers)
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        query = urllib.parse.parse_qs(parsed.query)

        # Storage Subsystem: DELETE /storage/share (Revoke Share)
        if self.handle_storage_delete(path, query):
            return

        self.send_json(404, {"error": "Endpoint not found"})

    def do_PUT(self):
        content_len = int(self.headers.get("Content-Length", 0))
        body_bytes = self.rfile.read(content_len) if content_len > 0 else None
        self.proxy_to_router("PUT", self.path, body_bytes=body_bytes)

    def do_PATCH(self):
        content_len = int(self.headers.get("Content-Length", 0))
        body_bytes = self.rfile.read(content_len) if content_len > 0 else None
        self.proxy_to_router("PATCH", self.path, body_bytes=body_bytes)

    def do_HEAD(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        if path in ("/", "/health", "/status") or path.startswith("/static/") or path.startswith("/storage/s/") or path.startswith("/share/"):
            self.do_GET()
            return
        self.proxy_to_router("HEAD", self.path)

    def log_message(self, format, *args):
        print(f"[NODE-API] {args[0]}")


def is_service_running(pattern):
    try:
        out = subprocess.check_output(["pgrep", "-f", str(pattern)], shell=False, text=True, stderr=subprocess.DEVNULL)
        return bool(out.strip())
    except Exception:
        return False


def start_heartbeat_reporter(interval_seconds=15):
    """Background daemon thread to report authenticated node heartbeats to the controller periodically."""
    def _reporter():
        while True:
            try:
                reg_file = RUNTIME_DIR / "registration.json"
                if reg_file.exists():
                    with open(reg_file, "r", encoding="utf-8") as f:
                        reg_state = json.load(f)
                    if reg_state.get("registered") and reg_state.get("auth_token"):
                        controller_url = get_configured_controller_url()
                        auth_token = reg_state.get("auth_token")
                        node_id = reg_state.get("node_id")

                        now = datetime.now(timezone.utc).isoformat()
                        sys_info = get_system_info()

                        worker_enabled = True
                        node_cfg_file = CONFIG_DIR / "node.json"
                        if node_cfg_file.exists():
                            try:
                                with open(node_cfg_file, "r", encoding="utf-8") as f_cfg:
                                    ncfg = json.load(f_cfg)
                                    worker_enabled = ncfg.get("worker_enabled", True)
                            except Exception:
                                pass

                        services_info = {
                            "node_api": "running",
                        }
                        if is_service_running("node-agent.py heartbeat") or is_service_running("agent/node-agent.py heartbeat"):
                            services_info["node_heartbeat"] = "running"

                        if is_service_running("agent/node-agent.py work") or is_service_running("node-agent.py work") or is_service_running("local_worker"):
                            services_info["node_worker"] = "running"
                        elif worker_enabled:
                            services_info["node_worker"] = "stopped"

                        if is_service_running("cloudflared"):
                            services_info["cloudflare"] = "running"
                        elif (CONFIG_DIR / "secrets" / "cloudflared.token").exists():
                            services_info["cloudflare"] = "stopped"

                        payload = {
                            "node_id": node_id,
                            "status": "online",
                            "timestamp": now,
                            "services": services_info,
                            "battery": sys_info.get("battery", {}),
                            "network": sys_info.get("network", {}),
                            "cpu_details": sys_info.get("cpu_details", {}),
                            "thermals": sys_info.get("thermals", {}),
                            "system": {
                                "cpu_cores": sys_info.get("cpu_cores", 8),
                                "load_average": sys_info.get("load_average", []),
                                "memory": f"{sys_info.get('memory', {}).get('used', '0')}/{sys_info.get('memory', {}).get('total', '0')}",
                                "storage": f"{sys_info.get('storage', {}).get('used', '0')}/{sys_info.get('storage', {}).get('total', '0')} ({sys_info.get('storage', {}).get('used_percent', '0%')})",
                                "battery": sys_info.get("battery", {}),
                                "network": sys_info.get("network", {}),
                                "cpu_details": sys_info.get("cpu_details", {}),
                                "thermals": sys_info.get("thermals", {})
                            }
                        }

                        req = urllib.request.Request(
                            f"{controller_url}/heartbeat",
                            data=json.dumps(payload).encode("utf-8"),
                            headers={
                                "Content-Type": "application/json",
                                "Authorization": f"Bearer {auth_token}",
                                "User-Agent": "PersonalServer-NodeAgent/1.0"
                            },
                            method="POST"
                        )
                        try:
                            with urllib.request.urlopen(req, timeout=5) as resp:
                                if resp.status == 200:
                                    reg_state["last_heartbeat"] = now
                                    with open(reg_file, "w", encoding="utf-8") as f_out:
                                        json.dump(reg_state, f_out, indent=2)
                        except Exception:
                            pass
            except Exception:
                pass
            time.sleep(interval_seconds)

    t = threading.Thread(target=_reporter, daemon=True, name="HeartbeatReporterDaemon")
    t.start()


def create_node_api_server(host=HOST, port=PORT):
    server = ThreadingHTTPServer((host, port), NodeAPIHandler)
    server.daemon_threads = True
    return server


if __name__ == "__main__":
    ensure_storage_root()
    start_heartbeat_reporter(interval_seconds=15)
    server = create_node_api_server(HOST, PORT)
    print(f"PersonalServer Node API & Web Operations running on {HOST}:{PORT}")
    print(f"Storage Root initialized at: {STORAGE_ROOT}")
    server.serve_forever()

