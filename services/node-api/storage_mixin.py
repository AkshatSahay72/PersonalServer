"""
PersonalServer Node API — Storage & Share Mixin
=============================================
Handles local and proxied remote storage operations, 90 MB chunked upload
assembly, directory/file sharing, and safe path containment.
"""

import json
import mimetypes
import os
import re
import secrets
import shutil
import socket
import tempfile
import urllib.error
import urllib.parse
import urllib.request
import zipfile
from datetime import datetime, timezone
from pathlib import Path

from common.storage_utils import (
    resolve_safe_path,
    sanitize_relative_path,
    get_unique_conflict_path,
)
from common.time_utils import get_current_iso_timestamp
from controller.stores.shares_store import (
    load_shares_db,
    save_shares_db,
    get_share_by_id,
    find_active_share,
    find_active_folder_share_for_path,
    list_active_shares,
    set_share_expiry,
    create_share,
    update_share_options,
    verify_share_pin,
    revoke_share,
)
from storage_features import (
    load_storage_meta,
    save_storage_meta,
    move_to_trash,
    list_trash,
    restore_from_trash,
    purge_from_trash,
    list_recent_files,
    list_large_files,
    collect_app_storage,
    invalidate_app_storage_cache,
    is_safe_app_browse_path,
)


# Excluded personal phone (never receive automatic storage uploads)
EXCLUDED_STORAGE_NODES = {"server-v2334-a531"}
EXCLUDED_STORAGE_SERIALS = {"10BE3G0GNE0007P"}
# Cache upload_id -> node_id so multi-chunk uploads always hit the same node
_UPLOAD_NODE_CACHE = {}


def _parse_storage_size_bytes(val) -> int:
    if val is None:
        return 0
    if isinstance(val, (int, float)):
        return max(0, int(val))
    s = str(val).strip().upper()
    if not s or s in ("N/A", "-", "UNKNOWN"):
        return 0
    m = re.match(r"^([0-9]+(?:\.[0-9]+)?)\s*([KMGTPE]?)(?:I?B)?$", s)
    if not m:
        return 0
    num = float(m.group(1))
    unit = m.group(2)
    mult = {
        "": 1,
        "K": 1024,
        "M": 1024 ** 2,
        "G": 1024 ** 3,
        "T": 1024 ** 4,
        "P": 1024 ** 5,
        "E": 1024 ** 6,
    }.get(unit, 1)
    return int(num * mult)


def _format_storage_bytes_human(num_bytes: int) -> str:
    b = float(max(0, num_bytes))
    for unit in ("B", "KB", "MB", "GB", "TB"):
        if b < 1024.0 or unit == "TB":
            return f"{b:.1f} {unit}" if unit != "B" else f"{int(b)} B"
        b /= 1024.0
    return f"{b:.1f} TB"


def _parse_storage_used_pct(storage_obj: dict) -> float:
    if not isinstance(storage_obj, dict):
        return 0.0
    raw = str(storage_obj.get("used_percent") or storage_obj.get("percent") or "").replace("%", "").strip()
    try:
        return float(raw)
    except Exception:
        return 0.0


def _is_excluded_storage_node(node: dict) -> bool:
    if not isinstance(node, dict):
        return False
    nid = str(node.get("node_id") or "").strip()
    serial = str(node.get("serial") or "").strip()
    if nid in EXCLUDED_STORAGE_NODES or serial in EXCLUDED_STORAGE_SERIALS:
        return True
    return False


class StorageMixin:
    """OOP mixin providing storage, chunked upload, and share route handlers."""

    def _get_share_cookie_secret(self) -> str:
        """Returns stable HMAC key for share unlock session cookies."""
        try:
            ef = self._app().SECRETS_DIR / "enrollment.token"
            if ef.exists():
                val = ef.read_text(encoding="utf-8").strip()
                if val:
                    return val
        except Exception:
            pass
        return "ps-share-cookie-fallback-key"

    def _make_share_unlock_token(self, share: dict) -> str:
        """Generates an HMAC-SHA256 unlock token bound to share_id and current pin_hash."""
        import hmac as _hmac
        import hashlib as _hashlib
        sid = share.get("share_id", "")
        ph = (share.get("pin_hash") or "")[:16]
        msg = f"{sid}:{ph}".encode("utf-8")
        return _hmac.new(self._get_share_cookie_secret().encode("utf-8"), msg, _hashlib.sha256).hexdigest()

    def _is_share_unlocked(self, share: dict) -> bool:
        """Checks whether a PIN-protected share has a valid unlock cookie."""
        if not share or not share.get("pin_protected"):
            return True
        raw_cookie = (self.headers.get("Cookie") or "") if self.headers else ""
        if not raw_cookie:
            return False
        cookie_name = f"ps_share_auth_{share.get('share_id', '')}"
        expected = self._make_share_unlock_token(share)
        import http.cookies
        import hmac as _hmac
        c = http.cookies.SimpleCookie()
        try:
            c.load(raw_cookie)
        except Exception:
            return False
        morsel = c.get(cookie_name)
        if not morsel:
            return False
        return _hmac.compare_digest(morsel.value.strip(), expected)

    def _serve_share_pin_gate(self, share: dict):
        """Serves a clean dark PIN/password unlock gate for protected shares."""
        import html as _html
        sid = _html.escape(share.get("share_id", ""))
        fname = _html.escape(share.get("filename") or "Protected Share")
        html_doc = f"""<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>PersonalServer — Protected Share</title>
  <style>
    * {{ box-sizing: border-box; }}
    body {{
      margin: 0; min-height: 100vh; background: #0d1117; color: #e6edf3;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif;
      display: flex; align-items: center; justify-content: center; padding: 20px;
    }}
    .card {{
      width: min(420px, 100%); background: #161b22; border: 1px solid #21262d;
      border-radius: 8px; padding: 28px 26px; box-shadow: 0 20px 50px rgba(0,0,0,0.55);
    }}
    .badge {{
      display: inline-block; font-size: 11px; font-family: ui-monospace, monospace;
      padding: 3px 9px; border-radius: 999px; background: rgba(88,166,255,0.12);
      border: 1px solid rgba(88,166,255,0.35); color: #58a6ff; margin-bottom: 12px;
    }}
    h1 {{ margin: 0 0 6px; font-size: 17px; font-weight: 600; word-break: break-word; }}
    p {{ margin: 0 0 18px; font-size: 13px; color: #8b949e; line-height: 1.45; }}
    .row {{ display: flex; gap: 8px; margin-bottom: 12px; }}
    input {{
      flex: 1; padding: 9px 12px; border-radius: 6px; border: 1px solid #30363d;
      background: #0d1117; color: #e6edf3; font-size: 14px; outline: none;
    }}
    input:focus {{ border-color: #58a6ff; }}
    button {{
      padding: 9px 16px; border-radius: 6px; border: 1px solid #2ea043;
      background: #238636; color: #fff; font-size: 13px; font-weight: 600; cursor: pointer;
    }}
    button:hover {{ background: #2ea043; }}
    .err {{ color: #f85149; font-size: 12px; min-height: 16px; font-family: ui-monospace, monospace; }}
  </style>
</head>
<body>
  <div class="card">
    <div class="badge">🔒 PIN / Password Protected</div>
    <h1>{fname}</h1>
    <p>Enter the PIN or password (4–18 characters) to access this shared item.</p>
    <form id="unlock-form">
      <div class="row">
        <input type="password" id="pin-input" minlength="4" maxlength="18" placeholder="Enter PIN or password" autofocus required />
        <button type="submit" id="unlock-btn">Unlock</button>
      </div>
      <div id="unlock-err" class="err"></div>
    </form>
  </div>
  <script>
    document.getElementById("unlock-form").addEventListener("submit", async (e) => {{
      e.preventDefault();
      const pin = document.getElementById("pin-input").value;
      const errEl = document.getElementById("unlock-err");
      errEl.textContent = "";
      try {{
        const res = await fetch("/share/{sid}/unlock", {{
          method: "POST",
          headers: {{ "Content-Type": "application/json" }},
          body: JSON.stringify({{ pin }})
        }});
        if (!res.ok) {{
          const data = await res.json().catch(() => ({{}}));
          errEl.textContent = data.error || "Incorrect PIN or password";
          return;
        }}
        window.location.reload();
      }} catch (err) {{
        errEl.textContent = "Unlock request failed: " + err.message;
      }}
    }});
  </script>
</body>
</html>"""
        body = html_doc.encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        try:
            self.wfile.write(body)
        except Exception:
            pass

    def serve_storage_file_inline(self, target_file: Path, filename: str = None, is_preview: bool = False, transcode: bool = False):
        """
        Safely streams a storage file with inline Content-Disposition, strict MIME typing,
        optional ffmpeg H.264/AAC fragmented-MP4 live transcoding (?transcode=1),
        and sandbox Content-Security-Policy for untrusted markup (HTML, SVG, XML).
        """
        if not target_file.exists() or not target_file.is_file():
            self.send_json(404, {"error": "File not found", "status": 404})
            return

        if transcode:
            import shutil
            import subprocess
            ffmpeg_bin = shutil.which("ffmpeg")
            if not ffmpeg_bin:
                self.send_json(501, {"error": "ffmpeg_not_installed", "message": "ffmpeg is not installed on this node for live transcoding."})
                return
            cmd = [
                ffmpeg_bin,
                "-hide_banner", "-loglevel", "error",
                "-i", str(target_file),
                "-c:v", "libx264", "-preset", "ultrafast", "-tune", "zerolatency",
                "-crf", "28", "-threads", "4",
                "-pix_fmt", "yuv420p", "-vf", "scale='min(854,iw)':-2",
                "-c:a", "copy",
                "-f", "mp4",
                "-movflags", "frag_keyframe+empty_moov+default_base_moof",
                "pipe:1",
            ]
            proc = None
            try:
                proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
                self.send_response(200)
                self.send_header("Content-Type", "video/mp4")
                self.send_header("Content-Disposition", f'inline; filename="{filename or target_file.name}"')
                self.send_header("Cache-Control", "no-store")
                self.send_header("Connection", "close")
                self.end_headers()
                self.close_connection = True
                while True:
                    chunk = proc.stdout.read(65536)
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    self.wfile.flush()
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, TimeoutError, socket.timeout):
                self.close_connection = True
            finally:
                if proc and proc.poll() is None:
                    try:
                        proc.terminate()
                        proc.wait(timeout=2)
                    except Exception:
                        try:
                            proc.kill()
                        except Exception:
                            pass
            return

        st = target_file.stat()
        file_size = st.st_size
        etag = f'"{st.st_mtime_ns:x}-{file_size:x}"'
        fname = filename or target_file.name
        ext = target_file.suffix.lower()

        if_none_match = (self.headers.get("If-None-Match") or "").strip() if self.headers else ""
        if if_none_match and if_none_match == etag:
            self.send_response(304)
            self.send_header("ETag", etag)
            self.send_header("Cache-Control", "private, max-age=300")
            self.end_headers()
            return

        # Security: Untrusted HTML/SVG must NEVER run as active same-origin scripts
        if ext in (".html", ".htm", ".svg", ".xhtml", ".xml"):
            content_type = "text/plain; charset=utf-8"
            disposition = f'inline; filename="{fname}"'
            csp = "default-src 'none'; sandbox"
        else:
            guessed_type = mimetypes.guess_type(fname)[0]
            content_type = guessed_type or "application/octet-stream"
            disposition = f'inline; filename="{fname}"'
            csp = None

        range_hdr = (self.headers.get("Range") or "").strip() if self.headers else ""
        start_byte = 0
        end_byte = file_size - 1
        is_partial = False

        if range_hdr.startswith("bytes=") and file_size > 0:
            try:
                spec = range_hdr[6:].split(",")[0].strip()
                r_start, r_end = spec.split("-", 1)
                if r_start == "" and r_end:
                    suffix_len = int(r_end)
                    start_byte = max(0, file_size - suffix_len)
                    end_byte = file_size - 1
                else:
                    start_byte = int(r_start) if r_start else 0
                    end_byte = int(r_end) if r_end else (file_size - 1)
                if 0 <= start_byte <= end_byte < file_size:
                    is_partial = True
                else:
                    self.send_response(416)
                    self.send_header("Content-Range", f"bytes */{file_size}")
                    self.end_headers()
                    return
            except Exception:
                is_partial = False
                start_byte = 0
                end_byte = file_size - 1

        content_len = (end_byte - start_byte + 1) if file_size > 0 else 0
        self.send_response(206 if is_partial else 200)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(content_len))
        self.send_header("Accept-Ranges", "bytes")
        if is_partial:
            self.send_header("Content-Range", f"bytes {start_byte}-{end_byte}/{file_size}")
        self.send_header("Content-Disposition", disposition)
        self.send_header("ETag", etag)
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "SAMEORIGIN")
        self.send_header("Cache-Control", "private, max-age=300")
        if csp:
            self.send_header("Content-Security-Policy", csp)
        self.end_headers()

        try:
            with open(target_file, "rb") as f:
                if start_byte > 0:
                    f.seek(start_byte)
                remaining = content_len
                while remaining > 0:
                    chunk = f.read(min(65536, remaining))
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    remaining -= len(chunk)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, TimeoutError, socket.timeout):
            self.close_connection = True

    def serve_storage_file_download(self, target_file: Path, filename: str = None):
        """
        Streams a storage file with attachment Content-Disposition to trigger browser download.
        """
        if not target_file.exists() or not target_file.is_file():
            self.send_json(404, {"error": "File not found", "status": 404})
            return

        file_size = target_file.stat().st_size
        fname = filename or target_file.name
        guessed_type = mimetypes.guess_type(fname)[0]
        content_type = guessed_type or "application/octet-stream"
        safe_fname = fname.replace('"', '\\"')

        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(file_size))
        self.send_header("Content-Disposition", f'attachment; filename="{safe_fname}"')
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Cache-Control", "no-cache, no-store, must-revalidate")
        self.end_headers()

        try:
            with open(target_file, "rb") as f:
                while True:
                    chunk = f.read(65536)
                    if not chunk:
                        break
                    self.wfile.write(chunk)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, TimeoutError, socket.timeout):
            self.close_connection = True



    def _get_eligible_storage_candidates(self) -> list:
        """Return ONLINE, non-excluded, storage-capable nodes with free_bytes and used_pct."""
        app_mod = self._app()
        try:
            nodes_info = app_mod.get_cluster_storage_nodes().get("nodes", [])
        except Exception:
            nodes_info = []
        candidates = []
        for n in nodes_info:
            if _is_excluded_storage_node(n):
                continue
            if (n.get("status") or "").upper() != "ONLINE":
                continue
            if n.get("storage_supported") is False:
                continue
            st = n.get("storage") or {}
            is_loc = bool(n.get("is_local"))
            used_pct = _parse_storage_used_pct(st)
            if is_loc:
                try:
                    u = shutil.disk_usage(str(app_mod.STORAGE_ROOT if app_mod.STORAGE_ROOT.exists() else app_mod.BASE_DIR))
                    free_bytes = int(u.free)
                    used_pct = (u.used / u.total) * 100.0 if u.total > 0 else 0.0
                except Exception:
                    free_bytes = _parse_storage_size_bytes(st.get("available"))
            else:
                free_bytes = _parse_storage_size_bytes(st.get("available"))
                if free_bytes <= 0:
                    total_b = _parse_storage_size_bytes(st.get("total"))
                    used_b = _parse_storage_size_bytes(st.get("used"))
                    if total_b > used_b:
                        free_bytes = total_b - used_b
            candidates.append({
                "node_id": n.get("node_id") or "",
                "name": n.get("name") or n.get("node_id") or "",
                "is_local": is_loc,
                "free_bytes": free_bytes,
                "used_pct": used_pct,
            })
        return candidates

    def _pick_storage_target_node(self, target_dir_rel: str = "", required_bytes: int = 0):
        """Auto-pick an eligible online node (never excluded personal phone).

        Returns (ok: bool, is_local: bool, node_id: str, node_name: str, remote_endpoint: str, error: str).
        """
        app_mod = self._app()
        candidates = self._get_eligible_storage_candidates()
        if not candidates:
            return False, False, "", "", "", "No online storage node is available to accept this upload."

        fitting = [c for c in candidates if c["used_pct"] < 90.0 and c["free_bytes"] >= max(0, int(required_bytes))]
        if not fitting:
            max_free = max((c["free_bytes"] for c in candidates if c["used_pct"] < 90.0), default=0)
            if max_free <= 0:
                return False, False, "", "", "", "All online storage nodes are at or above 90% capacity. Uploads are paused."
            return (
                False, False, "", "", "",
                f"No online storage node has enough free space (need {_format_storage_bytes_human(required_bytes)}, "
                f"largest available is {_format_storage_bytes_human(max_free)})."
            )

        # Folder affinity: if uploading into an existing folder, keep files together when that node has space.
        clean_dir = (target_dir_rel or "").strip().strip("/")
        if clean_dir:
            enrollment_token = ""
            ef = app_mod.SECRETS_DIR / "enrollment.token"
            if ef.exists():
                try:
                    enrollment_token = ef.read_text(encoding="utf-8").strip()
                except Exception:
                    pass
            affinity_hits = []
            for c in fitting:
                if c["is_local"]:
                    try:
                        p = resolve_safe_storage_path(clean_dir)
                        if p.exists() and p.is_dir():
                            affinity_hits.append((c, ""))
                    except Exception:
                        pass
                else:
                    is_loc, ep = app_mod.resolve_target_node_endpoint(c["node_id"])
                    if is_loc or not ep or ep in ("INVALID", "OFFLINE", "UNSUPPORTED"):
                        continue
                    try:
                        url = f"{ep.rstrip('/')}/storage/list?path={urllib.parse.quote(clean_dir)}"
                        hdrs = {"User-Agent": "PersonalServer-ClusterStorage/1.0"}
                        if enrollment_token:
                            hdrs["Authorization"] = f"Bearer {enrollment_token}"
                        req = urllib.request.Request(url, headers=hdrs)
                        with urllib.request.urlopen(req, timeout=2.5) as resp:
                            if resp.status == 200:
                                affinity_hits.append((c, ep))
                    except Exception:
                        continue
            if affinity_hits:
                affinity_hits.sort(key=lambda pair: pair[0]["free_bytes"], reverse=True)
                chosen, ep = affinity_hits[0]
                return True, chosen["is_local"], chosen["node_id"], chosen["name"], ep, ""

        # Otherwise pick the eligible online node with the most free space.
        fitting.sort(key=lambda c: c["free_bytes"], reverse=True)
        for chosen in fitting:
            if chosen["is_local"]:
                return True, True, chosen["node_id"], chosen["name"], "", ""
            is_loc, ep = app_mod.resolve_target_node_endpoint(chosen["node_id"])
            if not is_loc and ep and ep not in ("INVALID", "OFFLINE", "UNSUPPORTED"):
                return True, False, chosen["node_id"], chosen["name"], ep, ""

        return False, False, "", "", "", "No reachable online storage node could be contacted for this upload."

    def handle_remote_node_status(self, remote_endpoint, target_node):
        """
        Validates target node resolution status. Returns True if an error response was sent.
        """
        if remote_endpoint == "INVALID":
            self.send_json(404, {"error": f"Target storage node '{target_node}' not found in cluster"})
            return True
        if remote_endpoint == "OFFLINE":
            self.send_json(503, {"error": f"Target storage node '{target_node}' is offline"})
            return True
        if remote_endpoint == "UNSUPPORTED":
            self.send_json(501, {"error": f"Target storage node '{target_node}' does not support storage operations"})
            return True
        return False

    def proxy_to_remote_storage(self, remote_endpoint, method, subpath, query_dict=None, body_bytes=None):
        target_url = f"{remote_endpoint.rstrip('/')}{subpath}"
        if query_dict:
            filtered_qs = {k: v for k, v in query_dict.items() if k != "node"}
            if filtered_qs:
                target_url += f"?{urllib.parse.urlencode(filtered_qs, doseq=True)}"

        headers = {
            "User-Agent": "PersonalServer-StorageProxy/1.0"
        }
        content_type = self.headers.get("Content-Type")
        if content_type:
            headers["Content-Type"] = content_type

        if body_bytes is not None:
            headers["Content-Length"] = str(len(body_bytes))

        # Authenticate to the remote storage worker using shared cluster enrollment token first
        # (per-node registration.json auth_token is rejected by other nodes with 401).
        node_token = ""
        enrollment_file = self._app().SECRETS_DIR / "enrollment.token"
        if enrollment_file.exists():
            try:
                node_token = enrollment_file.read_text(encoding="utf-8").strip()
            except Exception:
                pass
        if not node_token:
            node_token = self._app().get_controller_auth_token()
        if node_token:
            headers["Authorization"] = f"Bearer {node_token}"
        elif self.headers.get("Authorization"):
            headers["Authorization"] = self.headers.get("Authorization")
        elif self.headers.get("X-Auth-Token"):
            headers["X-Auth-Token"] = self.headers.get("X-Auth-Token")

        timeout_sec = 300 if subpath in ("/storage/download", "/storage/upload") else 20
        req = urllib.request.Request(target_url, data=body_bytes, headers=headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=timeout_sec) as response:
                self.send_response(response.status)
                for hdr in ("Content-Type", "Content-Disposition", "Content-Length"):
                    hdr_val = response.headers.get(hdr)
                    if hdr_val:
                        self.send_header(hdr, hdr_val)
                self.send_header("Access-Control-Allow-Origin", "*")
                self.end_headers()
                try:
                    while True:
                        chunk = response.read(65536)
                        if not chunk:
                            break
                        self.wfile.write(chunk)
                except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, TimeoutError, socket.timeout):
                    self.close_connection = True
        except urllib.error.HTTPError as e:
            err_body = e.read()
            self.send_response(e.code)
            self.send_header("Content-Type", e.headers.get("Content-Type", "application/json"))
            self.send_header("Content-Length", str(len(err_body)))
            self.send_header("Access-Control-Allow-Origin", "*")
            self.end_headers()
            try:
                self.wfile.write(err_body)
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, TimeoutError, socket.timeout):
                self.close_connection = True
        except urllib.error.URLError as e:
            err_msg = str(e.reason) if hasattr(e, "reason") else str(e)
            if "timed out" in err_msg.lower():
                self.send_json(504, {"error": f"Remote storage node timed out at {remote_endpoint}: {err_msg}"})
            else:
                self.send_json(502, {"error": f"Remote storage node unavailable at {remote_endpoint}: {err_msg}"})
        except Exception as e:
            self.send_json(502, {"error": f"Remote storage proxy error at {remote_endpoint}: {e}"})


    def handle_storage_get(self, path: str, query: dict) -> bool:
        """Handles GET /share/* and /storage/* routes."""
        app_mod = self._app()
        STORAGE_ROOT = app_mod.STORAGE_ROOT
        STATIC_DIR = app_mod.STATIC_DIR
        RESERVED_STORAGE_ROUTES = app_mod.RESERVED_STORAGE_ROUTES
        resolve_target_node_endpoint = app_mod.resolve_target_node_endpoint
        resolve_safe_storage_path = app_mod.resolve_safe_storage_path
        ensure_storage_root = app_mod.ensure_storage_root
        get_cluster_storage_nodes = app_mod.get_cluster_storage_nodes
        get_system_info = app_mod.get_system_info
        BASE_DIR = app_mod.BASE_DIR
        if path.startswith("/share/"):
            raw_share_sub = path[len("/share/"):].strip("/")
            if not raw_share_sub:
                self.send_json(404, {"error": "Share link not found", "status": 404})
                return True

            parts = raw_share_sub.split("/")
            possible_token = parts[0]
            token_action = parts[1] if len(parts) > 1 else ""

            # Check if the first segment is an existing share token (backward compatibility)
            token_share = None
            if re.match(r'^[a-zA-Z0-9_-]{16,32}$', possible_token):
                token_share = get_share_by_id(possible_token)

            if token_share is not None:
                share = token_share
                action = token_action
                share_id = possible_token
                if share.get("revoked", False):
                    accept = self.headers.get("Accept", "")
                    if "text/html" in accept and not action:
                        self.send_response(404)
                        self.send_header("Content-Type", "text/html; charset=utf-8")
                        html_err = (
                            "<!DOCTYPE html><html><head><meta charset='utf-8'><title>Share Inactive</title>"
                            "<style>body{font-family:sans-serif;background:#090d16;color:#f1f5f9;display:flex;"
                            "align-items:center;justify-content:center;height:100vh;margin:0;}"
                            ".card{background:#111827;border:1px solid #243046;padding:32px 40px;border-radius:8px;"
                            "text-align:center;max-width:440px;box-shadow:0 4px 20px rgba(0,0,0,0.4);}"
                            "h2{margin-top:0;color:#ef4444;}p{color:#94a3b8;font-size:14px;line-height:1.5;}</style></head>"
                            "<body><div class='card'><h2>⚠️ Share Link Unavailable</h2>"
                            "<p>This share link has been revoked, expired, or does not exist.</p></div></body></html>"
                        )
                        body = html_err.encode("utf-8")
                        self.send_header("Content-Length", str(len(body)))
                        self.end_headers()
                        try:
                            self.wfile.write(body)
                        except Exception:
                            pass
                        return True
                    self.send_json(404, {"error": "This share link has been revoked or does not exist", "status": 404})
                    return True

                target_node = share.get("node_id", "")
                share_rel_path = share.get("path", "").replace("\\", "/").strip("/")
                is_dir_share = bool(share.get("is_dir") or share.get("item_type") == "folder")

                if not self._is_share_unlocked(share):
                    if not action:
                        self._serve_share_pin_gate(share)
                    else:
                        self.send_json(401, {"error": "PIN or password required", "pin_required": True})
                    return True

                is_local, remote_endpoint = self._app().resolve_target_node_endpoint(target_node)
                if remote_endpoint == "INVALID":
                    self.send_json(404, {"error": "Storage node for this share is not available", "status": 404})
                    return True

                # Action 1: Directory listing: GET /share/<share_id>/list
                if action == "list":
                    if not is_dir_share:
                        self.send_json(400, {"error": "Target share is a file, not a directory", "status": 400})
                        return True

                    if not is_local and remote_endpoint:
                        self.proxy_to_remote_storage(remote_endpoint, "GET", f"/share/{share_id}/list", query)
                        return True

                    subpath = query.get("subpath", [""])[0].replace("\\", "/").strip("/")
                    if subpath:
                        sub_segs = [s for s in subpath.split("/") if s]
                        if any(s == ".." for s in sub_segs) or "\0" in subpath or subpath.startswith("/"):
                            self.send_json(403, {"error": "Access denied: Path traversal detected", "status": 403})
                            return True
                        full_rel = f"{share_rel_path}/{'/'.join(sub_segs)}"
                    else:
                        full_rel = share_rel_path

                    try:
                        folder_base = resolve_safe_storage_path(share_rel_path)
                        target_dir = resolve_safe_storage_path(full_rel)
                        target_dir.resolve().relative_to(folder_base.resolve())
                    except ValueError:
                        self.send_json(403, {"error": "Access denied: Folder boundary violation", "status": 403})
                        return True

                    if not target_dir.exists() or not target_dir.is_dir():
                        self.send_json(404, {"error": "Directory not found", "status": 404})
                        return True

                    items = []
                    try:
                        for entry in sorted(target_dir.iterdir(), key=lambda p: (not p.is_dir(), p.name.lower())):
                            try:
                                entry.resolve().relative_to(folder_base.resolve())
                            except ValueError:
                                continue

                            try:
                                st = entry.stat()
                                is_dir_entry = entry.is_dir()
                                size = 0 if is_dir_entry else st.st_size
                                mtime_iso = datetime.fromtimestamp(st.st_mtime, timezone.utc).isoformat()
                                mime = None
                                if not is_dir_entry:
                                    mime, _ = mimetypes.guess_type(entry.name)
                                items.append({
                                    "name": entry.name,
                                    "is_dir": is_dir_entry,
                                    "size": size,
                                    "modified": mtime_iso,
                                    "mime": mime or "application/octet-stream"
                                })
                            except Exception:
                                continue
                    except Exception as e:
                        self.send_json(500, {"error": f"Failed to list directory: {e}", "status": 500})
                        return True

                    self.send_json(200, {
                        "share_id": share_id,
                        "folder_name": share.get("filename") or folder_base.name,
                        "current_subpath": subpath,
                        "items": items
                    })
                    return True

                # Action 2: File access / download / preview / preview-doc: /share/<share_id>/file, /download, /preview, /preview-doc
                if action in ("file", "download", "preview", "preview-doc"):
                    if not is_local and remote_endpoint:
                        self.proxy_to_remote_storage(remote_endpoint, "GET", f"/share/{share_id}/{action}", query)
                        return True

                    if is_dir_share:
                        subpath = query.get("subpath", [""])[0].replace("\\", "/").strip("/")
                        if not subpath:
                            self.send_json(400, {"error": "Missing 'subpath' parameter", "status": 400})
                            return True
                        sub_segs = [s for s in subpath.split("/") if s]
                        if any(s == ".." for s in sub_segs) or "\0" in subpath or subpath.startswith("/"):
                            self.send_json(403, {"error": "Access denied: Path traversal detected", "status": 403})
                            return True
                        full_rel = f"{share_rel_path}/{'/'.join(sub_segs)}"
                        try:
                            folder_base = resolve_safe_storage_path(share_rel_path)
                            target_file = resolve_safe_storage_path(full_rel)
                            target_file.resolve().relative_to(folder_base.resolve())
                        except ValueError:
                            self.send_json(403, {"error": "Access denied: Folder boundary violation", "status": 403})
                            return True
                    else:
                        try:
                            target_file = resolve_safe_storage_path(share_rel_path)
                        except ValueError:
                            self.send_json(403, {"error": "Access denied", "status": 403})
                            return True

                    if not target_file.exists() or not target_file.is_file():
                        self.send_json(404, {"error": "File not found", "status": 404})
                        return True

                    if action == "preview-doc":
                        try:
                            from doc_preview import render_rich_preview_json
                            self.send_json(200, render_rich_preview_json(target_file))
                        except ValueError as ve:
                            self.send_json(400, {"error": str(ve)})
                        except Exception as ex:
                            self.send_json(500, {"error": f"Failed rendering document preview: {ex}"})
                        return True
                    as_download = (action == "download") or (query.get("download", ["0"])[0] == "1")
                    if as_download:
                        self.serve_storage_file_download(target_file)
                    else:
                        self.serve_storage_file_inline(target_file, transcode=(query.get("transcode", ["0"])[0] == "1"))
                    return True

                # Action 3: Root share URL: GET /share/<share_id>
                if not action:
                    if is_dir_share:
                        viewer_path = STATIC_DIR / "shared_folder.html"
                        if viewer_path.exists():
                            try:
                                html_text = viewer_path.read_text(encoding="utf-8")
                                injection = (
                                    f"<script>"
                                    f"window.__SHARE_RECORD__ = {json.dumps({'share_id': share['share_id'], 'path': share_rel_path, 'folder_name': share.get('filename') or Path(share_rel_path).name, 'allow_upload': bool(share.get('allow_upload', False))})};"
                                    f"</script>"
                                )
                                if "<head>" in html_text:
                                    html_text = html_text.replace("<head>", f"<head>\n  {injection}", 1)
                                else:
                                    html_text = injection + "\n" + html_text
                                body = html_text.encode("utf-8")
                                self.send_response(200)
                                self.send_header("Content-Type", "text/html; charset=utf-8")
                                self.send_header("Content-Length", str(len(body)))
                                self.send_header("Cache-Control", "no-cache")
                                self.end_headers()
                                self.wfile.write(body)
                                return True
                            except Exception as e:
                                self.send_json(500, {"error": f"Failed to serve shared folder viewer: {e}"})
                                return True
                        else:
                            self.send_json(500, {"error": "Shared folder viewer not installed"})
                            return True
                    else:
                        # Shared file: serve inline
                        if not is_local and remote_endpoint:
                            self.proxy_to_remote_storage(remote_endpoint, "GET", f"/share/{share_id}", query)
                            return True
                        try:
                            target_file = resolve_safe_storage_path(share_rel_path)
                        except ValueError:
                            self.send_json(403, {"error": "Access denied"})
                            return True
                        if not target_file.exists() or not target_file.is_file():
                            self.send_json(404, {"error": "Shared file not found", "status": 404})
                            return True
                        self.serve_storage_file_inline(target_file, transcode=(query.get("transcode", ["0"])[0] == "1"))
                        return True

                self.send_json(404, {"error": "Invalid share action", "status": 404})
                return True

            # PATH-BASED PUBLIC SHARING: /share/<logical-path>
            try:
                decoded_rel_path = urllib.parse.unquote(raw_share_sub)
            except Exception:
                self.send_json(400, {"error": "Malformed URL path encoding", "status": 400})
                return True

            if not decoded_rel_path or "\0" in decoded_rel_path:
                self.send_json(404, {"error": "File not found", "status": 404})
                return True

            clean_norm = decoded_rel_path.replace("\\", "/")
            segs = [s for s in clean_norm.split("/") if s]
            if not segs or any(s == ".." for s in segs) or clean_norm.startswith("/"):
                self.send_json(404, {"error": "File not found", "status": 404})
                return True

            clean_rel_path = "/".join(segs)
            target_node = query.get("node", [""])[0]

            is_local, remote_endpoint = self._app().resolve_target_node_endpoint(target_node)
            if remote_endpoint == "INVALID":
                self.send_json(404, {"error": "Storage node not found", "status": 404})
                return True

            if not is_local and remote_endpoint:
                encoded_sub = "/".join(urllib.parse.quote(s) for s in clean_rel_path.split("/"))
                self.proxy_to_remote_storage(remote_endpoint, "GET", f"/share/{encoded_sub}", query)
                return True

            try:
                target_item = resolve_safe_storage_path(clean_rel_path)
            except ValueError:
                self.send_json(404, {"error": "File not found", "status": 404})
                return True

            canonical_rel = str(target_item.relative_to(STORAGE_ROOT)).replace("\\", "/")

            # Resolve against active share records
            active_share = find_active_share(target_node, canonical_rel)
            if not active_share:
                active_share = find_active_folder_share_for_path(target_node, canonical_rel)

            if not active_share or active_share.get("revoked", False):
                accept = self.headers.get("Accept", "")
                if "text/html" in accept and not query.get("download"):
                    self.send_response(404)
                    self.send_header("Content-Type", "text/html; charset=utf-8")
                    html_err = (
                        "<!DOCTYPE html><html><head><meta charset='utf-8'><title>Share Inactive</title>"
                        "<style>body{font-family:sans-serif;background:#090d16;color:#f1f5f9;display:flex;"
                        "align-items:center;justify-content:center;height:100vh;margin:0;}"
                        ".card{background:#111827;border:1px solid #243046;padding:32px 40px;border-radius:8px;"
                        "text-align:center;max-width:440px;box-shadow:0 4px 20px rgba(0,0,0,0.4);}"
                        "h2{margin-top:0;color:#ef4444;}p{color:#94a3b8;font-size:14px;line-height:1.5;}</style></head>"
                        "<body><div class='card'><h2>⚠️ Share Link Unavailable</h2>"
                        "<p>This share link has been revoked, expired, or does not exist.</p></div></body></html>"
                    )
                    body = html_err.encode("utf-8")
                    self.send_header("Content-Length", str(len(body)))
                    self.end_headers()
                    try:
                        self.wfile.write(body)
                    except Exception:
                        pass
                    return True
                self.send_json(404, {"error": "This share link has been revoked or does not exist", "status": 404})
                return True

            if not target_item.exists():
                self.send_json(404, {"error": "File not found", "status": 404})
                return True

            if not self._is_share_unlocked(active_share):
                self._serve_share_pin_gate(active_share)
                return True

            # If folder share: serve shared folder viewer
            if target_item.is_dir():
                viewer_path = STATIC_DIR / "shared_folder.html"
                if viewer_path.exists():
                    try:
                        html_text = viewer_path.read_text(encoding="utf-8")
                        injection = (
                            f"<script>"
                            f"window.__SHARE_RECORD__ = {json.dumps({'share_id': active_share['share_id'], 'path': canonical_rel, 'folder_name': active_share.get('filename') or target_item.name, 'allow_upload': bool(active_share.get('allow_upload', False))})};"
                            f"</script>"
                        )
                        if "<head>" in html_text:
                            html_text = html_text.replace("<head>", f"<head>\n  {injection}", 1)
                        else:
                            html_text = injection + "\n" + html_text
                        body = html_text.encode("utf-8")
                        self.send_response(200)
                        self.send_header("Content-Type", "text/html; charset=utf-8")
                        self.send_header("Content-Length", str(len(body)))
                        self.send_header("Cache-Control", "no-cache")
                        self.end_headers()
                        self.wfile.write(body)
                        return True
                    except Exception as e:
                        self.send_json(500, {"error": f"Failed to serve shared folder viewer: {e}"})
                        return True
                else:
                    self.send_json(500, {"error": "Shared folder viewer not installed"})
                    return True

            # If file: serve inline or as download
            as_download = (query.get("download", ["0"])[0] == "1")
            if as_download:
                self.serve_storage_file_download(target_item)
            else:
                self.serve_storage_file_inline(target_item)
            return True

        # 3b. Public Storage Share: GET /storage/s/<share_id>
        if path.startswith("/storage/s/"):
            share_id = path[len("/storage/s/"):].strip("/")
            if not share_id or re.search(r'[^a-zA-Z0-9_-]', share_id):
                self.send_json(404, {"error": "Share link not found", "status": 404})
                return True

            share = get_share_by_id(share_id)
            if not share or share.get("revoked", False):
                self.send_json(404, {"error": "This share link has been revoked or does not exist", "status": 404})
                return True

            target_node = share.get("node_id", "")
            rel_path = share.get("path", "")
            is_local, remote_endpoint = self._app().resolve_target_node_endpoint(target_node)
            if remote_endpoint == "INVALID":
                self.send_json(404, {"error": "Storage node for this share is not available", "status": 404})
                return True

            if not is_local and remote_endpoint:
                self.proxy_to_remote_storage(remote_endpoint, "GET", "/storage/download", {"path": rel_path})
                return True

            try:
                target_file = resolve_safe_storage_path(rel_path)
            except ValueError as e:
                self.send_json(403, {"error": str(e), "status": 403})
                return True

            if not target_file.exists() or not target_file.is_file():
                self.send_json(404, {"error": "Shared file not found", "status": 404})
                return True

            self.serve_storage_file_inline(target_file)
            return True

        # 3c. Storage Subsystem: GET /storage/share (or /storage/shares)
        if path in ("/storage/share", "/storage/shares"):
            if not self.check_auth():
                self.send_json(401, {"error": "Unauthorized"})
                return True

            target_node = query.get("node", [""])[0]
            req_path = query.get("path", [""])[0]

            if not req_path:
                db = load_shares_db()
                active = [s for s in db.get("shares", {}).values() if not s.get("revoked")]
                self.send_json(200, {"shares": active})
                return True

            active_share = find_active_share(target_node, req_path)
            if active_share:
                pub_base = self.get_public_base_url()
                s_path = (active_share.get("path") or req_path).replace("\\", "/").strip("/")
                encoded_path = "/".join(urllib.parse.quote(seg) for seg in s_path.split("/"))
                is_dir = bool(active_share.get("is_dir") or active_share.get("item_type") == "folder")
                share_url = f"{pub_base}/share/{encoded_path}"
                self.send_json(200, {
                    "shared": True,
                    "share_id": active_share["share_id"],
                    "is_dir": is_dir,
                    "allow_upload": bool(active_share.get("allow_upload", False)),
                    "pin_protected": bool(active_share.get("pin_protected", False)),
                    "url": share_url,
                    "share_url": share_url,
                    "path_url": share_url,
                    "token_url": f"{pub_base}/share/{active_share['share_id']}",
                    "stable_url": share_url,
                    "path": s_path,
                    "created_at": active_share.get("created_at")
                })
            else:
                self.send_json(200, {"shared": False})
            return True

        # 4. Storage Subsystem: GET /storage/nodes
        if path == "/storage/nodes":
            if not self.check_auth():
                self.send_json(401, {"error": "Unauthorized"})
                return True
            self.send_json(200, get_cluster_storage_nodes())
            return True

        # 4b. Storage Subsystem: GET /storage/recent
        if path == "/storage/recent":
            if not self.check_auth():
                self.send_json(401, {"error": "Unauthorized"})
                return True
            target_node = query.get("node", [""])[0]
            is_local, remote_endpoint = self._app().resolve_target_node_endpoint(target_node)
            if self.handle_remote_node_status(remote_endpoint, target_node):
                return True
            if not is_local and remote_endpoint:
                self.proxy_to_remote_storage(remote_endpoint, "GET", "/storage/recent", query)
                return True
            ensure_storage_root()
            limit = int(query.get("limit", ["50"])[0] or 50)
            cfg = self._app().load_config()
            local_nid = cfg.get("NODE_ID", cfg.get("node_id", ""))
            items = list_recent_files(STORAGE_ROOT, limit=limit, node_id=local_nid)
            self.send_json(200, {"items": items, "count": len(items)})
            return True

        # 4c. Storage Subsystem: GET /storage/large
        if path == "/storage/large":
            if not self.check_auth():
                self.send_json(401, {"error": "Unauthorized"})
                return True
            target_node = query.get("node", [""])[0]
            is_local, remote_endpoint = self._app().resolve_target_node_endpoint(target_node)
            if self.handle_remote_node_status(remote_endpoint, target_node):
                return True
            if not is_local and remote_endpoint:
                self.proxy_to_remote_storage(remote_endpoint, "GET", "/storage/large", query)
                return True
            ensure_storage_root()
            limit = int(query.get("limit", ["50"])[0] or 50)
            min_bytes = int(query.get("min_bytes", ["0"])[0] or 0)
            cfg = self._app().load_config()
            local_nid = cfg.get("NODE_ID", cfg.get("node_id", ""))
            items = list_large_files(STORAGE_ROOT, min_bytes=min_bytes, limit=limit, node_id=local_nid)
            self.send_json(200, {"items": items, "count": len(items)})
            return True

        # 4d. Storage Subsystem: GET /storage/pins
        if path == "/storage/pins":
            if not self.check_auth():
                self.send_json(401, {"error": "Unauthorized"})
                return True
            ensure_storage_root()
            meta = load_storage_meta(STORAGE_ROOT)
            pins = meta.get("pins", [])
            self.send_json(200, {"pins": pins, "count": len(pins)})
            return True

        # 4e. Storage Subsystem: GET /storage/shortcuts
        if path == "/storage/shortcuts":
            if not self.check_auth():
                self.send_json(401, {"error": "Unauthorized"})
                return True
            ensure_storage_root()
            meta = load_storage_meta(STORAGE_ROOT)
            shortcuts = meta.get("shortcuts", [])
            self.send_json(200, {"shortcuts": shortcuts, "count": len(shortcuts)})
            return True

        # 4f. Storage Subsystem: GET /storage/shares (list all active shares)
        if path == "/storage/shares":
            if not self.check_auth():
                self.send_json(401, {"error": "Unauthorized"})
                return True
            shares = list_active_shares()
            self.send_json(200, {"shares": shares, "count": len(shares)})
            return True

        # 4g. Storage Subsystem: GET /storage/trash
        if path == "/storage/trash":
            if not self.check_auth():
                self.send_json(401, {"error": "Unauthorized"})
                return True
            target_node = query.get("node", [""])[0]
            is_local, remote_endpoint = self._app().resolve_target_node_endpoint(target_node)
            if self.handle_remote_node_status(remote_endpoint, target_node):
                return True
            if not is_local and remote_endpoint:
                self.proxy_to_remote_storage(remote_endpoint, "GET", "/storage/trash", query)
                return True
            ensure_storage_root()
            items = list_trash(STORAGE_ROOT)
            self.send_json(200, {"items": items, "count": len(items)})
            return True

        # 4h. Storage Subsystem: GET /storage/replicas
        if path == "/storage/replicas":
            if not self.check_auth():
                self.send_json(401, {"error": "Unauthorized"})
                return True
            req_path = query.get("path", [""])[0].replace("\\", "/").strip("/")
            target_node = query.get("node", [""])[0]
            if target_node and target_node not in ("auto", "cluster"):
                is_loc, remote_ep = self._app().resolve_target_node_endpoint(target_node)
                if self.handle_remote_node_status(remote_ep, target_node):
                    return True
                if not is_loc and remote_ep:
                    self.proxy_to_remote_storage(remote_ep, "GET", "/storage/replicas", query)
                    return True
            ensure_storage_root()
            meta = load_storage_meta(STORAGE_ROOT)
            replicated = meta.get("replicated", [])
            cfg = self._app().load_config()
            local_nid = cfg.get("NODE_ID", cfg.get("node_id", ""))
            local_name = cfg.get("NODE_NAME", cfg.get("name", local_nid))
            if not req_path:
                self.send_json(200, {"replicated": replicated, "count": len(replicated)})
                return True
            holders = []
            try:
                cand = resolve_safe_storage_path(req_path)
                if cand.exists():
                    holders.append({"node_id": local_nid, "name": local_name, "local": True})
            except ValueError:
                pass
            for rep in replicated:
                rp = (rep.get("path") or "").replace("\\", "/").strip("/")
                if rp and (req_path == rp or req_path.startswith(rp + "/")):
                    tgt = rep.get("target_node")
                    if tgt and not any(h["node_id"] == tgt for h in holders):
                        holders.append({"node_id": tgt, "name": rep.get("target_node_name") or tgt, "local": False, "replicated": True})
            self.send_json(200, {"path": req_path, "holders": holders, "replicated": any(req_path == (r.get("path") or "").strip("/") or req_path.startswith((r.get("path") or "").strip("/") + "/") for r in replicated)})
            return True

        # 4i. Storage Subsystem: GET /storage/apps (App Storage manifest, cached 120s)
        if path == "/storage/apps":
            if not self.check_auth():
                self.send_json(401, {"error": "Unauthorized"})
                return True
            target_node = query.get("node", [""])[0]
            is_local, remote_endpoint = self._app().resolve_target_node_endpoint(target_node)
            if self.handle_remote_node_status(remote_endpoint, target_node):
                return True
            if not is_local and remote_endpoint:
                self.proxy_to_remote_storage(remote_endpoint, "GET", "/storage/apps", query)
                return True
            force = query.get("refresh", ["0"])[0] in ("1", "true")
            cfg = self._app().load_config()
            local_nid = cfg.get("NODE_ID", cfg.get("node_id", ""))
            local_name = cfg.get("NODE_NAME", cfg.get("name", local_nid))
            data = collect_app_storage(BASE_DIR, local_nid, local_name, force_refresh=force)
            self.send_json(200, data)
            return True

        # 4j. Storage Subsystem: GET /storage/apps/browse (read-only app folder inspection)
        if path == "/storage/apps/browse":
            if not self.check_auth():
                self.send_json(401, {"error": "Unauthorized"})
                return True
            target_node = query.get("node", [""])[0]
            is_local, remote_endpoint = self._app().resolve_target_node_endpoint(target_node)
            if self.handle_remote_node_status(remote_endpoint, target_node):
                return True
            if not is_local and remote_endpoint:
                self.proxy_to_remote_storage(remote_endpoint, "GET", "/storage/apps/browse", query)
                return True
            raw_p = query.get("path", [""])[0]
            safe_dir = is_safe_app_browse_path(BASE_DIR, raw_p)
            if not safe_dir:
                self.send_json(403, {"error": "Path is outside allowed app storage roots"})
                return True
            if not safe_dir.exists() or not safe_dir.is_dir():
                self.send_json(404, {"error": "Directory not found"})
                return True
            items = []
            try:
                with os.scandir(safe_dir) as entries:
                    for entry in entries:
                        try:
                            st = entry.stat(follow_symlinks=False)
                            is_d = entry.is_dir(follow_symlinks=False)
                            items.append({
                                "name": entry.name,
                                "is_dir": is_d,
                                "size_bytes": 0 if is_d else st.st_size,
                                "modified": st.st_mtime,
                            })
                        except OSError:
                            continue
            except OSError as e:
                self.send_json(500, {"error": f"Unable to read app directory: {e}"})
                return True
            items.sort(key=lambda x: (not x["is_dir"], x["name"].lower()))
            self.send_json(200, {"path": str(safe_dir), "read_only": True, "items": items, "count": len(items)})
            return True

        # 4k. Storage Subsystem: GET /storage/cluster/list (merged user uploads across all online nodes, no waste/app data)
        if path == "/storage/cluster/list":
            if not self.check_auth():
                self.send_json(401, {"error": "Unauthorized"})
                return True
            req_path = query.get("path", [""])[0]
            if req_path:
                try:
                    sanitize_relative_path(req_path)
                except ValueError as e:
                    self.send_json(403, {"error": str(e)})
                    return True

            RESERVED_CLUSTER_NAMES = {"system", "applications", "apps", "artifacts", "images", ".system", ".ps_trash"}
            cfg = self._app().load_config()
            local_nid = cfg.get("NODE_ID", cfg.get("node_id", ""))
            local_name = cfg.get("NODE_NAME", cfg.get("name", local_nid))

            merged_dirs = {}
            merged_files = []
            queried_nodes = []

            def _is_user_item(name: str, is_root: bool) -> bool:
                if not name or name.startswith("."):
                    return False
                if is_root and name.lower() in RESERVED_CLUSTER_NAMES:
                    return False
                return True

            # 1. Local node user uploads
            try:
                target_dir = resolve_safe_storage_path(req_path)
                if target_dir.exists() and target_dir.is_dir():
                    is_root = (target_dir == STORAGE_ROOT)
                    with os.scandir(target_dir) as entries:
                        for entry in entries:
                            if not _is_user_item(entry.name, is_root):
                                continue
                            try:
                                st = entry.stat(follow_symlinks=False)
                                is_d = entry.is_dir(follow_symlinks=False)
                                if is_d:
                                    drec = merged_dirs.setdefault(entry.name, {
                                        "name": entry.name,
                                        "is_dir": True,
                                        "size_bytes": 0,
                                        "modified": st.st_mtime,
                                        "extension": None,
                                        "node_id": local_nid,
                                        "node_name": local_name,
                                        "nodes": [],
                                    })
                                    drec["modified"] = max(drec["modified"], st.st_mtime)
                                    if local_name not in drec["nodes"]:
                                        drec["nodes"].append(local_name)
                                else:
                                    merged_files.append({
                                        "name": entry.name,
                                        "is_dir": False,
                                        "size_bytes": st.st_size,
                                        "modified": st.st_mtime,
                                        "extension": Path(entry.name).suffix.lstrip("."),
                                        "node_id": local_nid,
                                        "node_name": local_name,
                                    })
                            except OSError:
                                continue
                queried_nodes.append({"node_id": local_nid, "name": local_name, "ok": True})
            except Exception as e:
                queried_nodes.append({"node_id": local_nid, "name": local_name, "ok": False, "error": str(e)})

            # 2. Online storage-supported peer nodes
            enrollment_token = ""
            ef = self._app().SECRETS_DIR / "enrollment.token"
            if ef.exists():
                try:
                    enrollment_token = ef.read_text(encoding="utf-8").strip()
                except Exception:
                    pass
            try:
                nodes_info = get_cluster_storage_nodes().get("nodes", [])
            except Exception:
                nodes_info = []
            for n in nodes_info:
                if n.get("is_local") or (n.get("status") or "").upper() != "ONLINE" or n.get("storage_supported") is False:
                    continue
                pnid = n.get("node_id") or ""
                pname = n.get("name") or pnid
                is_loc, remote_ep = self._app().resolve_target_node_endpoint(pnid)
                if is_loc or not remote_ep or remote_ep in ("INVALID", "OFFLINE", "UNSUPPORTED"):
                    continue
                try:
                    url = f"{remote_ep.rstrip('/')}/storage/list?path={urllib.parse.quote(req_path)}"
                    hdrs = {"User-Agent": "PersonalServer-ClusterStorage/1.0"}
                    if enrollment_token:
                        hdrs["Authorization"] = f"Bearer {enrollment_token}"
                    req = urllib.request.Request(url, headers=hdrs)
                    with urllib.request.urlopen(req, timeout=3.0) as resp:
                        if resp.status == 200:
                            pdata = json.loads(resp.read().decode("utf-8"))
                            is_root = not req_path.strip("/")
                            for it in (pdata.get("items") or []):
                                iname = it.get("name", "")
                                if not _is_user_item(iname, is_root):
                                    continue
                                if it.get("is_dir"):
                                    drec = merged_dirs.setdefault(iname, {
                                        "name": iname,
                                        "is_dir": True,
                                        "size_bytes": 0,
                                        "modified": it.get("modified", 0),
                                        "extension": None,
                                        "node_id": pnid,
                                        "node_name": pname,
                                        "nodes": [],
                                    })
                                    drec["modified"] = max(float(drec.get("modified") or 0), float(it.get("modified") or 0))
                                    if pname not in drec["nodes"]:
                                        drec["nodes"].append(pname)
                                else:
                                    merged_files.append({
                                        "name": iname,
                                        "is_dir": False,
                                        "size_bytes": it.get("size_bytes", 0),
                                        "modified": it.get("modified", 0),
                                        "extension": it.get("extension") or Path(iname).suffix.lstrip("."),
                                        "node_id": pnid,
                                        "node_name": pname,
                                    })
                            queried_nodes.append({"node_id": pnid, "name": pname, "ok": True})
                except urllib.error.HTTPError as he:
                    if he.code == 404:
                        queried_nodes.append({"node_id": pnid, "name": pname, "ok": True})
                    else:
                        queried_nodes.append({"node_id": pnid, "name": pname, "ok": False, "error": f"HTTP {he.code}"})
                except Exception as e:
                    queried_nodes.append({"node_id": pnid, "name": pname, "ok": False, "error": str(e)})

            items = list(merged_dirs.values()) + merged_files
            items.sort(key=lambda x: (not x["is_dir"], x["name"].lower()))
            eligible = self._get_eligible_storage_candidates()
            total_free_bytes = sum(c["free_bytes"] for c in eligible if c["used_pct"] < 90.0)
            self.send_json(200, {
                "path": req_path,
                "mode": "cluster",
                "items": items,
                "count": len(items),
                "nodes": queried_nodes,
                "total_free_bytes": total_free_bytes,
                "total_free_human": _format_storage_bytes_human(total_free_bytes),
            })
            return True

        # 5. Storage Subsystem: GET /storage/list or GET /storage
        if path in ("/storage", "/storage/", "/storage/list"):
            if not self.check_auth():
                self.send_json(401, {"error": "Unauthorized"})
                return True

            req_path = query.get("path", [""])[0]
            if req_path:
                try:
                    sanitize_relative_path(req_path)
                except ValueError as e:
                    self.send_json(403, {"error": str(e)})
                    return True

            target_node = query.get("node", [""])[0]
            is_local, remote_endpoint = self._app().resolve_target_node_endpoint(target_node)
            if self.handle_remote_node_status(remote_endpoint, target_node):
                return True
            if not is_local and remote_endpoint:
                self.proxy_to_remote_storage(remote_endpoint, "GET", "/storage/list", query)
                return True

            req_path = query.get("path", [""])[0]
            try:
                target_dir = resolve_safe_storage_path(req_path)
            except ValueError as e:
                self.send_json(403, {"error": str(e)})
                return True

            if not target_dir.exists():
                self.send_json(404, {"error": f"Directory not found: {req_path}"})
                return True

            if not target_dir.is_dir():
                self.send_json(400, {"error": f"Path is a file, not a directory: {req_path}"})
                return True

            items = []
            RESERVED_SYSTEM_NAMES = {"system", "applications", "artifacts", "images", ".system"}
            try:
                with os.scandir(target_dir) as entries:
                    for entry in entries:
                        if entry.name.startswith("."):
                            continue
                        if target_dir == STORAGE_ROOT and entry.name.lower() in RESERVED_SYSTEM_NAMES:
                            continue
                        try:
                            stat = entry.stat(follow_symlinks=False)
                            is_dir = entry.is_dir(follow_symlinks=False)
                            items.append({
                                "name": entry.name,
                                "is_dir": is_dir,
                                "size_bytes": stat.st_size if not is_dir else 0,
                                "modified": stat.st_mtime,
                                "extension": Path(entry.name).suffix.lstrip(".") if not is_dir else None
                            })
                        except Exception:
                            continue
            except Exception as e:
                self.send_json(500, {"error": f"Failed to list directory: {e}"})
                return True

            # Sort: directories first, then alphabetically
            items.sort(key=lambda x: (not x["is_dir"], x["name"].lower()))

            rel_display = str(target_dir.relative_to(STORAGE_ROOT)).replace("\\", "/")
            if rel_display == ".":
                rel_display = ""

            self.send_json(200, {
                "path": rel_display,
                "items": items,
                "count": len(items)
            })
            return True

        # 6. Storage Subsystem: GET /storage/download
        if path == "/storage/download":
            if not self.check_auth():
                self.send_json(401, {"error": "Unauthorized"})
                return True

            req_path = query.get("path", [""])[0]
            if req_path:
                try:
                    sanitize_relative_path(req_path)
                except ValueError as e:
                    self.send_json(403, {"error": str(e)})
                    return True

            target_node = query.get("node", [""])[0]
            is_local, remote_endpoint = self._app().resolve_target_node_endpoint(target_node)
            if self.handle_remote_node_status(remote_endpoint, target_node):
                return True
            if not is_local and remote_endpoint:
                self.proxy_to_remote_storage(remote_endpoint, "GET", "/storage/download", query)
                return True

            req_path = query.get("path", [""])[0]
            try:
                target_file = resolve_safe_storage_path(req_path)
            except ValueError as e:
                self.send_json(403, {"error": str(e)})
                return True

            if not target_file.exists():
                self.send_json(404, {"error": "File or folder not found"})
                return True

            # Directory ZIP archive download
            if target_file.is_dir():
                folder_name = target_file.name if target_file != STORAGE_ROOT else "storage_archive"
                if not folder_name:
                    folder_name = "storage_archive"
                zip_filename = f"{folder_name}.zip"

                tmp_zip = tempfile.NamedTemporaryFile(suffix=".zip", delete=False)
                tmp_zip_path = Path(tmp_zip.name)
                tmp_zip.close()

                try:
                    with zipfile.ZipFile(tmp_zip_path, mode="w", compression=zipfile.ZIP_DEFLATED, allowZip64=True) as zf:
                        for root_dir, dirs, files in os.walk(target_file, followlinks=False):
                            root_path = Path(root_dir)
                            # Safe symlink handling for directories: prevent symlink escapes
                            safe_dirs = []
                            for d in dirs:
                                d_path = root_path / d
                                if d_path.is_symlink():
                                    try:
                                        resolved = d_path.resolve()
                                        resolved.relative_to(target_file)
                                        safe_dirs.append(d)
                                    except Exception:
                                        continue
                                else:
                                    safe_dirs.append(d)
                            dirs[:] = safe_dirs

                            # Preserve empty directories
                            if not dirs and not files and root_path != target_file:
                                rel_dir = os.path.relpath(root_path, target_file).replace("\\", "/")
                                if rel_dir != "." and not rel_dir.startswith("/") and ".." not in rel_dir.split("/"):
                                    zinfo = zipfile.ZipInfo(f"{rel_dir}/")
                                    zinfo.external_attr = 0o755 << 16
                                    zf.writestr(zinfo, b"")

                            for f in files:
                                f_path = root_path / f
                                if f_path.is_symlink():
                                    try:
                                        resolved = f_path.resolve()
                                        resolved.relative_to(target_file)
                                    except Exception:
                                        continue
                                rel_file = os.path.relpath(f_path, target_file).replace("\\", "/")
                                if rel_file.startswith("/") or rel_file.startswith("\\") or ".." in rel_file.split("/"):
                                    continue
                                try:
                                    zf.write(f_path, arcname=rel_file)
                                except (OSError, IOError, PermissionError) as e:
                                    self.send_json(500, {"error": f"Failed to read file '{f}' for archive: {e}"})
                                    return True

                    zip_size = tmp_zip_path.stat().st_size
                    ascii_filename = re.sub(r'[^a-zA-Z0-9._-]', '_', zip_filename)
                    utf8_filename = urllib.parse.quote(zip_filename, safe="")

                    self.send_response(200)
                    self.send_header("Content-Type", "application/zip")
                    self.send_header("Content-Length", str(zip_size))
                    self.send_header("Content-Disposition", f'attachment; filename="{ascii_filename}"; filename*=UTF-8\'\'{utf8_filename}')
                    self.send_header("Access-Control-Allow-Origin", "*")
                    self.end_headers()

                    with open(tmp_zip_path, "rb") as zf_in:
                        while True:
                            chunk = zf_in.read(65536)
                            if not chunk:
                                break
                            self.wfile.write(chunk)
                except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, TimeoutError, socket.timeout):
                    self.close_connection = True
                    return True
                except Exception as e:
                    self.send_json(500, {"error": f"Failed to generate ZIP archive: {e}"})
                    return True
                finally:
                    if tmp_zip_path.exists():
                        try:
                            tmp_zip_path.unlink()
                        except Exception:
                            pass
                return True

            # Single file download
            file_size = target_file.stat().st_size
            filename = target_file.name
            ascii_filename = re.sub(r'[^a-zA-Z0-9._-]', '_', filename)
            utf8_filename = urllib.parse.quote(filename, safe="")

            self.send_response(200)
            self.send_header("Content-Type", "application/octet-stream")
            self.send_header("Content-Length", str(file_size))
            self.send_header("Content-Disposition", f'attachment; filename="{ascii_filename}"; filename*=UTF-8\'\'{utf8_filename}')
            self.send_header("Access-Control-Allow-Origin", "*")
            self.end_headers()

            # Stream file in 64KB chunks
            try:
                with open(target_file, "rb") as f:
                    while True:
                        chunk = f.read(65536)
                        if not chunk:
                            break
                        self.wfile.write(chunk)
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, TimeoutError, socket.timeout):
                self.close_connection = True
                return True
            return True

        # 7. Storage Usage: GET /storage/usage
        if path == "/storage/usage":
            if not self.check_auth():
                self.send_json(401, {"error": "Unauthorized"})
                return True
            req_path = query.get("path", [""])[0]
            if req_path:
                try:
                    sanitize_relative_path(req_path)
                except ValueError as e:
                    self.send_json(403, {"error": str(e)})
                    return True

            target_node = query.get("node", [""])[0]
            is_local, remote_endpoint = self._app().resolve_target_node_endpoint(target_node)
            if self.handle_remote_node_status(remote_endpoint, target_node):
                return True
            if not is_local and remote_endpoint:
                self.proxy_to_remote_storage(remote_endpoint, "GET", "/storage/usage", query)
                return True

            ensure_storage_root()
            total_size = 0
            file_count = 0
            dir_count = 0
            RESERVED_SYSTEM_NAMES = {"system", "applications", "artifacts", "images", ".system"}
            for root, dirs, files in os.walk(STORAGE_ROOT):
                # Filter out system and hidden directories
                dirs[:] = [d for d in dirs if not d.startswith(".") and (root != str(STORAGE_ROOT) or d.lower() not in RESERVED_SYSTEM_NAMES)]
                dir_count += len(dirs)
                for f in files:
                    if f.startswith("."):
                        continue
                    file_count += 1
                    fp = os.path.join(root, f)
                    try:
                        total_size += os.path.getsize(fp)
                    except Exception:
                        pass

            sys_info = get_system_info()
            self.send_json(200, {
                "storage_root": str(STORAGE_ROOT),
                "used_bytes": total_size,
                "files_count": file_count,
                "folders_count": dir_count,
                "disk": sys_info.get("storage", {})
            })
            return True

        # 6b. Storage Subsystem: GET /storage/preview (Inline Document & Media Preview)
        if path in ("/storage/preview", "/storage/preview-doc"):
            is_doc_preview = (path == "/storage/preview-doc")
            target_node = query.get("node", [""])[0]
            req_path = query.get("path", [""])[0]
            if not req_path:
                self.send_json(400, {"error": "Missing 'path' parameter", "status": 400})
                return True

            try:
                sanitize_relative_path(req_path)
            except ValueError as e:
                self.send_json(403, {"error": str(e), "status": 403})
                return True

            if not self.check_auth():
                self.send_json(401, {"error": "Unauthorized", "status": 401})
                return True

            is_local, remote_endpoint = self._app().resolve_target_node_endpoint(target_node)
            if self.handle_remote_node_status(remote_endpoint, target_node):
                return True

            if not is_local and remote_endpoint:
                self.proxy_to_remote_storage(remote_endpoint, "GET", path, query)
                return True

            try:
                target_file = resolve_safe_storage_path(req_path)
            except ValueError as e:
                self.send_json(403, {"error": str(e), "status": 403})
                return True

            if not target_file.exists() or not target_file.is_file():
                self.send_json(404, {"error": "File not found", "status": 404})
                return True

            canonical_rel = str(target_file.relative_to(STORAGE_ROOT)).replace("\\", "/")
            active_share = find_active_share(target_node, canonical_rel)
            is_shared = active_share is not None and not active_share.get("revoked", False)

            # If not publicly shared, preview requires administrative or authenticated access
            if not is_shared and not self.check_auth():
                self.send_json(401, {"error": "Unauthorized", "status": 401})
                return True

            if is_doc_preview:
                try:
                    from doc_preview import render_rich_preview_json
                    self.send_json(200, render_rich_preview_json(target_file))
                except ValueError as ve:
                    self.send_json(400, {"error": str(ve)})
                except Exception as ex:
                    self.send_json(500, {"error": f"Failed rendering document preview: {ex}"})
                return True

            self.serve_storage_file_inline(target_file, is_preview=True, transcode=(query.get("transcode", ["0"])[0] == "1"))
            return True

        # 6c. Stable Path-Based Storage File Route: GET /storage/<path>
        if path.startswith("/storage/") and not path.startswith("/storage/s/"):
            raw_subpath = path[len("/storage/"):].strip("/")
            first_seg = raw_subpath.split("/")[0] if raw_subpath else ""

            if first_seg not in RESERVED_STORAGE_ROUTES:
                try:
                    decoded_rel_path = urllib.parse.unquote(raw_subpath)
                except Exception:
                    self.send_json(400, {"error": "Malformed URL path encoding", "status": 400})
                    return True

                if not decoded_rel_path or "\0" in decoded_rel_path:
                    self.send_json(404, {"error": "File not found", "status": 404})
                    return True

                target_node = query.get("node", [""])[0]
                is_local, remote_endpoint = self._app().resolve_target_node_endpoint(target_node)
                if remote_endpoint == "INVALID":
                    self.send_json(404, {"error": "Storage node not found", "status": 404})
                    return True

                if not is_local and remote_endpoint:
                    encoded_sub = "/".join(urllib.parse.quote(s) for s in decoded_rel_path.split("/"))
                    self.proxy_to_remote_storage(remote_endpoint, "GET", f"/storage/{encoded_sub}", query)
                    return True

                try:
                    target_file = resolve_safe_storage_path(decoded_rel_path)
                except ValueError:
                    # Path traversal or escape attempts receive 404 to avoid leaking filesystem layout
                    self.send_json(404, {"error": "File not found", "status": 404})
                    return True

                # Directories cannot be accessed through public file URLs
                if not target_file.exists() or not target_file.is_file():
                    self.send_json(404, {"error": "File not found", "status": 404})
                    return True

                # Canonicalize relative path against STORAGE_ROOT
                canonical_rel_path = str(target_file.relative_to(STORAGE_ROOT)).replace("\\", "/")
                active_share = find_active_share(target_node, canonical_rel_path)
                if not active_share:
                    active_share = find_active_folder_share_for_path(target_node, canonical_rel_path)
                is_shared = active_share is not None and not active_share.get("revoked", False)

                if is_shared:
                    # Public access permitted for explicitly shared file
                    self.serve_storage_file_inline(target_file)
                    return True

                # If sharing is OFF, allow explicitly authenticated user/admin to access directly
                if self.check_auth(require_explicit=True):
                    self.serve_storage_file_inline(target_file)
                    return True

                # Unauthenticated access to unshared/revoked private file: ALWAYS return 404
                # (Prevents enumeration of private file names)
                self.send_json(404, {"error": "File not found", "status": 404})
                return True

        # 7. Session Info: GET /api/session
        return False

    def handle_storage_post(self, path: str, query: dict) -> bool:
        """Handles POST /storage/* routes including 90 MB chunked uploads."""
        app_mod = self._app()
        BASE_DIR = app_mod.BASE_DIR
        STORAGE_ROOT = app_mod.STORAGE_ROOT
        MAX_UPLOAD_BYTES = app_mod.MAX_UPLOAD_BYTES
        resolve_target_node_endpoint = app_mod.resolve_target_node_endpoint
        resolve_safe_storage_path = app_mod.resolve_safe_storage_path
        ensure_storage_root = app_mod.ensure_storage_root
        get_cluster_storage_nodes = app_mod.get_cluster_storage_nodes
        if path.startswith("/share/"):
            raw_share_sub = path[len("/share/"):].strip("/")
            parts = raw_share_sub.split("/")
            if len(parts) != 2 or parts[1] not in ("upload", "mkdir", "unlock"):
                self.send_json(404, {"error": "Share endpoint not found", "status": 404})
                return True

            share_id, action = parts[0], parts[1]
            if not re.match(r'^[a-zA-Z0-9_-]{16,32}$', share_id):
                self.send_json(404, {"error": "Share link not found", "status": 404})
                return True

            share = get_share_by_id(share_id)
            if not share or share.get("revoked", False):
                self.send_json(404, {"error": "This share link has been revoked or does not exist", "status": 404})
                return True

            if action == "unlock":
                body = self.read_json_body() or {}
                pin = str(body.get("pin", ""))
                if not verify_share_pin(share, pin):
                    self.send_json(401, {"error": "Incorrect PIN or password"})
                    return True
                token_val = self._make_share_unlock_token(share)
                is_https = (self.headers.get("X-Forwarded-Proto", "").lower() == "https") if self.headers else False
                cookie_hdr = f"ps_share_auth_{share_id}={token_val}; Path=/share/; HttpOnly; SameSite=Lax"
                if is_https:
                    cookie_hdr += "; Secure"
                resp_bytes = json.dumps({"unlocked": True}).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Set-Cookie", cookie_hdr)
                self.send_header("Content-Length", str(len(resp_bytes)))
                self.end_headers()
                self.wfile.write(resp_bytes)
                return True

            if not self._is_share_unlocked(share):
                self.send_json(401, {"error": "PIN or password required", "pin_required": True})
                return True

            is_dir_share = bool(share.get("is_dir") or share.get("item_type") == "folder")
            if not is_dir_share or not share.get("allow_upload", False):
                self.send_json(403, {"error": "Public upload is not enabled for this shared folder", "status": 403})
                return True

            target_node = share.get("node_id", "")
            share_rel_path = share.get("path", "").replace("\\", "/").strip("/")
            is_local, remote_endpoint = self._app().resolve_target_node_endpoint(target_node)
            if remote_endpoint == "INVALID":
                self.send_json(404, {"error": "Storage node for this share is not available", "status": 404})
                return True

            content_len = int(self.headers.get("Content-Length", 0))
            if MAX_UPLOAD_BYTES is not None and content_len > MAX_UPLOAD_BYTES:
                self.send_json(413, {"error": f"Upload exceeds maximum allowed size ({MAX_UPLOAD_BYTES // (1024*1024)} MB)"})
                return True

            if not is_local and remote_endpoint:
                body_bytes = self.rfile.read(content_len) if content_len > 0 else None
                self.proxy_to_remote_storage(remote_endpoint, "POST", f"/share/{share_id}/{action}", query, body_bytes)
                return True

            subpath = query.get("subpath", [""])[0].replace("\\", "/").strip("/")
            if subpath:
                try:
                    subpath = sanitize_relative_path(subpath)
                except ValueError as e:
                    self.send_json(403, {"error": str(e)})
                    return True
                full_rel = f"{share_rel_path}/{subpath}" if share_rel_path else subpath
            else:
                full_rel = share_rel_path

            try:
                folder_base = resolve_safe_storage_path(share_rel_path)
                target_dir = resolve_safe_storage_path(full_rel)
                target_dir.resolve().relative_to(folder_base.resolve())
            except ValueError:
                self.send_json(403, {"error": "Access denied: Folder boundary violation"})
                return True

            if action == "mkdir":
                body = self.read_json_body()
                folder_name = (body or {}).get("name", "").strip()
                if not folder_name:
                    self.send_json(400, {"error": "Missing folder name"})
                    return True
                try:
                    body_subpath = (body or {}).get("subpath", "")
                    if body_subpath and not subpath:
                        clean_sub = sanitize_relative_path(str(body_subpath).replace("\\", "/").strip("/"))
                        mkdir_base = resolve_safe_storage_path(
                            f"{share_rel_path}/{clean_sub}" if (share_rel_path and clean_sub) else (share_rel_path or clean_sub)
                        )
                        mkdir_base.resolve().relative_to(folder_base.resolve())
                    else:
                        mkdir_base = target_dir
                    clean_folder = sanitize_relative_path(folder_name)
                    if not clean_folder:
                        raise ValueError("Invalid folder name")
                    new_dir = (mkdir_base / clean_folder).resolve()
                    new_dir.relative_to(folder_base.resolve())
                    new_dir.mkdir(parents=True, exist_ok=True)
                    self.send_json(200, {"status": "created", "name": new_dir.name})
                except ValueError as e:
                    self.send_json(403, {"error": str(e)})
                except Exception as e:
                    self.send_json(500, {"error": str(e)})
                return True

            # action == "upload" (multipart with 90 MB chunk support strictly confined to folder_base)
            target_dir.mkdir(parents=True, exist_ok=True)
            content_type = self.headers.get("Content-Type", "")
            if "multipart/form-data" not in content_type:
                self.send_json(400, {"error": "Expected multipart/form-data upload"})
                return True

            boundary = ""
            for part in content_type.split(";"):
                part = part.strip()
                if part.startswith("boundary="):
                    boundary = part[9:].strip('"')
                    break
            if not boundary:
                self.send_json(400, {"error": "Missing boundary in multipart form data"})
                return True

            raw_data = self.rfile.read(content_len)
            parts = raw_data.split(b"--" + boundary.encode("utf-8"))
            saved_files = []
            for part in parts:
                if b"Content-Disposition" in part and b"filename=" in part:
                    header_part, file_data = part.split(b"\r\n\r\n", 1)
                    if file_data.endswith(b"\r\n"):
                        file_data = file_data[:-2]
                    elif file_data.endswith(b"\n"):
                        file_data = file_data[:-1]

                    match = re.search(rb'filename="?([^";\r\n]+)"?', header_part)
                    if not match:
                        continue
                    raw_filename = match.group(1).decode("utf-8", errors="ignore").strip()
                    rel_candidate = query.get("relative_path", [""])[0] or raw_filename
                    try:
                        clean_rel = sanitize_relative_path(rel_candidate)
                        dest_path = (target_dir / clean_rel).resolve()
                        dest_path.relative_to(folder_base.resolve())
                    except ValueError:
                        self.send_json(403, {"error": "Access Denied: Path escapes shared folder"})
                        return True

                    raw_upload_id = query.get("upload_id", [""])[0]
                    safe_upload_id = re.sub(r'[^a-zA-Z0-9_-]', '', raw_upload_id)
                    try:
                        chunk_index = int(query.get("chunk_index", ["0"])[0])
                        total_chunks = int(query.get("total_chunks", ["1"])[0])
                    except ValueError:
                        self.send_json(400, {"error": "Invalid chunk_index or total_chunks"})
                        return True
                    is_chunked = bool(safe_upload_id and total_chunks > 1)
                    if is_chunked and (chunk_index < 0 or chunk_index >= total_chunks):
                        self.send_json(400, {"error": "chunk_index out of range"})
                        return True

                    if dest_path.exists() and (not is_chunked or chunk_index == 0):
                        dest_path = get_unique_conflict_path(dest_path)

                    dest_path.parent.mkdir(parents=True, exist_ok=True)
                    if is_chunked:
                        part_path = dest_path.parent / f".part_{dest_path.name}_{safe_upload_id}"
                        if chunk_index == 0:
                            with open(part_path, "wb") as f:
                                f.write(file_data)
                        else:
                            if not part_path.exists():
                                self.send_json(400, {"error": "Missing initial upload chunk"})
                                return True
                            with open(part_path, "ab") as f:
                                f.write(file_data)
                        if chunk_index < total_chunks - 1:
                            self.send_json(200, {"status": "chunk_uploaded", "chunk_index": chunk_index, "total_chunks": total_chunks})
                            return True
                        os.replace(part_path, dest_path)
                        final_size = dest_path.stat().st_size if dest_path.exists() else len(file_data)
                    else:
                        tmp_path = dest_path.parent / f".tmp_{dest_path.name}_{secrets.token_hex(4)}"
                        with open(tmp_path, "wb") as f:
                            f.write(file_data)
                        os.replace(tmp_path, dest_path)
                        final_size = len(file_data)

                    saved_files.append({"name": dest_path.name, "size_bytes": final_size, "status": "uploaded"})

            if not saved_files:
                self.send_json(400, {"error": "No valid file data found in upload request"})
                return True
            self.send_json(200, {"status": "uploaded", "files": [f["name"] for f in saved_files], "items": saved_files})
            return True

        if path == "/storage/share":
            if not self.check_auth():
                self.send_json(401, {"error": "Unauthorized"})
                return True

            body = self.read_json_body()
            if not body or not body.get("path"):
                self.send_json(400, {"error": "Missing 'path' parameter"})
                return True

            req_path = body.get("path", "").strip()
            try:
                sanitize_relative_path(req_path)
            except ValueError as e:
                self.send_json(403, {"error": str(e)})
                return True

            target_node = body.get("node", "").strip()

            is_local, remote_endpoint = self._app().resolve_target_node_endpoint(target_node)
            if self.handle_remote_node_status(remote_endpoint, target_node):
                return True

            filename = Path(req_path).name
            is_dir = False
            if is_local:
                try:
                    target_file = resolve_safe_storage_path(req_path)
                except ValueError as e:
                    self.send_json(403, {"error": str(e)})
                    return True

                if not target_file.exists():
                    self.send_json(404, {"error": "File not found"})
                    return True

                is_dir = target_file.is_dir()
                filename = target_file.name
            else:
                is_dir = bool(body.get("is_dir", False))
                filename = Path(req_path).name

            allow_upload = bool(body.get("allow_upload", False))
            pin_val = body.get("pin")
            clear_pin = bool(body.get("clear_pin", False))
            update_only = bool(body.get("update_only", False))

            try:
                existing = find_active_share(target_node, req_path) if update_only else None
                if existing and not existing.get("revoked", False):
                    share_record = update_share_options(
                        existing["share_id"],
                        allow_upload=(allow_upload if "allow_upload" in body else None),
                        pin=pin_val,
                        clear_pin=clear_pin,
                    )
                else:
                    share_record = create_share(
                        target_node,
                        req_path,
                        filename,
                        is_dir=is_dir,
                        allow_upload=allow_upload,
                        pin=(None if clear_pin else pin_val),
                    )
            except ValueError as ve:
                self.send_json(400, {"error": str(ve)})
                return True

            pub_base = self.get_public_base_url()
            clean_rel = str(target_file.relative_to(STORAGE_ROOT)).replace("\\", "/") if is_local else req_path.replace("\\", "/").strip("/")
            encoded_path = "/".join(urllib.parse.quote(seg) for seg in clean_rel.split("/"))
            share_url = f"{pub_base}/share/{encoded_path}"

            self.send_json(200, {
                "status": "enabled",
                "shared": True,
                "share_id": share_record["share_id"],
                "is_dir": is_dir,
                "allow_upload": bool(share_record.get("allow_upload", False)),
                "pin_protected": bool(share_record.get("pin_protected", False)),
                "url": share_url,
                "share_url": share_url,
                "path_url": share_url,
                "token_url": f"{pub_base}/share/{share_record['share_id']}",
                "stable_url": share_url,
                "path": clean_rel,
                "created_at": share_record["created_at"]
            })
            return True

        # Storage Subsystem: POST /storage/pins
        if path == "/storage/pins":
            if not self.check_auth():
                self.send_json(401, {"error": "Unauthorized"})
                return True
            body = self.read_json_body() or {}
            rel_path = (body.get("path") or "").replace("\\", "/").strip("/")
            if not rel_path:
                self.send_json(400, {"error": "Missing 'path'"})
                return True
            ensure_storage_root()
            meta = load_storage_meta(STORAGE_ROOT)
            pins = meta.setdefault("pins", [])
            if not any(p.get("path") == rel_path and p.get("node_id", "") == (body.get("node_id") or "") for p in pins):
                pins.insert(0, {
                    "path": rel_path,
                    "node_id": body.get("node_id") or "",
                    "is_dir": bool(body.get("is_dir", False)),
                    "label": body.get("label") or rel_path.split("/")[-1],
                    "pinned_at": get_current_iso_timestamp(),
                })
                save_storage_meta(STORAGE_ROOT, meta)
            self.send_json(200, {"status": "pinned", "pins": pins})
            return True

        # Storage Subsystem: POST /storage/shortcuts
        if path == "/storage/shortcuts":
            if not self.check_auth():
                self.send_json(401, {"error": "Unauthorized"})
                return True
            body = self.read_json_body() or {}
            rel_path = (body.get("path") or "").replace("\\", "/").strip("/")
            label = (body.get("label") or "").strip() or (rel_path.split("/")[-1] if rel_path else "Shortcut")
            ensure_storage_root()
            meta = load_storage_meta(STORAGE_ROOT)
            shortcuts = meta.setdefault("shortcuts", [])
            sc = {
                "id": f"sc_{secrets.token_hex(4)}",
                "label": label,
                "path": rel_path,
                "node_id": body.get("node_id") or "",
                "created_at": get_current_iso_timestamp(),
            }
            shortcuts.append(sc)
            save_storage_meta(STORAGE_ROOT, meta)
            self.send_json(201, {"status": "created", "shortcut": sc, "shortcuts": shortcuts})
            return True

        # Storage Subsystem: POST /storage/share/expiry
        if path == "/storage/share/expiry":
            if not self.check_auth():
                self.send_json(401, {"error": "Unauthorized"})
                return True
            body = self.read_json_body() or {}
            ident = body.get("share_id") or body.get("path") or ""
            expires_at = body.get("expires_at") or ""
            node_id = body.get("node") or body.get("node_id") or ""
            if not ident:
                self.send_json(400, {"error": "Missing 'share_id' or 'path'"})
                return True
            updated = set_share_expiry(ident, expires_at, node_id)
            if not updated:
                self.send_json(404, {"error": "Active share not found"})
                return True
            self.send_json(200, {"status": "updated", "share": updated})
            return True

        # Storage Subsystem: POST /storage/trash/restore
        if path == "/storage/trash/restore":
            if not self.check_auth():
                self.send_json(401, {"error": "Unauthorized"})
                return True
            target_node = query.get("node", [""])[0]
            body = self.read_json_body() or {}
            trash_id = body.get("trash_id") or query.get("trash_id", [""])[0]
            if not trash_id:
                self.send_json(400, {"error": "Missing 'trash_id'"})
                return True
            is_local, remote_endpoint = self._app().resolve_target_node_endpoint(target_node)
            if self.handle_remote_node_status(remote_endpoint, target_node):
                return True
            if not is_local and remote_endpoint:
                self.proxy_to_remote_storage(remote_endpoint, "POST", "/storage/trash/restore", query, body_bytes=json.dumps(body).encode("utf-8"))
                return True
            ensure_storage_root()
            res = restore_from_trash(STORAGE_ROOT, trash_id)
            if not res:
                self.send_json(404, {"error": "Trash item not found"})
                return True
            self.send_json(200, res)
            return True

        # Storage Subsystem: POST /storage/apps/cleanup (leftovers only)
        if path == "/storage/apps/cleanup":
            if not self.check_auth():
                self.send_json(401, {"error": "Unauthorized"})
                return True
            body = self.read_json_body() or {}
            target_id = (body.get("id") or "").strip()
            if not target_id or not body.get("confirmed"):
                self.send_json(400, {"error": "Missing 'id' or explicit 'confirmed': true"})
                return True
            cfg = self._app().load_config()
            local_nid = cfg.get("NODE_ID", cfg.get("node_id", ""))
            local_name = cfg.get("NODE_NAME", cfg.get("name", local_nid))
            data = collect_app_storage(BASE_DIR, local_nid, local_name, force_refresh=True)
            match = next((e for e in data.get("items", []) if e.get("id") == target_id and e.get("is_leftover")), None)
            if not match:
                self.send_json(404, {"error": "Flagged leftover item not found (refusing to delete active app data)"})
                return True
            safe_p = is_safe_app_browse_path(BASE_DIR, match.get("storage_path", ""))
            if not safe_p or not safe_p.exists():
                invalidate_app_storage_cache()
                self.send_json(200, {"status": "already_clean", "id": target_id})
                return True
            try:
                if safe_p.is_dir():
                    shutil.rmtree(safe_p)
                else:
                    safe_p.unlink()
                invalidate_app_storage_cache()
                self.send_json(200, {"status": "cleaned", "id": target_id, "path": str(safe_p)})
            except Exception as e:
                self.send_json(500, {"error": f"Cleanup failed: {e}"})
            return True

        # Storage Subsystem: POST /storage/replication (toggle 2-copy policy)
        if path == "/storage/replication":
            if not self.check_auth():
                self.send_json(401, {"error": "Unauthorized"})
                return True
            body = self.read_json_body() or {}
            rel_path = (body.get("path") or "").replace("\\", "/").strip("/")
            enabled = bool(body.get("enabled", True))
            if not rel_path:
                self.send_json(400, {"error": "Missing 'path'"})
                return True
            target_node_req = query.get("node", [""])[0] or (body.get("node") or "")
            if target_node_req and target_node_req not in ("auto", "cluster"):
                is_loc, remote_ep = self._app().resolve_target_node_endpoint(target_node_req)
                if self.handle_remote_node_status(remote_ep, target_node_req):
                    return True
                if not is_loc and remote_ep:
                    proxy_q = dict(query)
                    proxy_q["node"] = [target_node_req]
                    self.proxy_to_remote_storage(remote_ep, "POST", "/storage/replication", proxy_q, json.dumps(body).encode("utf-8"))
                    return True
            ensure_storage_root()
            meta = load_storage_meta(STORAGE_ROOT)
            replicated = meta.setdefault("replicated", [])
            if not enabled:
                meta["replicated"] = [r for r in replicated if (r.get("path") or "").strip("/") != rel_path]
                save_storage_meta(STORAGE_ROOT, meta)
                self.send_json(200, {"status": "disabled", "path": rel_path})
                return True
            cfg = self._app().load_config()
            local_nid = cfg.get("NODE_ID", cfg.get("node_id", ""))
            target_node = body.get("target_node") or ""
            target_node_name = target_node
            if not target_node:
                nodes_data = get_cluster_storage_nodes().get("nodes", [])
                peer = next((n for n in nodes_data if not n.get("is_local") and not _is_excluded_storage_node(n) and (n.get("status") or "").upper() == "ONLINE" and n.get("storage_supported", True)), None)
                if peer:
                    target_node = peer.get("node_id") or peer.get("name")
                    target_node_name = peer.get("name") or target_node
            existing = next((r for r in replicated if (r.get("path") or "").strip("/") == rel_path), None)
            rec = existing or {"path": rel_path, "source_node": local_nid, "enabled_at": get_current_iso_timestamp()}
            rec["target_node"] = target_node
            rec["target_node_name"] = target_node_name
            rec["last_sync_at"] = get_current_iso_timestamp()
            rec["last_status"] = "scheduled" if target_node else "no_peer_online"
            if not existing:
                replicated.append(rec)
            save_storage_meta(STORAGE_ROOT, meta)
            self.send_json(200, {"status": "enabled", "replication": rec})
            return True

        # Storage Subsystem: POST /storage/bulk (delete to Trash / pin / unpin)
        if path == "/storage/bulk":
            if not self.check_auth():
                self.send_json(401, {"error": "Unauthorized"})
                return True
            body = self.read_json_body() or {}
            action = (body.get("action") or "").lower()
            paths_list = body.get("paths") or []
            if not action or not isinstance(paths_list, list) or not paths_list:
                self.send_json(400, {"error": "Missing 'action' or non-empty 'paths'"})
                return True
            ensure_storage_root()
            results = []
            if action == "delete":
                for rp in paths_list:
                    try:
                        sanitize_relative_path(rp)
                        item = resolve_safe_storage_path(rp)
                        if item.exists() and item != STORAGE_ROOT:
                            move_to_trash(STORAGE_ROOT, item, rp)
                            results.append({"path": rp, "ok": True})
                        else:
                            results.append({"path": rp, "ok": False, "error": "Not found"})
                    except Exception as e:
                        results.append({"path": rp, "ok": False, "error": str(e)})
            elif action in ("pin", "unpin"):
                meta = load_storage_meta(STORAGE_ROOT)
                pins = meta.setdefault("pins", [])
                for rp in paths_list:
                    clean_rp = rp.replace("\\", "/").strip("/")
                    if action == "pin":
                        if not any(p.get("path") == clean_rp for p in pins):
                            pins.insert(0, {"path": clean_rp, "node_id": body.get("node_id") or "", "is_dir": False, "label": clean_rp.split("/")[-1], "pinned_at": get_current_iso_timestamp()})
                    else:
                        pins = [p for p in pins if p.get("path") != clean_rp]
                    results.append({"path": clean_rp, "ok": True})
                meta["pins"] = pins
                save_storage_meta(STORAGE_ROOT, meta)
            else:
                self.send_json(400, {"error": f"Unsupported bulk action: {action}"})
                return True
            self.send_json(200, {"action": action, "results": results})
            return True

        # 1. Storage Subsystem: POST /storage/mkdir
        if path == "/storage/mkdir":
            if not self.check_auth():
                self.send_json(401, {"error": "Unauthorized"})
                return True

            target_node = query.get("node", [""])[0]
            parent_rel = query.get("path", [""])[0]
            if parent_rel:
                try:
                    sanitize_relative_path(parent_rel)
                except ValueError as e:
                    self.send_json(403, {"error": str(e)})
                    return True

            if not target_node or target_node in ("auto", "cluster"):
                ok, is_local, chosen_id, chosen_name, remote_endpoint, err_msg = self._pick_storage_target_node(parent_rel, 0)
                if not ok:
                    self.send_json(507, {"error": err_msg})
                    return True
                target_node = chosen_id
            else:
                if target_node in EXCLUDED_STORAGE_NODES:
                    self.send_json(400, {"error": "Personal phone is excluded from cluster storage."})
                    return True
                is_local, remote_endpoint = self._app().resolve_target_node_endpoint(target_node)
                if self.handle_remote_node_status(remote_endpoint, target_node):
                    return True

            if not is_local and remote_endpoint:
                proxy_q = dict(query)
                proxy_q["node"] = [target_node]
                content_len = int(self.headers.get("Content-Length", 0))
                body_bytes = self.rfile.read(content_len) if content_len > 0 else None
                self.proxy_to_remote_storage(remote_endpoint, "POST", "/storage/mkdir", proxy_q, body_bytes)
                return True

            body = self.read_json_body()
            if not body or not body.get("name"):
                self.send_json(400, {"error": "Missing 'name' field for new folder"})
                return True

            folder_name = body.get("name", "").strip()
            allow_subpaths = bool(body.get("parents") or body.get("recursive") or "/" in folder_name or "\\" in folder_name)
            if not allow_subpaths and (re.search(r'[\\/:\*\?"<>\|\x00]', folder_name) or ".." in folder_name):
                self.send_json(400, {"error": "Invalid directory name"})
                return True
            if allow_subpaths:
                try:
                    folder_name = sanitize_relative_path(folder_name)
                except ValueError as e:
                    self.send_json(400, {"error": f"Invalid directory path: {e}"})
                    return True

            parent_rel = query.get("path", [""])[0] or body.get("path", "")
            try:
                parent_dir = resolve_safe_storage_path(parent_rel)
                target_dir = resolve_safe_storage_path(os.path.join(parent_rel, folder_name))
            except ValueError as e:
                self.send_json(403, {"error": str(e)})
                return True

            if target_dir.exists():
                self.send_json(409, {"error": "Directory already exists"})
                return True

            try:
                target_dir.mkdir(parents=True, exist_ok=False)
                self.send_json(200, {
                    "status": "created",
                    "path": str(target_dir.relative_to(STORAGE_ROOT)).replace("\\", "/")
                })
            except Exception as e:
                self.send_json(500, {"error": f"Failed to create directory: {e}"})
            return True

        # 2. Storage Subsystem: POST /storage/upload
        if path == "/storage/upload":
            if not self.check_auth():
                self.send_json(401, {"error": "Unauthorized"})
                return True

            target_node = query.get("node", [""])[0]
            target_dir_rel = query.get("path", [""])[0]
            if target_dir_rel:
                try:
                    sanitize_relative_path(target_dir_rel)
                except ValueError as e:
                    self.send_json(403, {"error": str(e)})
                    return True

            content_len = int(self.headers.get("Content-Length", 0))
            if MAX_UPLOAD_BYTES is not None and content_len > MAX_UPLOAD_BYTES:
                self.send_json(413, {"error": f"Upload exceeds maximum allowed size ({MAX_UPLOAD_BYTES // (1024*1024)} MB)"})
                return True

            upload_id_key = query.get("upload_id", [""])[0].strip()
            if not target_node or target_node in ("auto", "cluster"):
                # Keep all chunks of a multi-chunk upload on the same node
                cached_node = _UPLOAD_NODE_CACHE.get(upload_id_key) if upload_id_key else None
                if cached_node:
                    target_node = cached_node
                    is_local, remote_endpoint = self._app().resolve_target_node_endpoint(target_node)
                    if self.handle_remote_node_status(remote_endpoint, target_node):
                        return True
                else:
                    # For folder uploads, also check existing folder affinity using the top folder in relative_path
                    rel_hint = (query.get("relative_path", [""])[0] or "").replace("\\", "/").strip("/")
                    affinity_dir = target_dir_rel
                    if "/" in rel_hint:
                        top_folder = rel_hint.split("/", 1)[0]
                        affinity_dir = f"{target_dir_rel.strip('/')}/{top_folder}".strip("/") if target_dir_rel else top_folder
                    ok, is_local, chosen_id, chosen_name, remote_endpoint, err_msg = self._pick_storage_target_node(affinity_dir, content_len)
                    if not ok:
                        self.send_json(507, {"error": err_msg})
                        return True
                    target_node = chosen_id
                    if upload_id_key:
                        _UPLOAD_NODE_CACHE[upload_id_key] = chosen_id
            else:
                if target_node in EXCLUDED_STORAGE_NODES:
                    self.send_json(400, {"error": "Personal phone is excluded from cluster storage."})
                    return True
                is_local, remote_endpoint = self._app().resolve_target_node_endpoint(target_node)
                if self.handle_remote_node_status(remote_endpoint, target_node):
                    return True

            # Disk usage guard on local node: block new uploads at >= 90% full
            if is_local:
                try:
                    _u = shutil.disk_usage(str(STORAGE_ROOT if STORAGE_ROOT.exists() else BASE_DIR))
                    _pct = (_u.used / _u.total) * 100.0 if _u.total > 0 else 0.0
                    if _pct >= 90.0:
                        self.send_json(507, {"error": f"Storage nearly full ({_pct:.1f}% >= 90%). New uploads are temporarily blocked."})
                        return True
                except Exception:
                    pass

            if not is_local and remote_endpoint:
                proxy_q = dict(query)
                proxy_q["node"] = [target_node]
                body_bytes = self.rfile.read(content_len) if content_len > 0 else None
                self.proxy_to_remote_storage(remote_endpoint, "POST", "/storage/upload", proxy_q, body_bytes)
                return True

            target_dir_rel = query.get("path", [""])[0]
            try:
                target_dir = resolve_safe_storage_path(target_dir_rel)
            except ValueError as e:
                self.send_json(403, {"error": str(e)})
                return True

            if not target_dir.exists():
                target_dir.mkdir(parents=True, exist_ok=True)
            elif not target_dir.is_dir():
                self.send_json(400, {"error": "Upload target path is not a directory"})
                return True

            if content_len > 0:
                try:
                    disk_stat = shutil.disk_usage(target_dir)
                    if content_len > disk_stat.free:
                        self.send_json(507, {"error": f"Insufficient disk space on node ({content_len} bytes requested, {disk_stat.free} bytes available)"})
                        return True
                except Exception:
                    pass

            # Conflict policy: 'fail' (default), 'overwrite', 'skip', 'rename'
            conflict = query.get("conflict", ["fail"])[0].lower()
            if query.get("overwrite", ["false"])[0].lower() in ("true", "1"):
                conflict = "overwrite"

            # Case: Empty directory creation via upload
            is_dir_upload = query.get("is_dir", ["false"])[0].lower() in ("true", "1")
            if is_dir_upload:
                dir_rel = query.get("relative_path", [""])[0] or query.get("filepath", [""])[0]
                if not dir_rel:
                    self.send_json(400, {"error": "Missing directory path for is_dir upload"})
                    return True
                try:
                    clean_rel = sanitize_relative_path(dir_rel)
                    created_dir = (target_dir / clean_rel).resolve()
                    created_dir.relative_to(STORAGE_ROOT)
                    created_dir.relative_to(target_dir)
                    created_dir.mkdir(parents=True, exist_ok=True)
                    self.send_json(200, {
                        "status": "created",
                        "path": str(created_dir.relative_to(STORAGE_ROOT)).replace("\\", "/")
                    })
                except Exception as e:
                    self.send_json(400, {"error": str(e)})
                return True

            content_type = self.headers.get("Content-Type", "")

            # Case A: Multipart form upload
            if "multipart/form-data" in content_type:
                boundary = ""
                for part in content_type.split(";"):
                    part = part.strip()
                    if part.startswith("boundary="):
                        boundary = part[9:].strip('"')
                        break
                if not boundary:
                    self.send_json(400, {"error": "Missing boundary in multipart form data"})
                    return True

                raw_data = self.rfile.read(content_len)
                boundary_bytes = boundary.encode("utf-8")

                parts = raw_data.split(b"--" + boundary_bytes)
                saved_files = []

                for part in parts:
                    if b"Content-Disposition" in part and b"filename=" in part:
                        header_part, file_data = part.split(b"\r\n\r\n", 1)
                        if file_data.endswith(b"\r\n"):
                            file_data = file_data[:-2]
                        elif file_data.endswith(b"\n"):
                            file_data = file_data[:-1]

                        match = re.search(rb'filename="?([^";\r\n]+)"?', header_part)
                        if match:
                            raw_filename = match.group(1).decode("utf-8", errors="ignore").strip()

                            # Check for relative_path in query or multipart filename
                            rel_candidate = query.get("relative_path", [""])[0] or query.get("filepath", [""])[0]
                            if not rel_candidate and ("/" in raw_filename or "\\" in raw_filename):
                                rel_candidate = raw_filename

                            if rel_candidate:
                                try:
                                    clean_rel = sanitize_relative_path(rel_candidate)
                                except ValueError as e:
                                    self.send_json(400, {"error": f"Invalid relative path: {e}"})
                                    return True
                                dest_path = (target_dir / clean_rel).resolve()
                            else:
                                safe_name = os.path.basename(raw_filename)
                                safe_name = re.sub(r'[\\/:\*\?"<>\|\x00-\x1f]', '_', safe_name).strip()
                                if not safe_name or safe_name in (".", ".."):
                                    safe_name = "uploaded_file"
                                dest_path = (target_dir / safe_name).resolve()

                            # Security: Strict containment check
                            try:
                                dest_path.relative_to(STORAGE_ROOT)
                                dest_path.relative_to(target_dir)
                            except Exception:
                                self.send_json(403, {"error": "Access Denied: Path escapes upload root"})
                                return True

                            raw_upload_id = query.get("upload_id", [""])[0]
                            safe_upload_id = re.sub(r'[^a-zA-Z0-9_-]', '', raw_upload_id)
                            try:
                                chunk_index = int(query.get("chunk_index", ["0"])[0])
                                total_chunks = int(query.get("total_chunks", ["1"])[0])
                            except ValueError:
                                self.send_json(400, {"error": "Invalid chunk_index or total_chunks"})
                                return True
                            is_chunked = bool(safe_upload_id and total_chunks > 1)
                            if is_chunked and (chunk_index < 0 or chunk_index >= total_chunks):
                                self.send_json(400, {"error": "chunk_index out of range"})
                                return True

                            # Conflict resolution (check before writing, or on chunk 0 for chunked uploads)
                            if dest_path.exists() and (not is_chunked or chunk_index == 0):
                                rel_display = str(dest_path.relative_to(target_dir)).replace("\\", "/")
                                if conflict == "fail":
                                    self.send_json(409, {
                                        "error": f"File already exists: {rel_display}",
                                        "code": "CONFLICT",
                                        "file": rel_display
                                    })
                                    return True
                                elif conflict == "skip":
                                    saved_files.append({
                                        "name": dest_path.name,
                                        "file": rel_display,
                                        "status": "skipped",
                                        "reason": "already_exists"
                                    })
                                    continue
                                elif conflict == "rename":
                                    dest_path = get_unique_conflict_path(dest_path)

                            dest_parent = dest_path.parent
                            dest_parent.mkdir(parents=True, exist_ok=True)

                            if is_chunked:
                                part_path = dest_parent / f".part_{dest_path.name}_{safe_upload_id}"
                                if chunk_index == 0:
                                    with open(part_path, "wb") as f:
                                        f.write(file_data)
                                else:
                                    if not part_path.exists():
                                        self.send_json(400, {"error": "Missing initial upload chunk for upload_id"})
                                        return True
                                    with open(part_path, "ab") as f:
                                        f.write(file_data)

                                if chunk_index < total_chunks - 1:
                                    self.send_json(200, {
                                        "status": "chunk_uploaded",
                                        "upload_id": safe_upload_id,
                                        "chunk_index": chunk_index,
                                        "total_chunks": total_chunks,
                                        "size_bytes": len(file_data)
                                    })
                                    return True

                                os.replace(part_path, dest_path)
                                final_size = dest_path.stat().st_size if dest_path.exists() else len(file_data)
                            else:
                                tmp_path = dest_parent / f".tmp_{dest_path.name}_{secrets.token_hex(4)}"

                                try:
                                    with open(tmp_path, "wb") as f:
                                        f.write(file_data)
                                    os.replace(tmp_path, dest_path)
                                except Exception:
                                    if tmp_path.exists():
                                        try:
                                            tmp_path.unlink()
                                        except Exception:
                                            pass
                                    raise
                                final_size = len(file_data)

                            rel_display = str(dest_path.relative_to(target_dir)).replace("\\", "/")
                            saved_files.append({
                                "name": dest_path.name,
                                "file": rel_display,
                                "path": str(dest_path.relative_to(STORAGE_ROOT)).replace("\\", "/"),
                                "status": "uploaded",
                                "size_bytes": final_size
                            })

                if not saved_files:
                    self.send_json(400, {"error": "No valid file data found in upload request"})
                    return True

                self.send_json(200, {
                    "status": "uploaded",
                    "files": [f["name"] for f in saved_files],
                    "items": saved_files,
                    "target_dir": str(target_dir.relative_to(STORAGE_ROOT)).replace("\\", "/")
                })
                return True

            # Case B: Raw body upload
            else:
                rel_candidate = query.get("relative_path", [""])[0] or query.get("filepath", [""])[0]
                if rel_candidate:
                    try:
                        clean_rel = sanitize_relative_path(rel_candidate)
                    except ValueError as e:
                        self.send_json(400, {"error": f"Invalid relative path: {e}"})
                        return True
                    dest_path = (target_dir / clean_rel).resolve()
                else:
                    filename = query.get("filename", ["upload.dat"])[0]
                    safe_name = os.path.basename(filename)
                    safe_name = re.sub(r'[^a-zA-Z0-9._-]', '_', safe_name)
                    dest_path = (target_dir / safe_name).resolve()

                # Security: Strict containment check
                try:
                    dest_path.relative_to(STORAGE_ROOT)
                    dest_path.relative_to(target_dir)
                except Exception:
                    self.send_json(403, {"error": "Access Denied: Path escapes upload root"})
                    return True

                # Conflict resolution
                if dest_path.exists():
                    rel_display = str(dest_path.relative_to(target_dir)).replace("\\", "/")
                    if conflict == "fail":
                        self.send_json(409, {
                            "error": f"File already exists: {rel_display}",
                            "code": "CONFLICT",
                            "file": rel_display
                        })
                        return True
                    elif conflict == "skip":
                        self.send_json(200, {
                            "status": "skipped",
                            "file": rel_display,
                            "reason": "already_exists"
                        })
                        return True
                    elif conflict == "rename":
                        dest_path = get_unique_conflict_path(dest_path)

                dest_parent = dest_path.parent
                dest_parent.mkdir(parents=True, exist_ok=True)
                tmp_path = dest_parent / f".tmp_{dest_path.name}_{secrets.token_hex(4)}"

                try:
                    with open(tmp_path, "wb") as f:
                        remaining = content_len
                        while remaining > 0:
                            chunk_size = min(remaining, 65536)
                            chunk = self.rfile.read(chunk_size)
                            if not chunk:
                                break
                            f.write(chunk)
                            remaining -= len(chunk)
                    if remaining == 0:
                        os.replace(tmp_path, dest_path)
                    else:
                        if tmp_path.exists():
                            try:
                                tmp_path.unlink()
                            except Exception:
                                pass
                        self.send_json(400, {"error": "Upload incomplete, connection ended early"})
                        return True
                except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, TimeoutError, socket.timeout):
                    if tmp_path.exists():
                        try:
                            tmp_path.unlink()
                        except Exception:
                            pass
                    self.close_connection = True
                    return True
                except Exception:
                    if tmp_path.exists():
                        try:
                            tmp_path.unlink()
                        except Exception:
                            pass
                    raise

                rel_display = str(dest_path.relative_to(target_dir)).replace("\\", "/")
                self.send_json(200, {
                    "status": "uploaded",
                    "file": rel_display,
                    "name": dest_path.name,
                    "path": str(dest_path.relative_to(STORAGE_ROOT)).replace("\\", "/"),
                    "bytes": content_len
                })
                return True

        # 3. Storage Subsystem: POST /storage/rename
        if path == "/storage/rename":
            if not self.check_auth():
                self.send_json(401, {"error": "Unauthorized"})
                return True

            body = self.read_json_body()
            if not body or not body.get("path") or not body.get("new_name"):
                self.send_json(400, {"error": "Missing 'path' or 'new_name' field"})
                return True

            item_path = body.get("path", "")
            try:
                sanitize_relative_path(item_path)
            except ValueError as e:
                self.send_json(403, {"error": str(e)})
                return True

            new_name = body.get("new_name", "").strip()
            if re.search(r'[\\/:\*\?"<>\|\x00]', new_name) or ".." in new_name:
                self.send_json(400, {"error": "Invalid new name"})
                return True

            target_node = query.get("node", [""])[0] or body.get("node", "")
            is_local, remote_endpoint = self._app().resolve_target_node_endpoint(target_node)
            if self.handle_remote_node_status(remote_endpoint, target_node):
                return True
            if not is_local and remote_endpoint:
                body_bytes = json.dumps(body).encode("utf-8")
                self.proxy_to_remote_storage(remote_endpoint, "POST", "/storage/rename", query, body_bytes)
                return True

            try:
                src_item = resolve_safe_storage_path(item_path)
            except ValueError as e:
                self.send_json(403, {"error": str(e)})
                return True

            if not src_item.exists():
                self.send_json(404, {"error": "Source file or directory does not exist"})
                return True

            if src_item == STORAGE_ROOT:
                self.send_json(403, {"error": "Cannot rename storage root"})
                return True

            if src_item.parent.resolve() == STORAGE_ROOT and src_item.name.lower() in {"system", "applications", "artifacts", "images", ".system"}:
                self.send_json(403, {"error": "Cannot rename reserved system directory"})
                return True

            dest_item = src_item.parent / new_name
            try:
                resolve_safe_storage_path(str(dest_item.relative_to(STORAGE_ROOT)))
            except ValueError as e:
                self.send_json(403, {"error": str(e)})
                return True

            if dest_item.exists():
                self.send_json(409, {"error": "Destination already exists"})
                return True

            try:
                os.rename(src_item, dest_item)
                self.send_json(200, {
                    "status": "renamed",
                    "from": str(src_item.relative_to(STORAGE_ROOT)).replace("\\", "/"),
                    "to": str(dest_item.relative_to(STORAGE_ROOT)).replace("\\", "/")
                })
            except Exception as e:
                self.send_json(500, {"error": f"Rename failed: {e}"})
            return True

        # 3b. Storage Subsystem: POST /storage/copy and POST /storage/move
        if path in ("/storage/copy", "/storage/move"):
            is_move = (path == "/storage/move")
            if not self.check_auth():
                self.send_json(401, {"error": "Unauthorized"})
                return True

            body = self.read_json_body()
            if not body or not body.get("path"):
                self.send_json(400, {"error": "Missing 'path' field"})
                return True

            item_path = str(body.get("path", "")).strip()
            raw_dest = str(body.get("dest", body.get("dest_dir", ""))).strip()
            try:
                clean_src = sanitize_relative_path(item_path)
                if raw_dest.strip("/"):
                    clean_dest = sanitize_relative_path(raw_dest)
                else:
                    clean_dest = ""
            except ValueError as e:
                self.send_json(403, {"error": str(e)})
                return True

            target_node = query.get("node", [""])[0] or body.get("node", "")
            if target_node in EXCLUDED_STORAGE_NODES:
                self.send_json(400, {"error": "Personal phone is excluded from cluster storage."})
                return True
            is_local, remote_endpoint = self._app().resolve_target_node_endpoint(target_node)
            if self.handle_remote_node_status(remote_endpoint, target_node):
                return True
            if not is_local and remote_endpoint:
                body_bytes = json.dumps(body).encode("utf-8")
                self.proxy_to_remote_storage(remote_endpoint, "POST", path, query, body_bytes)
                return True

            try:
                src_item = resolve_safe_storage_path(clean_src)
            except ValueError as e:
                self.send_json(403, {"error": str(e)})
                return True

            if not src_item.exists():
                self.send_json(404, {"error": "Source file or directory does not exist"})
                return True
            if src_item == STORAGE_ROOT:
                self.send_json(403, {"error": "Cannot move or copy storage root"})
                return True
            reserved_names = {"system", "applications", "artifacts", "images", ".system", ".ps_trash"}
            if src_item.parent.resolve() == STORAGE_ROOT and src_item.name.lower() in reserved_names:
                self.send_json(403, {"error": "Cannot move or copy reserved system directory"})
                return True

            dest_as_folder = (raw_dest == "" or raw_dest.endswith("/") or raw_dest.endswith("\\"))
            if not clean_dest:
                dest_item = STORAGE_ROOT / src_item.name
            else:
                try:
                    candidate = resolve_safe_storage_path(clean_dest)
                except ValueError as e:
                    self.send_json(403, {"error": str(e)})
                    return True
                if dest_as_folder or (candidate.exists() and candidate.is_dir()):
                    dest_item = candidate / src_item.name
                else:
                    dest_item = candidate

            try:
                dest_rel = str(dest_item.relative_to(STORAGE_ROOT)).replace("\\", "/")
                resolve_safe_storage_path(dest_rel)
            except ValueError as e:
                self.send_json(403, {"error": str(e)})
                return True

            if dest_item.resolve() == src_item.resolve():
                self.send_json(409, {"error": "Destination already exists (same as source)"})
                return True
            if src_item.is_dir() and src_item.resolve() in dest_item.resolve().parents:
                self.send_json(400, {"error": "Cannot copy or move a folder into itself"})
                return True
            # Never overwrite on a name clash
            if dest_item.exists():
                self.send_json(409, {"error": f"Destination already exists: {dest_rel}"})
                return True

            try:
                dest_item.parent.mkdir(parents=True, exist_ok=True)
                if src_item.is_dir():
                    shutil.copytree(src_item, dest_item)
                    # Verify every file copied with matching size before removing source
                    for root, _dirs, files in os.walk(src_item):
                        rel_root = Path(root).relative_to(src_item)
                        for fn in files:
                            sf = Path(root) / fn
                            df = dest_item / rel_root / fn
                            if not df.exists() or df.stat().st_size != sf.stat().st_size:
                                raise RuntimeError(f"Destination verification failed for {rel_root / fn}")
                    if is_move:
                        shutil.rmtree(src_item)
                else:
                    shutil.copy2(src_item, dest_item)
                    if not dest_item.exists() or dest_item.stat().st_size != src_item.stat().st_size:
                        raise RuntimeError("Destination verification failed (size mismatch)")
                    if is_move:
                        src_item.unlink()

                self.send_json(200, {
                    "status": "moved" if is_move else "copied",
                    "from": str(src_item.relative_to(STORAGE_ROOT)).replace("\\", "/"),
                    "to": dest_rel,
                })
            except Exception as e:
                # If verification failed, clean up partial destination only; never touch source.
                try:
                    if dest_item.exists() and not src_item.resolve() == dest_item.resolve():
                        if dest_item.is_dir():
                            shutil.rmtree(dest_item, ignore_errors=True)
                        else:
                            dest_item.unlink(missing_ok=True)
                except Exception:
                    pass
                self.send_json(500, {"error": f"{'Move' if is_move else 'Copy'} failed: {e}"})
            return True

        # 3c. Storage Subsystem: POST /storage/relocate (verified cross-node move)
        if path == "/storage/relocate":
            if not self.check_auth():
                self.send_json(401, {"error": "Unauthorized"})
                return True

            body = self.read_json_body() or {}
            raw_path = str(body.get("path") or "").strip()
            src_node = str(body.get("source_node") or body.get("from_node") or "").strip()
            dst_node = str(body.get("target_node") or body.get("to_node") or "").strip()
            if not raw_path or not src_node or not dst_node:
                self.send_json(400, {"error": "Missing 'path', 'source_node', or 'target_node'"})
                return True
            try:
                rel_path = sanitize_relative_path(raw_path)
            except ValueError as e:
                self.send_json(403, {"error": str(e)})
                return True
            reserved_names = {"system", "applications", "artifacts", "images", ".system", ".ps_trash"}
            if rel_path.split("/", 1)[0].lower() in reserved_names:
                self.send_json(403, {"error": "Cannot relocate reserved system directory"})
                return True
            if src_node == dst_node:
                self.send_json(400, {"error": "Source and destination node are the same"})
                return True
            if dst_node in EXCLUDED_STORAGE_NODES:
                self.send_json(400, {"error": "Personal phone is excluded from cluster storage."})
                return True

            eligible = self._get_eligible_storage_candidates()
            dst_cand = next((c for c in eligible if c["node_id"] == dst_node or c["name"] == dst_node), None)
            if not dst_cand:
                self.send_json(400, {"error": f"Destination node '{dst_node}' is offline or does not support storage."})
                return True
            if dst_cand["used_pct"] >= 90.0:
                self.send_json(507, {"error": f"Destination node '{dst_cand['name']}' is >= 90% full."})
                return True
            dst_node = dst_cand["node_id"]

            src_is_local, src_ep = self._app().resolve_target_node_endpoint(src_node)
            if not src_is_local and src_ep in ("INVALID", "OFFLINE", "UNSUPPORTED"):
                self.send_json(502, {"error": f"Source node '{src_node}' is unreachable."})
                return True
            dst_is_local, dst_ep = self._app().resolve_target_node_endpoint(dst_node)
            if not dst_is_local and dst_ep in ("INVALID", "OFFLINE", "UNSUPPORTED"):
                self.send_json(502, {"error": f"Destination node '{dst_node}' is unreachable."})
                return True

            enrollment_token = ""
            ef = self._app().SECRETS_DIR / "enrollment.token"
            if ef.exists():
                try:
                    enrollment_token = ef.read_text(encoding="utf-8").strip()
                except Exception:
                    pass
            peer_hdrs = {"User-Agent": "PersonalServer-Relocate/1.0"}
            if enrollment_token:
                peer_hdrs["Authorization"] = f"Bearer {enrollment_token}"

            # Check destination name clash (never overwrite)
            dst_exists = False
            if dst_is_local:
                try:
                    dst_exists = resolve_safe_storage_path(rel_path).exists()
                except Exception:
                    pass
            else:
                parent_rel = rel_path.rsplit("/", 1)[0] if "/" in rel_path else ""
                item_base = rel_path.rsplit("/", 1)[-1]
                try:
                    list_url = f"{dst_ep.rstrip('/')}/storage/list?path={urllib.parse.quote(parent_rel)}"
                    with urllib.request.urlopen(urllib.request.Request(list_url, headers=peer_hdrs), timeout=8) as resp:
                        if resp.status == 200:
                            ldata = json.loads(resp.read().decode("utf-8"))
                            dst_exists = any(it.get("name") == item_base for it in (ldata.get("items") or []))
                except urllib.error.HTTPError as he:
                    if he.code != 404:
                        self.send_json(502, {"error": f"Failed checking destination node: HTTP {he.code}"})
                        return True
            if dst_exists:
                self.send_json(409, {"error": f"'{rel_path}' already exists on destination node '{dst_cand['name']}'."})
                return True

            def _list_remote_recursive(base_ep: str, root_rel: str):
                files_out = []
                stack = [root_rel]
                while stack:
                    cur = stack.pop()
                    url = f"{base_ep.rstrip('/')}/storage/list?path={urllib.parse.quote(cur)}"
                    with urllib.request.urlopen(urllib.request.Request(url, headers=peer_hdrs), timeout=10) as resp:
                        data = json.loads(resp.read().decode("utf-8"))
                        for it in (data.get("items") or []):
                            name = it.get("name", "")
                            if not name:
                                continue
                            child = f"{cur}/{name}".strip("/")
                            if it.get("is_dir"):
                                stack.append(child)
                            else:
                                files_out.append((child, int(it.get("size_bytes") or 0)))
                return files_out

            # Collect files to transfer from source
            is_dir = False
            files_to_move = []
            try:
                if src_is_local:
                    sp = resolve_safe_storage_path(rel_path)
                    if not sp.exists():
                        self.send_json(404, {"error": "Source item not found"})
                        return True
                    is_dir = sp.is_dir()
                    if is_dir:
                        for root, _dirs, fns in os.walk(sp):
                            for fn in fns:
                                fp = Path(root) / fn
                                rp = str(fp.relative_to(STORAGE_ROOT)).replace("\\", "/")
                                files_to_move.append((rp, int(fp.stat().st_size)))
                    else:
                        files_to_move.append((rel_path, int(sp.stat().st_size)))
                else:
                    parent_rel = rel_path.rsplit("/", 1)[0] if "/" in rel_path else ""
                    item_base = rel_path.rsplit("/", 1)[-1]
                    lurl = f"{src_ep.rstrip('/')}/storage/list?path={urllib.parse.quote(parent_rel)}"
                    with urllib.request.urlopen(urllib.request.Request(lurl, headers=peer_hdrs), timeout=10) as resp:
                        pdata = json.loads(resp.read().decode("utf-8"))
                    match = next((it for it in (pdata.get("items") or []) if it.get("name") == item_base), None)
                    if not match:
                        self.send_json(404, {"error": "Source item not found on source node"})
                        return True
                    is_dir = bool(match.get("is_dir"))
                    if is_dir:
                        files_to_move = _list_remote_recursive(src_ep, rel_path)
                    else:
                        files_to_move = [(rel_path, int(match.get("size_bytes") or 0))]
            except Exception as e:
                self.send_json(502, {"error": f"Failed reading source node: {e}"})
                return True

            total_bytes = sum(sz for _p, sz in files_to_move)
            if dst_cand["free_bytes"] < total_bytes:
                self.send_json(507, {
                    "error": f"Destination node '{dst_cand['name']}' lacks free space "
                             f"(need {_format_storage_bytes_human(total_bytes)}, "
                             f"available {_format_storage_bytes_human(dst_cand['free_bytes'])})."
                })
                return True

            # Transfer and verify every file (empty dir also handled)
            try:
                if is_dir and not files_to_move:
                    if dst_is_local:
                        resolve_safe_storage_path(rel_path).mkdir(parents=True, exist_ok=True)
                    else:
                        parent_rel = rel_path.rsplit("/", 1)[0] if "/" in rel_path else ""
                        folder_name = rel_path.rsplit("/", 1)[-1]
                        murl = f"{dst_ep.rstrip('/')}/storage/mkdir?path={urllib.parse.quote(parent_rel)}"
                        mreq = urllib.request.Request(
                            murl,
                            data=json.dumps({"name": folder_name, "parents": True}).encode("utf-8"),
                            headers={**peer_hdrs, "Content-Type": "application/json"},
                            method="POST",
                        )
                        with urllib.request.urlopen(mreq, timeout=15) as mresp:
                            if mresp.status not in (200, 201):
                                raise RuntimeError(f"Failed creating folder on destination: HTTP {mresp.status}")

                for fp_rel, expected_size in files_to_move:
                    # 1. Read bytes from source
                    if src_is_local:
                        content = resolve_safe_storage_path(fp_rel).read_bytes()
                    else:
                        durl = f"{src_ep.rstrip('/')}/storage/download?path={urllib.parse.quote(fp_rel)}"
                        with urllib.request.urlopen(urllib.request.Request(durl, headers=peer_hdrs), timeout=120) as dresp:
                            content = dresp.read()
                    if len(content) != expected_size and expected_size > 0:
                        raise RuntimeError(f"Read size mismatch for {fp_rel}")

                    # 2. Write bytes to destination
                    if dst_is_local:
                        dest_fp = resolve_safe_storage_path(fp_rel)
                        dest_fp.parent.mkdir(parents=True, exist_ok=True)
                        dest_fp.write_bytes(content)
                        if not dest_fp.exists() or dest_fp.stat().st_size != len(content):
                            raise RuntimeError(f"Verify failed on destination for {fp_rel}")
                    else:
                        parent_rel = fp_rel.rsplit("/", 1)[0] if "/" in fp_rel else ""
                        fname = fp_rel.rsplit("/", 1)[-1]
                        boundary = "----PSRelocateBoundary"
                        mp = (
                            f"--{boundary}\r\n"
                            f'Content-Disposition: form-data; name="file"; filename="{fname}"\r\n'
                            f"Content-Type: application/octet-stream\r\n\r\n"
                        ).encode("utf-8") + content + f"\r\n--{boundary}--\r\n".encode("utf-8")
                        q = urllib.parse.urlencode({"path": parent_rel, "relative_path": fname, "conflict": "fail"})
                        uurl = f"{dst_ep.rstrip('/')}/storage/upload?{q}"
                        ureq = urllib.request.Request(
                            uurl,
                            data=mp,
                            headers={**peer_hdrs, "Content-Type": f"multipart/form-data; boundary={boundary}"},
                            method="POST",
                        )
                        with urllib.request.urlopen(ureq, timeout=120) as uresp:
                            if uresp.status != 200:
                                raise RuntimeError(f"Upload failed on destination for {fp_rel}: HTTP {uresp.status}")
                        # Verify on remote destination
                        lurl = f"{dst_ep.rstrip('/')}/storage/list?path={urllib.parse.quote(parent_rel)}"
                        with urllib.request.urlopen(urllib.request.Request(lurl, headers=peer_hdrs), timeout=10) as lresp:
                            ldata = json.loads(lresp.read().decode("utf-8"))
                        hit = next((it for it in (ldata.get("items") or []) if it.get("name") == fname), None)
                        if not hit or int(hit.get("size_bytes") or 0) != len(content):
                            raise RuntimeError(f"Remote size verification failed for {fp_rel}")

                # 3. Only after ALL files verified on destination, remove source permanently
                if src_is_local:
                    sp = resolve_safe_storage_path(rel_path)
                    if sp.is_dir():
                        shutil.rmtree(sp)
                    else:
                        sp.unlink()
                else:
                    del_url = f"{src_ep.rstrip('/')}/storage?path={urllib.parse.quote(rel_path)}&permanent=true"
                    del_req = urllib.request.Request(del_url, headers=peer_hdrs, method="DELETE")
                    with urllib.request.urlopen(del_req, timeout=30) as del_resp:
                        if del_resp.status != 200:
                            raise RuntimeError(f"Source cleanup returned HTTP {del_resp.status}")

                self.send_json(200, {
                    "status": "relocated",
                    "path": rel_path,
                    "from_node": src_node,
                    "to_node": dst_node,
                    "to_node_name": dst_cand["name"],
                    "files_moved": len(files_to_move),
                    "bytes_moved": total_bytes,
                })
            except Exception as e:
                self.send_json(500, {"error": f"Relocation aborted (source preserved): {e}"})
            return True

        # 4. Proxy Job Submission and Node Lifecycle to Controller: POST /api/* or POST /nodes/*
        return False

    def handle_storage_delete(self, path: str, query: dict) -> bool:
        """Handles DELETE /storage and /storage/share routes."""
        app_mod = self._app()
        STORAGE_ROOT = app_mod.STORAGE_ROOT
        resolve_target_node_endpoint = app_mod.resolve_target_node_endpoint
        resolve_safe_storage_path = app_mod.resolve_safe_storage_path
        ensure_storage_root = app_mod.ensure_storage_root
        if path == "/storage/share":
            if not self.check_auth():
                self.send_json(401, {"error": "Unauthorized"})
                return True

            share_id = query.get("share_id", [""])[0]
            req_path = query.get("path", [""])[0]
            target_node = query.get("node", [""])[0]

            if not share_id and not req_path:
                body = self.read_json_body()
                if body:
                    share_id = body.get("share_id", "")
                    req_path = body.get("path", "")
                    target_node = body.get("node", target_node)

            identifier = share_id or req_path
            if not identifier:
                self.send_json(400, {"error": "Missing 'share_id' or 'path' parameter"})
                return True

            revoke_share(identifier, target_node)
            self.send_json(200, {
                "status": "revoked",
                "shared": False
            })
            return True

        # Storage Subsystem: DELETE /storage/pins
        if path == "/storage/pins":
            if not self.check_auth():
                self.send_json(401, {"error": "Unauthorized"})
                return True
            rel_path = query.get("path", [""])[0].replace("\\", "/").strip("/")
            ensure_storage_root()
            meta = load_storage_meta(STORAGE_ROOT)
            meta["pins"] = [p for p in meta.get("pins", []) if p.get("path") != rel_path]
            save_storage_meta(STORAGE_ROOT, meta)
            self.send_json(200, {"status": "unpinned", "pins": meta["pins"]})
            return True

        # Storage Subsystem: DELETE /storage/shortcuts
        if path == "/storage/shortcuts":
            if not self.check_auth():
                self.send_json(401, {"error": "Unauthorized"})
                return True
            sc_id = query.get("id", [""])[0].strip()
            ensure_storage_root()
            meta = load_storage_meta(STORAGE_ROOT)
            meta["shortcuts"] = [s for s in meta.get("shortcuts", []) if s.get("id") != sc_id]
            save_storage_meta(STORAGE_ROOT, meta)
            self.send_json(200, {"status": "deleted", "shortcuts": meta["shortcuts"]})
            return True

        # Storage Subsystem: DELETE /storage/trash
        if path == "/storage/trash":
            if not self.check_auth():
                self.send_json(401, {"error": "Unauthorized"})
                return True
            target_node = query.get("node", [""])[0]
            is_local, remote_endpoint = self._app().resolve_target_node_endpoint(target_node)
            if self.handle_remote_node_status(remote_endpoint, target_node):
                return True
            if not is_local and remote_endpoint:
                self.proxy_to_remote_storage(remote_endpoint, "DELETE", "/storage/trash", query)
                return True
            ensure_storage_root()
            trash_id = query.get("trash_id", [""])[0].strip() or None
            removed = purge_from_trash(STORAGE_ROOT, trash_id=trash_id)
            self.send_json(200, {"status": "purged", "removed": removed})
            return True

        # Storage Subsystem: DELETE /storage (moves to Trash unless ?permanent=1)
        if path == "/storage":
            if not self.check_auth():
                self.send_json(401, {"error": "Unauthorized"})
                return True

            target_node = query.get("node", [""])[0]
            req_path = query.get("path", [""])[0]
            if not req_path:
                self.send_json(400, {"error": "Missing 'path' parameter"})
                return True

            try:
                sanitize_relative_path(req_path)
            except ValueError as e:
                self.send_json(403, {"error": str(e)})
                return True

            is_local, remote_endpoint = self._app().resolve_target_node_endpoint(target_node)
            if self.handle_remote_node_status(remote_endpoint, target_node):
                return True
            if not is_local and remote_endpoint:
                self.proxy_to_remote_storage(remote_endpoint, "DELETE", "/storage", query)
                return True

            try:
                target_item = resolve_safe_storage_path(req_path)
            except ValueError as e:
                self.send_json(403, {"error": str(e)})
                return True

            if target_item == STORAGE_ROOT:
                self.send_json(403, {"error": "Cannot delete storage root"})
                return True

            if target_item.parent.resolve() == STORAGE_ROOT and target_item.name.lower() in {"system", "applications", "artifacts", "images", ".system"}:
                self.send_json(403, {"error": "Cannot delete reserved system directory"})
                return True

            if not target_item.exists():
                self.send_json(404, {"error": "Item not found"})
                return True

            try:
                permanent = query.get("permanent", ["0"])[0] in ("1", "true")
                if permanent:
                    if target_item.is_dir():
                        shutil.rmtree(target_item)
                    else:
                        target_item.unlink()
                    self.send_json(200, {
                        "status": "deleted",
                        "permanent": True,
                        "path": req_path
                    })
                else:
                    trash_entry = move_to_trash(STORAGE_ROOT, target_item, req_path)
                    self.send_json(200, {
                        "status": "trashed",
                        "trash_id": trash_entry.get("trash_id"),
                        "path": req_path
                    })
            except Exception as e:
                self.send_json(500, {"error": f"Failed to delete item: {e}"})
            return True

        # Proxy /api/ DELETE requests (e.g. DELETE /api/apps/<app_id>) and /nodes/ to controller
        if path.startswith("/api/") or path.startswith("/nodes/"):
            if not self.check_auth():
                self.send_json(401, {"error": "Unauthorized: Owner authentication required"})
                return True
            subpath = path[4:] if path.startswith("/api/") else path
            self.proxy_to_controller("DELETE", subpath, urllib.parse.urlparse(self.path).query)
            return True

        # Fall through to PersonalServer Application Router
        content_len = int(self.headers.get("Content-Length", 0))
        body_bytes = self.rfile.read(content_len) if content_len > 0 else None
        self.proxy_to_router("DELETE", self.path, body_bytes=body_bytes)

        return False
