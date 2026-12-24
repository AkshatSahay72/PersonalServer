"""
PersonalServer — Domain & Custom Route Management (Milestone M6)
================================================================
Atomic JSON store + reserved-route guardrails + optional zero-dependency
Cloudflare API sync for custom subdomains (e.g. hello.akshatsahay.in) and
path routes (e.g. akshatsahay.in/hello).
"""

import json
import os
import re
import threading
import urllib.error
import urllib.request
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from config.platform_config import get_controller_paths, get_platform_config

BASE_DIR = Path(__file__).resolve().parent.parent
SECRETS_DIR = BASE_DIR / "config" / "secrets"
CF_SECRETS_FILE = SECRETS_DIR / "cloudflare_api.json"

RESERVED_PREFIXES = {
    "/", "/api", "/static", "/storage", "/share", "/s", "/hardware",
    "/health", "/healthz", "/status", "/cluster", "/nodes", "/jobs",
    "/admin", "/login", "/ws", "/apps", "/live-camera", "/camera", "/cctv",
    "/enroll",
}

_STORE_LOCK = threading.Lock()


def get_routes_file() -> Path:
    paths = get_controller_paths()
    return paths.data_dir / "domain_routes.json"


def _load_cf_config() -> Dict[str, str]:
    if CF_SECRETS_FILE.exists():
        try:
            data = json.loads(CF_SECRETS_FILE.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                return {
                    "api_token": str(data.get("api_token") or "").strip(),
                    "zone_id": str(data.get("zone_id") or "").strip(),
                    "tunnel_id": str(data.get("tunnel_id") or "").strip(),
                }
        except Exception:
            pass
    return {"api_token": "", "zone_id": "", "tunnel_id": ""}


def save_cf_config(api_token: str, zone_id: str = "", tunnel_id: str = "") -> Dict[str, Any]:
    SECRETS_DIR.mkdir(parents=True, exist_ok=True)
    payload = {
        "api_token": (api_token or "").strip(),
        "zone_id": (zone_id or "").strip(),
        "tunnel_id": (tunnel_id or "").strip(),
        "updated_at": datetime.now(timezone.utc).isoformat(),
    }
    tmp = CF_SECRETS_FILE.with_suffix(".tmp")
    tmp.write_text(json.dumps(payload, indent=2), encoding="utf-8")
    os.replace(tmp, CF_SECRETS_FILE)
    return {"success": True, "cf_configured": bool(payload["api_token"] and payload["zone_id"])}


def is_cf_configured() -> bool:
    cfg = _load_cf_config()
    return bool(cfg.get("api_token") and cfg.get("zone_id"))


def load_domain_routes() -> List[Dict[str, Any]]:
    f = get_routes_file()
    with _STORE_LOCK:
        if not f.exists():
            return []
        try:
            data = json.loads(f.read_text(encoding="utf-8"))
            if isinstance(data, dict) and isinstance(data.get("routes"), list):
                return data["routes"]
            if isinstance(data, list):
                return data
        except Exception:
            pass
        return []


def _save_domain_routes(routes: List[Dict[str, Any]]):
    f = get_routes_file()
    f.parent.mkdir(parents=True, exist_ok=True)
    tmp = f.with_suffix(".tmp")
    tmp.write_text(json.dumps({"routes": routes, "updated_at": datetime.now(timezone.utc).isoformat()}, indent=2), encoding="utf-8")
    os.replace(tmp, f)


def _normalize_path(raw: str) -> str:
    p = "/" + (raw or "").strip().strip("/")
    return p if p != "/" else "/"


def _validate_subdomain(sub: str, domain: str) -> Tuple[bool, str, str]:
    s = (sub or "").strip().lower()
    if s.endswith("." + domain):
        s = s[: -(len(domain) + 1)]
    s = s.strip(".")
    if not s or not re.match(r"^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$", s):
        return False, "", "Subdomain must be 1-63 lowercase letters, digits, or hyphens."
    full_host = f"{s}.{domain}"
    pcfg = get_platform_config()
    if full_host in (pcfg.admin_host.lower(), pcfg.api_host.lower()):
        return False, "", f"'{full_host}' is a reserved system hostname."
    return True, full_host, ""


def _validate_path(raw_path: str) -> Tuple[bool, str, str]:
    norm = _normalize_path(raw_path)
    if norm == "/" or not re.match(r"^/[a-zA-Z0-9._/-]{1,80}$", norm):
        return False, "", "Path must be 1-80 URL-safe characters (e.g. /hello)."
    first_seg = "/" + norm.strip("/").split("/")[0].lower()
    if first_seg in RESERVED_PREFIXES:
        return False, "", f"'{first_seg}' is a reserved system route."
    return True, norm, ""


def _cf_api_request(method: str, endpoint: str, token: str, body: Optional[dict] = None) -> dict:
    url = f"https://api.cloudflare.com/client/v4{endpoint}"
    data = json.dumps(body).encode("utf-8") if body is not None else None
    req = urllib.request.Request(
        url,
        data=data,
        method=method,
        headers={
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json",
        },
    )
    with urllib.request.urlopen(req, timeout=8) as resp:
        return json.loads(resp.read().decode("utf-8"))


def _sync_cf_dns_create(host: str) -> Tuple[bool, str]:
    cfg = _load_cf_config()
    if not (cfg["api_token"] and cfg["zone_id"] and cfg["tunnel_id"]):
        return False, "Wildcard / Local Router mode (no Cloudflare API token)"
    try:
        res = _cf_api_request(
            "POST",
            f"/zones/{cfg['zone_id']}/dns_records",
            cfg["api_token"],
            {
                "type": "CNAME",
                "name": host,
                "content": f"{cfg['tunnel_id']}.cfargotunnel.com",
                "proxied": True,
                "ttl": 1,
            },
        )
        ok = bool(res.get("success"))
        return ok, "Synced to Cloudflare DNS" if ok else str(res.get("errors", "Cloudflare API error"))
    except urllib.error.HTTPError as e:
        return False, f"Cloudflare HTTP {e.code}"
    except Exception as e:
        return False, str(e)


def create_domain_route(payload: Dict[str, Any]) -> Tuple[bool, Dict[str, Any]]:
    pcfg = get_platform_config()
    domain = pcfg.primary_domain.lower()
    mode = str(payload.get("mode") or "subdomain").strip().lower()
    if mode not in ("subdomain", "path"):
        return False, {"error": "mode must be 'subdomain' or 'path'"}

    if mode == "subdomain":
        ok, host, err = _validate_subdomain(str(payload.get("subdomain") or payload.get("host") or ""), domain)
        if not ok:
            return False, {"error": err}
        path = "/"
    else:
        ok, path, err = _validate_path(str(payload.get("path") or ""))
        if not ok:
            return False, {"error": err}
        host = domain

    target_type = str(payload.get("target_type") or "node_port").strip().lower()
    target_node = str(payload.get("target_node") or "local").strip()
    target_port = int(payload.get("target_port") or 0) if payload.get("target_port") else 0
    redirect_url = str(payload.get("redirect_url") or "").strip()

    if target_type in ("redirect", "proxy_url"):
        if not (redirect_url.startswith("http://") or redirect_url.startswith("https://")):
            return False, {"error": "Target URL must start with http:// or https://"}
    else:
        if target_port < 1 or target_port > 65535:
            return False, {"error": "target_port must be between 1 and 65535"}

    access = str(payload.get("access") or "public").strip().lower()
    if access not in ("public", "cloudflare"):
        access = "public"

    with _STORE_LOCK:
        routes = []
        f = get_routes_file()
        if f.exists():
            try:
                data = json.loads(f.read_text(encoding="utf-8"))
                routes = data.get("routes", []) if isinstance(data, dict) else []
            except Exception:
                routes = []

        for r in routes:
            if r.get("mode") == mode and r.get("host") == host and r.get("path") == path:
                return False, {"error": f"Route already exists for {host}{'' if path == '/' else path}"}

        cf_synced = False
        cf_note = "Local Router"
        if mode == "subdomain":
            cf_synced, cf_note = _sync_cf_dns_create(host)

        scheme = pcfg.app_scheme or "https"
        public_url = f"{scheme}://{host}" if path == "/" else f"{scheme}://{host}{path}"
        route_rec = {
            "route_id": f"rt-{uuid.uuid4().hex[:8]}",
            "mode": mode,
            "host": host,
            "path": path,
            "public_url": public_url,
            "target_type": target_type,
            "target_node": target_node,
            "target_port": target_port,
            "redirect_url": redirect_url,
            "access": access,
            "strip_prefix": bool(payload.get("strip_prefix", True)),
            "enabled": True,
            "cf_synced": cf_synced,
            "cf_note": cf_note,
            "created_at": datetime.now(timezone.utc).isoformat(),
        }
        routes.append(route_rec)
        _save_domain_routes(routes)
        return True, {"success": True, "route": route_rec}


def toggle_domain_route(route_id: str, enabled: Optional[bool] = None) -> Tuple[bool, Dict[str, Any]]:
    with _STORE_LOCK:
        f = get_routes_file()
        if not f.exists():
            return False, {"error": "Route not found"}
        data = json.loads(f.read_text(encoding="utf-8"))
        routes = data.get("routes", []) if isinstance(data, dict) else []
        for r in routes:
            if r.get("route_id") == route_id:
                r["enabled"] = (not bool(r.get("enabled", True))) if enabled is None else bool(enabled)
                _save_domain_routes(routes)
                return True, {"success": True, "route": r}
        return False, {"error": "Route not found"}


def delete_domain_route(route_id: str) -> Tuple[bool, Dict[str, Any]]:
    with _STORE_LOCK:
        f = get_routes_file()
        if not f.exists():
            return False, {"error": "Route not found"}
        data = json.loads(f.read_text(encoding="utf-8"))
        routes = data.get("routes", []) if isinstance(data, dict) else []
        kept = [r for r in routes if r.get("route_id") != route_id]
        if len(kept) == len(routes):
            return False, {"error": "Route not found"}
        _save_domain_routes(kept)
        return True, {"success": True, "deleted": route_id}


def match_custom_domain_route(host_header: str, req_path: str) -> Tuple[Optional[Dict[str, Any]], str]:
    """
    Matches an incoming Host + path against enabled custom domain routes.
    Returns (route_dict, remainder_path).
    Specific path routes match first; exact subdomain routes match next; root path ('/') acts as fallback.
    """
    host = (host_header or "").split(":")[0].strip().lower()
    norm_path = req_path or "/"
    routes = [r for r in load_domain_routes() if r.get("enabled", True)]

    # 1. Subdomain routes (non-apex hosts like github.akshatsahay.in)
    if host:
        for r in routes:
            if r.get("mode") == "subdomain" and str(r.get("host", "")).lower() == host:
                return r, norm_path

    # 2. Specific path route longest-prefix match (e.g. /exambuddy)
    best = None
    best_len = 0
    root_fallback = None
    for r in routes:
        if r.get("mode") != "path":
            continue
        r_host = str(r.get("host") or "").strip().lower()
        if r_host and host and r_host != host:
            continue
        raw_p = str(r.get("path") or "").strip()
        if raw_p == "/":
            root_fallback = r
            continue
        rp = raw_p.rstrip("/")
        if not rp:
            continue
        if norm_path == rp or norm_path.startswith(rp + "/"):
            if len(rp) > best_len:
                best = r
                best_len = len(rp)
    if best:
        rp = str(best.get("path") or "").rstrip("/")
        rem = norm_path[len(rp):] or "/"
        return best, rem

    # 3. Apex root fallback ('/') — never hijacks reserved system routes
    if root_fallback:
        reserved = ("/api/", "/api", "/app/", "/apps/", "/share/", "/hardware/")
        if not any(norm_path == p or (p.endswith("/") and norm_path.startswith(p)) for p in reserved):
            return root_fallback, norm_path

    return None, norm_path
