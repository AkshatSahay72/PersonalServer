#!/usr/bin/env python3
"""
PersonalServer Shared Warnings & Login Activity Engine (Pure Python stdlib)
===========================================================================
Single source of truth for BOTH the Web Dashboard and the PS Alerts Android app.
- Atomic JSON persistence under controller/data/
- 90-day retention; NEVER logs tokens or secrets
- Deduplicated warnings: one entry per problem key (first_seen, last_seen, count)
- Strict Cloudflare Access JWT verification (RS256 via cached JWKS; never trusts
  email header alone)
"""

import base64
import hashlib
import json
import os
import shutil
import subprocess
import tempfile
import threading
import time
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

BASE_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = BASE_DIR / "controller" / "data"
RUNTIME_DIR = BASE_DIR / "runtime"
SECRETS_DIR = BASE_DIR / "config" / "secrets"

WARNINGS_FILE = DATA_DIR / "warnings.json"
LOGINS_FILE = DATA_DIR / "login_activity.json"
TRUSTED_FILE = DATA_DIR / "trusted_devices.json"
RETENTION_DAYS = 90

_LOCK = threading.RLock()
_JWKS_CACHE: Dict[str, Any] = {"ts": 0.0, "keys": []}
_JWKS_TTL_SEC = 3600.0


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _parse_iso(ts: str) -> Optional[datetime]:
    if not ts:
        return None
    try:
        dt = datetime.fromisoformat(str(ts).replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt
    except Exception:
        return None


def _read_json(path: Path, default: Any) -> Any:
    if not path or not path.exists():
        return default
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return default


def _write_json_atomic(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=".ps_w_", dir=str(path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(data, fh, indent=2)
            fh.flush()
            try:
                os.fsync(fh.fileno())
            except OSError:
                pass
        os.replace(tmp_name, path)
    finally:
        if os.path.exists(tmp_name):
            try:
                os.unlink(tmp_name)
            except OSError:
                pass


def _b64url_decode(data: str) -> bytes:
    pad = "=" * ((4 - len(data) % 4) % 4)
    return base64.urlsafe_b64decode(data + pad)


def _load_cf_config() -> Dict[str, str]:
    cfg = _read_json(SECRETS_DIR / "cf_access.json", {})
    team = os.environ.get("CF_ACCESS_TEAM_DOMAIN") or cfg.get("team_domain") or "billowing-sound-603b.cloudflareaccess.com"
    aud = os.environ.get("CF_ACCESS_AUD") or cfg.get("aud") or ""
    return {"team_domain": str(team).strip(), "aud": str(aud).strip()}


def _fetch_jwks(team_domain: str) -> List[Dict[str, Any]]:
    now = time.time()
    if _JWKS_CACHE["keys"] and (now - _JWKS_CACHE["ts"]) < _JWKS_TTL_SEC:
        return _JWKS_CACHE["keys"]
    cache_file = RUNTIME_DIR / "cf_jwks_cache.json"
    if cache_file.exists():
        try:
            cached = json.loads(cache_file.read_text(encoding="utf-8"))
            if isinstance(cached, dict) and cached.get("keys") and (now - float(cached.get("ts", 0))) < 21600.0:
                _JWKS_CACHE["ts"] = now
                _JWKS_CACHE["keys"] = cached["keys"]
                return cached["keys"]
        except Exception:
            pass
    url = f"https://{team_domain}/cdn-cgi/access/certs"
    body = None
    try:
        req = urllib.request.Request(url, headers={"User-Agent": "PersonalServer-JWT/1.0"})
        with urllib.request.urlopen(req, timeout=6.0) as resp:
            body = json.loads(resp.read().decode("utf-8"))
    except Exception:
        # Fallback to curl on nodes whose Python lacks the ssl module (e.g. Vivo Y31)
        proc = subprocess.run(["curl", "-sSf", "--max-time", "6", url], capture_output=True, text=True, timeout=8)
        if proc.returncode == 0 and proc.stdout:
            body = json.loads(proc.stdout)
        else:
            raise RuntimeError(proc.stderr or "curl jwks fetch failed")
    keys = (body or {}).get("keys") or []
    _JWKS_CACHE["ts"] = now
    _JWKS_CACHE["keys"] = keys
    try:
        _write_json_atomic(cache_file, {"ts": now, "keys": keys})
    except Exception:
        pass
    return keys


def _rsa_pkcs1_v15_sha256_verify(n_b64: str, e_b64: str, message: bytes, signature: bytes) -> bool:
    """Pure Python stdlib RSASSA-PKCS1-v1_5 SHA-256 signature verification."""
    n = int.from_bytes(_b64url_decode(n_b64), "big")
    e = int.from_bytes(_b64url_decode(e_b64), "big")
    k = (n.bit_length() + 7) // 8
    if len(signature) != k:
        return False
    s = int.from_bytes(signature, "big")
    m = pow(s, e, n)
    em = m.to_bytes(k, "big")
    digest_info = bytes.fromhex("3031300d060960864801650304020105000420") + hashlib.sha256(message).digest()
    if k < len(digest_info) + 11:
        return False
    expected = b"\x00\x01" + (b"\xff" * (k - len(digest_info) - 3)) + b"\x00" + digest_info
    return len(em) == len(expected) and em == expected


def verify_cf_access_jwt(token: str) -> Tuple[bool, Optional[Dict[str, Any]], str]:
    """
    Verifies Cloudflare Access JWT (`Cf-Access-Jwt-Assertion`).
    NEVER trusts `Cf-Access-Authenticated-User-Email` alone.
    Returns (valid, claims, error_reason).
    """
    if not token or token.count(".") != 2:
        return False, None, "missing_or_malformed_jwt"
    hdr_b64, pay_b64, sig_b64 = token.split(".", 2)
    try:
        header = json.loads(_b64url_decode(hdr_b64).decode("utf-8"))
        claims = json.loads(_b64url_decode(pay_b64).decode("utf-8"))
        sig = _b64url_decode(sig_b64)
    except Exception:
        return False, None, "invalid_jwt_encoding"

    if header.get("alg") != "RS256":
        return False, None, "unsupported_jwt_alg"

    exp = claims.get("exp")
    if not isinstance(exp, (int, float)) or time.time() >= float(exp):
        return False, None, "jwt_expired"

    cfg = _load_cf_config()
    expected_aud = cfg["aud"]
    if expected_aud:
        aud_claim = claims.get("aud")
        aud_list = aud_claim if isinstance(aud_claim, list) else ([aud_claim] if aud_claim else [])
        if expected_aud not in aud_list:
            return False, None, "jwt_aud_mismatch"

    try:
        keys = _fetch_jwks(cfg["team_domain"])
    except Exception as e:
        return False, None, f"jwks_fetch_failed:{type(e).__name__}"

    kid = header.get("kid")
    signing_input = f"{hdr_b64}.{pay_b64}".encode("ascii")
    for k in keys:
        if kid and k.get("kid") and k.get("kid") != kid:
            continue
        if k.get("kty") == "RSA" and k.get("n") and k.get("e"):
            if _rsa_pkcs1_v15_sha256_verify(k["n"], k["e"], signing_input, sig):
                return True, claims, ""
    return False, None, "jwt_signature_invalid"


def _dispatch_external_alert(key: str, severity: str, summary: str, manual_step: str) -> None:
    try:
        script = BASE_DIR / "scripts" / "alerts.py"
        if script.exists():
            title = f"[{severity.upper()}] PersonalServer"
            msg = summary + (f"\nAction: {manual_step}" if manual_step else "")
            subprocess.Popen(
                ["python3", str(script), key, title, msg],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
    except Exception:
        pass


def load_warnings() -> Dict[str, Any]:
    with _LOCK:
        data = _read_json(WARNINGS_FILE, {"version": 1, "warnings": {}})
        if not isinstance(data, dict):
            data = {"version": 1, "warnings": {}}
        data.setdefault("warnings", {})
        return data


def upsert_warning(
    key: str,
    severity: str,
    summary: str,
    node: str = "",
    manual_step: str = "",
    category: str = "system",
) -> Dict[str, Any]:
    """Deduplicates warning by key; notifies external channel only on new activation."""
    now = _now_iso()
    notify = False
    with _LOCK:
        db = load_warnings()
        wmap = db["warnings"]
        existing = wmap.get(key)
        if existing and existing.get("state") in ("active", "acknowledged"):
            existing["last_seen"] = now
            existing["count"] = int(existing.get("count", 1)) + 1
            existing["severity"] = severity
            existing["summary"] = summary
            existing["node"] = node or existing.get("node", "")
            existing["manual_step"] = manual_step or existing.get("manual_step", "")
            rec = existing
        else:
            rec = {
                "key": key,
                "category": category,
                "severity": severity,  # "warning" or "critical"
                "state": "active",     # "active", "acknowledged", "resolved"
                "summary": summary,
                "node": node,
                "manual_step": manual_step,
                "first_seen": now,
                "last_seen": now,
                "count": 1,
                "resolved_at": "",
                "acknowledged_at": "",
            }
            wmap[key] = rec
            notify = True
        _prune_old_warnings(wmap)
        _write_json_atomic(WARNINGS_FILE, db)
    if notify:
        _dispatch_external_alert(key, severity, summary, manual_step)
    return rec


def resolve_warning(key: str) -> Optional[Dict[str, Any]]:
    now = _now_iso()
    resolved_rec = None
    with _LOCK:
        db = load_warnings()
        rec = db["warnings"].get(key)
        if rec and rec.get("state") != "resolved":
            rec["state"] = "resolved"
            rec["resolved_at"] = now
            rec["last_seen"] = now
            _write_json_atomic(WARNINGS_FILE, db)
            resolved_rec = dict(rec)
    if resolved_rec:
        _dispatch_external_alert(f"resolved:{key}", "resolved", f"Resolved: {resolved_rec.get('summary', key)}", "")
    return resolved_rec


def acknowledge_warning(key: str) -> Optional[Dict[str, Any]]:
    with _LOCK:
        db = load_warnings()
        rec = db["warnings"].get(key)
        if not rec:
            return None
        if rec.get("state") == "active":
            rec["state"] = "acknowledged"
            rec["acknowledged_at"] = _now_iso()
            _write_json_atomic(WARNINGS_FILE, db)
        return dict(rec)


def _prune_old_warnings(wmap: Dict[str, Any]) -> None:
    cutoff = datetime.now(timezone.utc) - timedelta(days=RETENTION_DAYS)
    drop = []
    for k, rec in wmap.items():
        if rec.get("state") == "resolved":
            dt = _parse_iso(rec.get("resolved_at") or rec.get("last_seen"))
            if dt and dt < cutoff:
                drop.append(k)
    for k in drop:
        wmap.pop(k, None)


def parse_user_agent_label(user_agent: str) -> str:
    """Return a stable, human-readable 'Browser on OS' label from a User-Agent string."""
    ua = (user_agent or "").strip()
    low = ua.lower()
    if not ua:
        return "Unknown device"
    if "personalserver" in low or ("wv)" in low and "android" in low):
        browser = "Bridge App"
    elif "edg/" in low or "edge/" in low:
        browser = "Edge"
    elif "opr/" in low or "opera" in low:
        browser = "Opera"
    elif "chrome/" in low and "chromium" not in low:
        browser = "Chrome"
    elif "firefox/" in low:
        browser = "Firefox"
    elif "safari/" in low and "chrome/" not in low:
        browser = "Safari"
    elif "curl/" in low:
        browser = "curl"
    elif "python" in low:
        browser = "Python client"
    else:
        browser = "Browser"

    if "android" in low:
        os_name = "Android"
    elif "iphone" in low:
        os_name = "iPhone"
    elif "ipad" in low:
        os_name = "iPad"
    elif "windows" in low:
        os_name = "Windows"
    elif "mac os x" in low or "macintosh" in low:
        os_name = "macOS"
    elif "linux" in low:
        os_name = "Linux"
    else:
        os_name = "Unknown OS"
    return f"{browser} on {os_name}"


def record_login_activity(
    email: str,
    ip: str,
    country: str,
    user_agent: str,
    source: str = "dashboard",
) -> Dict[str, Any]:
    """Logs login (no tokens!), retains 90 days, warns on new device family or country.

    Device ID is keyed on email + parsed browser/OS family so ISP IPv6 privacy
    rotation or Wi-Fi/mobile switching does not generate phantom alerts.
    """
    now = _now_iso()
    device_label = parse_user_agent_label(user_agent)
    raw_id = f"{(email or 'unknown').lower()}|{device_label}"
    device_id = hashlib.sha256(raw_id.encode("utf-8")).hexdigest()[:12]
    with _LOCK:
        trusted = _read_json(TRUSTED_FILE, {"devices": {}})
        tmap = trusted.setdefault("devices", {})
        logins_db = _read_json(LOGINS_FILE, {"version": 1, "events": []})
        events = logins_db.setdefault("events", [])

        seen_before = any(e.get("device_id") == device_id for e in events)
        known_countries = {e.get("country") for e in events if e.get("country")}
        tentry = tmap.get(device_id) if isinstance(tmap.get(device_id), dict) else None
        is_trusted = device_id in tmap
        custom_name = str((tentry or {}).get("name") or "").strip()
        is_new_country = bool(country and known_countries and country not in known_countries)

        ev = {
            "timestamp": now,
            "email": email or "unknown",
            "ip": ip or "",
            "country": country or "",
            "user_agent": (user_agent or "")[:180],
            "device_label": device_label,
            "device_name": custom_name,
            "device_id": device_id,
            "source": source,
            "trusted": is_trusted,
            "new_device": not seen_before and not is_trusted,
        }
        events.append(ev)
        cutoff = datetime.now(timezone.utc) - timedelta(days=RETENTION_DAYS)
        logins_db["events"] = [e for e in events if (_parse_iso(e.get("timestamp")) or datetime.now(timezone.utc)) >= cutoff][-500:]
        _write_json_atomic(LOGINS_FILE, logins_db)

    # Login activity is still recorded in login_activity.json above, but login
    # warnings/notifications are disabled by default (set PS_LOGIN_ALERTS=1 to re-enable).
    if os.environ.get("PS_LOGIN_ALERTS", "0").strip() == "1":
        where = ", ".join(p for p in (country or "", ip or "") if p) or "unknown location"
        if ev["new_device"]:
            upsert_warning(
                key=f"login:device:{device_id}",
                severity="warning",
                summary=f"New device login: {custom_name or device_label} — {email or 'unknown'} ({where})",
                node="access",
                manual_step="Review in Warnings -> Login Activity and click Mark trusted (or Rename) if it was you.",
                category="security",
            )
        if is_new_country:
            upsert_warning(
                key=f"login:country:{country}",
                severity="critical",
                summary=f"Login from new country: {country} on {custom_name or device_label} ({email or 'unknown'}, {ip or 'unknown'})",
                node="access",
                manual_step="Verify this login immediately in Warnings -> Login Activity.",
                category="security",
            )
    return ev


def mark_device_trusted(device_id: str, custom_name: str = "") -> Dict[str, Any]:
    clean_name = (custom_name or "").strip()[:60]
    with _LOCK:
        trusted = _read_json(TRUSTED_FILE, {"devices": {}})
        tmap = trusted.setdefault("devices", {})
        rec = tmap.get(device_id) if isinstance(tmap.get(device_id), dict) else {}
        rec["trusted_at"] = rec.get("trusted_at") or _now_iso()
        if clean_name:
            rec["name"] = clean_name
        tmap[device_id] = rec
        _write_json_atomic(TRUSTED_FILE, trusted)
        logins_db = _read_json(LOGINS_FILE, {"version": 1, "events": []})
        for ev in logins_db.get("events", []):
            if ev.get("device_id") == device_id:
                ev["trusted"] = True
                ev["new_device"] = False
                if clean_name:
                    ev["device_name"] = clean_name
        _write_json_atomic(LOGINS_FILE, logins_db)
    resolve_warning(f"login:device:{device_id}")
    return {"device_id": device_id, "trusted": True, "name": rec.get("name", "")}


def rename_login_device(device_id: str, custom_name: str) -> Dict[str, Any]:
    clean_name = (custom_name or "").strip()[:60]
    with _LOCK:
        trusted = _read_json(TRUSTED_FILE, {"devices": {}})
        tmap = trusted.setdefault("devices", {})
        rec = tmap.get(device_id) if isinstance(tmap.get(device_id), dict) else {}
        rec["name"] = clean_name
        tmap[device_id] = rec
        _write_json_atomic(TRUSTED_FILE, trusted)
        logins_db = _read_json(LOGINS_FILE, {"version": 1, "events": []})
        for ev in logins_db.get("events", []):
            if ev.get("device_id") == device_id:
                ev["device_name"] = clean_name
        _write_json_atomic(LOGINS_FILE, logins_db)
    return {"device_id": device_id, "name": clean_name}


def evaluate_live_warnings() -> List[Dict[str, Any]]:
    """Evaluates real cluster state and updates deduplicated warnings."""
    active_keys = set()

    # 1. Nodes offline (explicitly exclude personal phone server-v2334-a531)
    EXCLUDED_OFFLINE_NODES = {"server-v2334-a531"}
    nodes_db = _read_json(DATA_DIR / "nodes.json", {"nodes": {}})
    for nid, n in (nodes_db.get("nodes") or {}).items():
        if not isinstance(n, dict) or n.get("status") == "REMOVED" or nid in EXCLUDED_OFFLINE_NODES or n.get("personal_phone"):
            resolve_warning(f"node:offline:{nid}")
            continue
        name = n.get("name") or nid
        st = str(n.get("status") or "").upper()
        key = f"node:offline:{nid}"
        if st and st != "ONLINE":
            active_keys.add(key)
            upsert_warning(
                key, "critical",
                f"Node offline: {name}",
                node=name,
                manual_step=f"Check power, Wi-Fi, and Tailscale on {name}.",
                category="node",
            )
        else:
            resolve_warning(key)

    # 2. Failed auto-repair
    rep = _read_json(RUNTIME_DIR / "last_repair.json", None)
    if isinstance(rep, dict):
        svc = rep.get("service", "service")
        res = str(rep.get("result", "")).lower()
        key = f"repair:failed:{svc}"
        if res in ("failed", "down"):
            active_keys.add(key)
            upsert_warning(
                key, "warning",
                f"Auto-repair failed for {svc}: {rep.get('detail', '')}",
                node="local",
                manual_step=f"Inspect logs/{svc}.log and run bash scripts/failsafe_watchdog.sh",
                category="repair",
            )
        elif res in ("ok", "recovered"):
            resolve_warning(key)

    # 3. Backup failed or overdue (>36h)
    bk = _read_json(RUNTIME_DIR / "last_backup.json", None)
    if isinstance(bk, dict):
        dt = _parse_iso(bk.get("timestamp", ""))
        vr_ok = (bk.get("verify_restore") or {}).get("ok", True)
        if not vr_ok:
            upsert_warning(
                "backup:verify_failed", "critical",
                f"Backup verification failed for {bk.get('archive', 'latest')}",
                node="local",
                manual_step="Run python3 scripts/backup_cluster.py --verify-restore",
                category="backup",
            )
        else:
            resolve_warning("backup:verify_failed")
        if dt and (datetime.now(timezone.utc) - dt) > timedelta(hours=36):
            upsert_warning(
                "backup:overdue", "warning",
                "Cluster backup is overdue (>36 hours since last run)",
                node="local",
                manual_step="Run python3 scripts/backup_cluster.py --tier daily",
                category="backup",
            )
        else:
            resolve_warning("backup:overdue")

    # 4. Disk usage >= 80% / >= 90%
    try:
        u = shutil.disk_usage(str(BASE_DIR / "storage" if (BASE_DIR / "storage").exists() else BASE_DIR))
        pct = round((u.used / u.total) * 100.0, 1) if u.total > 0 else 0.0
        if pct >= 90.0:
            upsert_warning("disk:full", "critical", f"Disk nearly full ({pct}%) — uploads blocked", node="local", manual_step="Free space inside storage or Trash.", category="storage")
            resolve_warning("disk:warn")
        elif pct >= 80.0:
            upsert_warning("disk:warn", "warning", f"Disk usage high ({pct}%)", node="local", manual_step="Review Large files and Trash in Storage.", category="storage")
            resolve_warning("disk:full")
        else:
            resolve_warning("disk:warn")
            resolve_warning("disk:full")
    except Exception:
        pass

    # 5. Phone battery hot (from adb_repair.json)
    adb_rep = _read_json(RUNTIME_DIR / "adb_repair.json", None)
    if isinstance(adb_rep, dict):
        for nkey, info in (adb_rep.get("nodes") or {}).items():
            bat = info.get("battery") or {}
            key = f"phone:hot:{nkey}"
            if bat.get("hot"):
                upsert_warning(key, "warning", f"Phone battery hot on {nkey} ({bat.get('temp_c')}C)", node=nkey, manual_step="Pause heavy jobs and improve airflow / unplug charger.", category="hardware")
            else:
                resolve_warning(key)
            low_key = f"battery:low:{nkey}"
            lvl = bat.get("level")
            if isinstance(lvl, (int, float)) and lvl <= 20 and not bat.get("charging"):
                upsert_warning(low_key, "warning", f"Phone battery low on {nkey} ({int(lvl)}%, discharging)", node=nkey, manual_step=f"Plug in charger on {nkey}.", category="hardware")
            else:
                resolve_warning(low_key)
            proc_key = f"node:processes:{nkey}"
            if info.get("connected") and not info.get("processes_alive", True):
                upsert_warning(proc_key, "critical", f"Termux/Bridge stopped on {nkey}", node=nkey, manual_step="Auto-repair will relaunch on next cycle; check phone if it persists.", category="service")
            else:
                resolve_warning(proc_key)
            adb_key = f"adb:offline:{nkey}"
            if not info.get("connected"):
                upsert_warning(adb_key, "warning", f"Wireless ADB unreachable on {nkey} ({info.get('state', 'offline')})", node=nkey, manual_step=str(info.get("manual_step") or f"Check Wireless Debugging & Tailscale on {nkey}."), category="adb")
            else:
                resolve_warning(adb_key)

    # 6. Failed applications / deployments
    apps_db = _read_json(DATA_DIR / "apps.json", {"apps": {}})
    for aid, app_rec in (apps_db.get("apps") or {}).items():
        if not isinstance(app_rec, dict) or str(app_rec.get("status", "")).upper() == "DELETED":
            continue
        aname = app_rec.get("name") or aid
        akey = f"app:failed:{aid}"
        if str(app_rec.get("status", "")).upper() == "FAILED":
            last_err = ""
            deps = app_rec.get("deployments") or []
            if deps and isinstance(deps[-1], dict):
                last_err = str(deps[-1].get("error") or "")[:140]
            upsert_warning(akey, "critical", f"App failed: {aname}" + (f" — {last_err}" if last_err else ""), node=str(app_rec.get("selected_node") or "cluster"), manual_step=f"Open Applications -> {aname} -> Logs / Redeploy.", category="deployment")
        else:
            resolve_warning(akey)

    # 7. Recent failed jobs (last 2 hours)
    jobs_db = _read_json(DATA_DIR / "jobs.json", {"jobs": {}})
    jobs_raw = jobs_db.get("jobs", {})
    jobs_iter = jobs_raw.values() if isinstance(jobs_raw, dict) else (jobs_raw if isinstance(jobs_raw, list) else [])
    recent_failed = []
    cutoff_2h = datetime.now(timezone.utc) - timedelta(hours=2)
    for j in jobs_iter:
        if not isinstance(j, dict):
            continue
        if str(j.get("status", "")).upper() != "FAILED":
            continue
        j_dt = _parse_iso(str(j.get("updated_at") or j.get("finished_at") or j.get("created_at") or ""))
        if j_dt and j_dt >= cutoff_2h:
            recent_failed.append(f"{j.get('job_id', 'job')} ({j.get('type', '')})")
    if recent_failed:
        upsert_warning("jobs:recent_failures", "warning", f"{len(recent_failed)} failed job(s) in last 2h: {', '.join(recent_failed[:3])}", node="cluster", manual_step="Inspect Jobs tab in the dashboard for logs.", category="jobs")
    else:
        resolve_warning("jobs:recent_failures")

    db = load_warnings()
    out = list(db.get("warnings", {}).values())
    out.sort(key=lambda w: (0 if w.get("state") == "active" else (1 if w.get("state") == "acknowledged" else 2), w.get("last_seen", "")), reverse=False)
    return out


def build_node_statuses() -> List[Dict[str, Any]]:
    """Build compact live status snapshot for every cluster node (excludes personal phone)."""
    EXCLUDED = {"server-v2334-a531"}
    nodes_db = _read_json(DATA_DIR / "nodes.json", {"nodes": {}})
    adb_rep = _read_json(RUNTIME_DIR / "adb_repair.json", {})
    adb_nodes = (adb_rep.get("nodes") or {}) if isinstance(adb_rep, dict) else {}
    ha_lease = _read_json(DATA_DIR / "leader_lease.json", {})
    leader_id = str((ha_lease or {}).get("leader_id") or "")

    alias_to_adb = {}
    for k, v in adb_nodes.items():
        if isinstance(v, dict):
            alias_to_adb[k.lower()] = v
            ep_ip = str(v.get("endpoint") or "").split(":")[0]
            if ep_ip:
                alias_to_adb[ep_ip] = v

    statuses: List[Dict[str, Any]] = []
    for nid, n in (nodes_db.get("nodes") or {}).items():
        if not isinstance(n, dict) or n.get("status") == "REMOVED" or nid in EXCLUDED or n.get("personal_phone"):
            continue
        name = str(n.get("name") or nid)
        ip = str(n.get("tailscale_ip") or n.get("ip") or n.get("host") or "")
        online = str(n.get("status") or "").upper() == "ONLINE"
        adb_info = alias_to_adb.get(ip) or alias_to_adb.get(name.lower().replace(" ", "-")) or {}
        bat = adb_info.get("battery") or {}
        is_android = ("termux" in str(n.get("platform") or "").lower()) or bool(adb_info)
        last_hb = n.get("last_heartbeat") if isinstance(n.get("last_heartbeat"), dict) else {}
        hb_sys = last_hb.get("system") if isinstance(last_hb.get("system"), dict) else {}
        mem = hb_sys.get("memory") if isinstance(hb_sys.get("memory"), dict) else {}
        st = hb_sys.get("storage") if isinstance(hb_sys.get("storage"), dict) else {}
        statuses.append({
            "node_id": nid,
            "name": name,
            "ip": ip,
            "online": online,
            "role": "leader" if nid == leader_id else "standby",
            "is_android": is_android,
            "battery_level": bat.get("level"),
            "battery_temp_c": bat.get("temp_c"),
            "charging": bat.get("charging"),
            "adb_connected": adb_info.get("connected") if adb_info else None,
            "termux_bridge_alive": adb_info.get("processes_alive") if adb_info else None,
            "tailscale_ok": online,
            "disk_used_pct": st.get("used_percent") or n.get("disk_used_pct"),
            "free_ram_mb": mem.get("available_mb") or n.get("free_ram_mb"),
            "warnings": adb_info.get("warnings") or [],
        })
    statuses.sort(key=lambda s: (0 if s["role"] == "leader" else 1, s["name"]))
    return statuses


def get_alerts_payload(limit_logins: int = 50) -> Dict[str, Any]:
    warnings = evaluate_live_warnings()
    # Never send login:* notifications/warnings (active or resolved) unless PS_LOGIN_ALERTS=1
    if os.environ.get("PS_LOGIN_ALERTS", "0").strip() != "1":
        warnings = [w for w in warnings if not str(w.get("key") or "").startswith("login:")]
    logins_db = _read_json(LOGINS_FILE, {"events": []})
    events = list(reversed(logins_db.get("events", [])[-limit_logins:]))
    active_count = sum(1 for w in warnings if w.get("state") == "active")
    critical_count = sum(1 for w in warnings if w.get("state") == "active" and w.get("severity") == "critical")
    return {
        "server_time": _now_iso(),
        "active_count": active_count,
        "critical_count": critical_count,
        "warnings": warnings,
        "node_statuses": build_node_statuses(),
        "login_activity": events,
    }
