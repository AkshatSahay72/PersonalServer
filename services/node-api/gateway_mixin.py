"""
PersonalServer Node API — Controller & App-Router Gateway Mixin
===============================================================
Provides dynamic leader discovery, HTTP reverse-proxying to the active
Cluster Controller (:8000) and App Router (:8088), and read-model fallback.
"""

import json
import os
import socket
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

from config.platform_config import get_platform_config
from config.structured_logger import generate_correlation_id


class GatewayMixin:
    """OOP mixin for controller & app-router reverse proxying."""

    def proxy_live_call_ws(self, node_id: str, query: dict) -> bool:
        """Handles GET /api/nodes/<node_id>/live-call/ws (local or relayed over Tailscale)."""
        app_mod = self._app()
        config = app_mod.load_config()
        local_id = config.get("NODE_ID", config.get("node_id", ""))
        local_name = config.get("NODE_NAME", config.get("name", ""))
        if node_id in ("local", "self", local_id, local_name):
            return self._serve_live_call_ws(query)

        is_local, remote_endpoint = app_mod.resolve_target_node_endpoint(node_id)
        if is_local:
            return self._serve_live_call_ws(query)
        if not remote_endpoint or remote_endpoint == "INVALID":
            self.send_json(404, {"error": f"Node '{node_id}' not found or unreachable"})
            return True

        from common.ws_protocol import connect_ws_client, is_websocket_upgrade, perform_server_handshake
        if not is_websocket_upgrade(self.headers):
            self.send_json(426, {"error": "Upgrade Required: Expected WebSocket upgrade"})
            return True

        parsed_ep = urllib.parse.urlparse(remote_endpoint)
        host = parsed_ep.hostname
        port = parsed_ep.port or 8080
        qs = urllib.parse.urlencode(query, doseq=True)
        remote_path = f"/hardware/live-call/ws?{qs}" if qs else "/hardware/live-call/ws"

        node_token = ""
        enrollment_file = app_mod.SECRETS_DIR / "enrollment.token"
        if enrollment_file.exists():
            try:
                node_token = enrollment_file.read_text(encoding="utf-8").strip()
            except Exception:
                pass
        if not node_token:
            node_token = app_mod.get_controller_auth_token()

        try:
            remote_sock = connect_ws_client(
                host,
                port,
                remote_path,
                headers={"Authorization": f"Bearer {node_token}"} if node_token else None,
                timeout=6.0,
            )
        except Exception as e:
            self.send_json(502, {"error": f"Failed to open WebSocket to node '{node_id}': {e}"})
            return True

        if not perform_server_handshake(self.headers, self.wfile):
            remote_sock.close()
            self.send_json(400, {"error": "Invalid WebSocket handshake"})
            return True

        self.close_connection = True
        self.connection.settimeout(None)
        remote_sock.settimeout(None)

        import threading
        stop_ev = threading.Event()

        def _pump(src, dst):
            try:
                while not stop_ev.is_set():
                    data = src.recv(65536)
                    if not data:
                        break
                    dst.sendall(data)
            except Exception:
                pass
            finally:
                stop_ev.set()
                try:
                    src.close()
                except Exception:
                    pass
                try:
                    dst.close()
                except Exception:
                    pass

        t1 = threading.Thread(target=_pump, args=(self.connection, remote_sock), daemon=True)
        t2 = threading.Thread(target=_pump, args=(remote_sock, self.connection), daemon=True)
        t1.start()
        t2.start()
        t1.join()
        t2.join()
        return True

    def _get_private_gateway_url(self):
        """Derives the private Tailscale/LAN gateway base URL dynamically from request/host state."""
        hdrs = self.headers or {}
        is_proxied_public = bool(hdrs.get("Cf-Ray") or hdrs.get("Cf-Connecting-Ip"))
        host_hdr = (hdrs.get("Host") or hdrs.get("host") or "").strip()
        if not is_proxied_public and host_hdr and "trycloudflare.com" not in host_hdr.lower():
            return f"http://{host_hdr}".rstrip("/")
        sys_info = self._app().get_system_info()
        ts_ip = (sys_info.get("network") or {}).get("tailscale_ip")
        if ts_ip:
            return f"http://{ts_ip}:{self._app().PORT}"
        lan_ip = (sys_info.get("network") or {}).get("ip")
        if lan_ip and lan_ip != "127.0.0.1":
            return f"http://{lan_ip}:{self._app().PORT}"
        return f"http://127.0.0.1:{self._app().PORT}"

    def _resolve_active_controller_base(self):
        """Finds the active leader controller URL without hardcoded addresses."""
        app_mod = self._app()
        configured_url = app_mod.get_configured_controller_url()
        with app_mod._CONTROLLER_URL_LOCK:
            cached_url = app_mod._CACHED_ACTIVE_CONTROLLER_URL
        primary = cached_url or configured_url

        candidates = []
        env_candidates = os.environ.get("PERSONALSERVER_CONTROLLER_URLS", "")
        for u in env_candidates.split(","):
            cu = u.strip().rstrip("/")
            if cu and cu not in candidates:
                candidates.append(cu)
        try:
            from config.ha_manager import DEFAULT_CLUSTER_VOTERS
            for vid, vdata in DEFAULT_CLUSTER_VOTERS.items():
                vurl = vdata.get("url", "").rstrip("/")
                if vurl and vurl not in candidates:
                    candidates.append(vurl)
        except Exception:
            pass
        for u in (primary, configured_url, app_mod.DEFAULT_CONTROLLER_URL):
            if u and u.rstrip("/") not in candidates:
                candidates.append(u.rstrip("/"))

        try:
            from config.ha_manager import find_active_leader
            active_url, _ = find_active_leader(candidates)
            if active_url:
                with app_mod._CONTROLLER_URL_LOCK:
                    app_mod._CACHED_ACTIVE_CONTROLLER_URL = active_url.rstrip("/")
                return app_mod._CACHED_ACTIVE_CONTROLLER_URL
        except Exception:
            pass
        return primary.rstrip("/")

    def proxy_to_controller(self, method, subpath, query_str="", body_bytes=None):
        app_mod = self._app()
        configured_url = app_mod.get_configured_controller_url()
        with app_mod._CONTROLLER_URL_LOCK:
            cached_url = app_mod._CACHED_ACTIVE_CONTROLLER_URL
        controller_url = cached_url or configured_url
        target_url = f"{controller_url}{subpath}"
        if query_str:
            target_url += f"?{query_str}"

        headers = {
            "User-Agent": "PersonalServer-WebGateway/1.0"
        }
        corr_id = getattr(self, "current_correlation_id", None) or extract_correlation_id(self.headers)
        headers["X-Correlation-ID"] = corr_id
        content_type = self.headers.get("Content-Type")
        if content_type:
            headers["Content-Type"] = content_type
        for gh_hdr in ("X-GitHub-Event", "X-GitHub-Delivery", "X-GitHub-Hook-ID", "X-Hub-Signature-256"):
            gh_val = self.headers.get(gh_hdr)
            if gh_val:
                headers[gh_hdr] = gh_val
        if body_bytes is not None:
            headers["Content-Length"] = str(len(body_bytes))

        # Server-side credential injection only (never exposes controller secret to browser)
        ctrl_token = self._app().get_controller_auth_token()
        if ctrl_token:
            headers["Authorization"] = f"Bearer {ctrl_token}"
        elif self.headers.get("Authorization") or self.headers.get("X-Auth-Token"):
            raw_hdr = self.headers.get("Authorization") or self.headers.get("X-Auth-Token")
            headers["Authorization"] = raw_hdr if raw_hdr.startswith("Bearer ") else f"Bearer {raw_hdr}"

        is_mjpeg_stream = any(tag in subpath for tag in ("/live-call/stream", "/camera/stream", "/cctv/stream"))
        timeout_sec = 60 if is_mjpeg_stream else (35 if ("/apps" in subpath or "/jobs" in subpath) else 10)
        req = urllib.request.Request(target_url, data=body_bytes, headers=headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=timeout_sec) as response:
                if is_mjpeg_stream:
                    self.send_response(response.status)
                    self.send_header("Content-Type", response.headers.get("Content-Type", "multipart/x-mixed-replace; boundary=frame"))
                    self.send_header("Cache-Control", "no-store, no-cache, must-revalidate, pre-check=0, post-check=0, max-age=0")
                    self.send_header("Pragma", "no-cache")
                    self.send_header("Connection", "close")
                    self.send_header("Access-Control-Allow-Origin", "*")
                    self.end_headers()
                    self.close_connection = True
                    try:
                        while True:
                            chunk = response.read(8192)
                            if not chunk:
                                break
                            self.wfile.write(chunk)
                            self.wfile.flush()
                    except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, TimeoutError, socket.timeout):
                        pass
                    return

                resp_data = response.read()
                self.send_response(response.status)
                self.send_header("Content-Type", response.headers.get("Content-Type", "application/json"))
                self.send_header("Content-Length", str(len(resp_data)))
                cd_hdr = response.headers.get("Content-Disposition")
                if cd_hdr:
                    self.send_header("Content-Disposition", cd_hdr)
                sha_hdr = response.headers.get("X-Artifact-Sha256")
                if sha_hdr:
                    self.send_header("X-Artifact-Sha256", sha_hdr)
                rec_sha_hdr = response.headers.get("X-Recording-Sha256")
                if rec_sha_hdr:
                    self.send_header("X-Recording-Sha256", rec_sha_hdr)
                cache_hdr = response.headers.get("Cache-Control")
                if cache_hdr:
                    self.send_header("Cache-Control", cache_hdr)
                self.send_header("Access-Control-Allow-Origin", "*")
                self.end_headers()
                try:
                    self.wfile.write(resp_data)
                except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, TimeoutError, socket.timeout):
                    self.close_connection = True
                return
        except urllib.error.HTTPError as e:
            err_body = e.read()
            # If controller rejected with 503 because it is in STANDBY mode, follow leader redirect
            if e.code == 503:
                try:
                    err_json = json.loads(err_body.decode("utf-8"))
                    new_leader_url = err_json.get("leader_url")
                    if new_leader_url and new_leader_url.rstrip("/") != controller_url:
                        with app_mod._CONTROLLER_URL_LOCK:
                            app_mod._CACHED_ACTIVE_CONTROLLER_URL = new_leader_url.rstrip("/")
                            active_target = app_mod._CACHED_ACTIVE_CONTROLLER_URL
                        retry_target = f"{active_target}{subpath}"
                        if query_str:
                            retry_target += f"?{query_str}"
                        retry_req = urllib.request.Request(retry_target, data=body_bytes, headers=headers, method=method)
                        with urllib.request.urlopen(retry_req, timeout=timeout_sec) as retry_resp:
                            retry_data = retry_resp.read()
                            self.send_response(retry_resp.status)
                            self.send_header("Content-Type", retry_resp.headers.get("Content-Type", "application/json"))
                            self.send_header("Content-Length", str(len(retry_data)))
                            self.send_header("Access-Control-Allow-Origin", "*")
                            self.end_headers()
                            try:
                                self.wfile.write(retry_data)
                            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, TimeoutError, socket.timeout):
                                self.close_connection = True
                            return
                except Exception:
                    pass

            self.send_response(e.code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(err_body)))
            self.send_header("Access-Control-Allow-Origin", "*")
            self.end_headers()
            try:
                self.wfile.write(err_body)
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, TimeoutError, socket.timeout):
                self.close_connection = True
            return
        except Exception as initial_err:
            # A slow/unreachable target device or slow controller mutation is NOT a cluster quorum failure.
            is_timeout = isinstance(initial_err, (TimeoutError, socket.timeout)) or "timed out" in str(initial_err).lower()
            if is_timeout and ("/live-call/" in subpath or "/hardware/" in subpath):
                self.send_json(504, {
                    "error": "Target node did not respond in time. Check that the Native Bridge service is running on that device.",
                    "status": "timeout",
                })
                return
            if is_timeout and ("/apps" in subpath or "/jobs" in subpath):
                self.send_json(504, {
                    "error": "Controller request timed out while processing this app operation. The leader is still active; please retry or check deployment logs.",
                    "status": "timeout",
                })
                return
            # Trigger HA master auto-discovery across candidate controller URLs
            try:
                from config.ha_manager import find_active_leader, DEFAULT_CLUSTER_VOTERS
                env_candidates = os.environ.get("PERSONALSERVER_CONTROLLER_URLS", "")
                candidates = [u.strip().rstrip("/") for u in env_candidates.split(",") if u.strip()]
                for v in DEFAULT_CLUSTER_VOTERS.values():
                    v_url = v.get("url", "").rstrip("/")
                    if v_url and v_url not in candidates:
                        candidates.append(v_url)
                if controller_url not in candidates:
                    candidates.append(controller_url)
                if configured_url not in candidates:
                    candidates.append(configured_url)
                if app_mod.DEFAULT_CONTROLLER_URL not in candidates:
                    candidates.append(app_mod.DEFAULT_CONTROLLER_URL)

                active_url, leader_info = find_active_leader(candidates, exclude_url=controller_url)
                if active_url:
                    with app_mod._CONTROLLER_URL_LOCK:
                        app_mod._CACHED_ACTIVE_CONTROLLER_URL = active_url
                        active_target = app_mod._CACHED_ACTIVE_CONTROLLER_URL
                    retry_target = f"{active_target}{subpath}"
                    if query_str:
                        retry_target += f"?{query_str}"
                    retry_req = urllib.request.Request(retry_target, data=body_bytes, headers=headers, method=method)
                    with urllib.request.urlopen(retry_req, timeout=timeout_sec) as response:
                        resp_data = response.read()
                        self.send_response(response.status)
                        self.send_header("Content-Type", response.headers.get("Content-Type", "application/json"))
                        self.send_header("Content-Length", str(len(resp_data)))
                        self.send_header("Access-Control-Allow-Origin", "*")
                        self.end_headers()
                        try:
                            self.wfile.write(resp_data)
                        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, TimeoutError, socket.timeout):
                            self.close_connection = True
                        return
            except Exception:
                pass
            if self._serve_read_model_fallback(method, subpath, query_str, initial_err):
                return
            self.send_json(502, {"error": f"Controller unavailable at {controller_url} (HA failover attempted): {initial_err}"})

    def _serve_read_model_fallback(self, method, subpath, query_str="", initial_err=None):
        """
        Serves local replicated data during HA failover or partition.
        GET requests return local state with X-PersonalServer-Read-Only: true.
        Mutating requests return HTTP 503 explaining failover/degraded state.
        """
        clean_subpath = subpath.split("?")[0].rstrip("/")
        if method == "GET":
            from config.platform_config import get_controller_paths
            paths = get_controller_paths()

            # /cluster/state, /api/cluster/state
            if clean_subpath in ("/cluster/state", "/api/cluster/state"):
                try:
                    raw_data = {}
                    if paths.nodes_file.exists():
                        with open(paths.nodes_file, "r", encoding="utf-8") as f:
                            raw_data = json.load(f)
                    from controller.node_manager import get_cluster_summary
                    summary = get_cluster_summary(raw_data)
                    from config.ha_manager import LeaderLease
                    lease = LeaderLease.load_from_file(paths.data_dir / "ha_lease.json")
                    lease_valid = lease.is_valid()
                    nodes_list = []
                    for n in summary.get("nodes", []):
                        nid = n.get("node_id")
                        nodes_list.append({
                            "node_id": nid,
                            "name": n.get("name") or nid,
                            "address": n.get("ip") or "",
                            "role": n.get("role", "compute"),
                            "status": n.get("status", "UNKNOWN"),
                            "is_leader": bool(lease_valid and nid == lease.leader_id),
                            "leader_eligible": n.get("leader_eligible", True),
                            "merit_score": 0.0,
                            "ineligibility_reason": None if n.get("status") == "ONLINE" else "Node is offline",
                            "last_heartbeat": n.get("last_heartbeat") or ""
                        })
                    state_dict = {
                        "cluster_id": raw_data.get("cluster_name", "PersonalServer"),
                        "state_version": getattr(lease, "state_version", 1),
                        "snapshot_timestamp": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                        "leader": {
                            "node_id": lease.leader_id if lease_valid else None,
                            "name": getattr(lease, "leader_name", None) or (lease.leader_id if lease_valid else "Electing..."),
                            "term": lease.term,
                            "address": getattr(lease, "leader_url", None) or "",
                            "is_local": False,
                            "lease_expires_at": lease.expires_at,
                            "lease_valid": lease_valid,
                            "election_mode": "auto"
                        },
                        "quorum": {
                            "voters": [],
                            "healthy_voters": 0,
                            "minimum_required": 2,
                            "quorum_achieved": False
                        },
                        "cluster": {
                            "total_nodes": summary.get("cluster", {}).get("total_nodes", len(nodes_list)),
                            "online_nodes": summary.get("cluster", {}).get("online", 0),
                            "active_cores": 0,
                            "memory_total_mb": 0.0,
                            "memory_used_mb": 0.0
                        },
                        "nodes": nodes_list,
                        "controller": {
                            "local_node_id": "gateway",
                            "local_role": "degraded_read_model",
                            "local_term": lease.term,
                            "lease_valid": lease_valid
                        }
                    }
                    resp_bytes = json.dumps(state_dict).encode("utf-8")
                    self.send_response(200)
                    self.send_header("Content-Type", "application/json")
                    self.send_header("Content-Length", str(len(resp_bytes)))
                    self.send_header("X-PersonalServer-Read-Only", "true")
                    self.send_header("X-PersonalServer-Leader-State", "degraded")
                    self.send_header("Access-Control-Allow-Origin", "*")
                    self.end_headers()
                    self.wfile.write(resp_bytes)
                    return True
                except Exception:
                    pass

            # /nodes, /cluster, /api/nodes, /api/cluster
            if clean_subpath in ("/nodes", "/cluster", "/api/nodes", "/api/cluster"):
                if paths.nodes_file.exists():
                    try:
                        with open(paths.nodes_file, "r", encoding="utf-8") as f:
                            raw_data = json.load(f)
                        from controller.node_manager import get_cluster_summary
                        summary = get_cluster_summary(raw_data)
                        if clean_subpath in ("/nodes", "/api/nodes"):
                            resp_data = {"nodes": summary.get("nodes", []), "count": len(summary.get("nodes", []))}
                        else:
                            resp_data = summary
                        resp_bytes = json.dumps(resp_data).encode("utf-8")
                        self.send_response(200)
                        self.send_header("Content-Type", "application/json")
                        self.send_header("Content-Length", str(len(resp_bytes)))
                        self.send_header("X-PersonalServer-Read-Only", "true")
                        self.send_header("X-PersonalServer-Leader-State", "electing")
                        self.send_header("Access-Control-Allow-Origin", "*")
                        self.end_headers()
                        self.wfile.write(resp_bytes)
                        return True
                    except Exception:
                        pass

            # /jobs, /api/jobs
            if clean_subpath in ("/jobs", "/api/jobs"):
                if paths.jobs_file.exists():
                    try:
                        with open(paths.jobs_file, "r", encoding="utf-8") as f:
                            data = json.load(f)
                        resp_bytes = json.dumps(data).encode("utf-8")
                        self.send_response(200)
                        self.send_header("Content-Type", "application/json")
                        self.send_header("Content-Length", str(len(resp_bytes)))
                        self.send_header("X-PersonalServer-Read-Only", "true")
                        self.send_header("X-PersonalServer-Leader-State", "electing")
                        self.send_header("Access-Control-Allow-Origin", "*")
                        self.end_headers()
                        self.wfile.write(resp_bytes)
                        return True
                    except Exception:
                        pass

            # /apps, /api/apps
            if clean_subpath in ("/apps", "/api/apps"):
                if paths.apps_file.exists():
                    try:
                        with open(paths.apps_file, "r", encoding="utf-8") as f:
                            data = json.load(f)
                        resp_bytes = json.dumps(data).encode("utf-8")
                        self.send_response(200)
                        self.send_header("Content-Type", "application/json")
                        self.send_header("Content-Length", str(len(resp_bytes)))
                        self.send_header("X-PersonalServer-Read-Only", "true")
                        self.send_header("X-PersonalServer-Leader-State", "electing")
                        self.send_header("Access-Control-Allow-Origin", "*")
                        self.end_headers()
                        self.wfile.write(resp_bytes)
                        return True
                    except Exception:
                        pass

            # /ha/status, /api/ha/status
            if clean_subpath in ("/ha/status", "/api/ha/status", "/ha/leader", "/api/ha/leader"):
                try:
                    from config.ha_manager import LeaderLease
                    lease = LeaderLease.load_from_file(paths.leader_lease_file)
                    fallback_ha = {
                        "ha_enabled": True,
                        "role": "electing",
                        "leader_id": None,
                        "leader_name": "Electing...",
                        "leader_online": False,
                        "leader_url": None,
                        "term": lease.term,
                        "state_version": lease.state_version,
                        "lease_valid": False,
                        "lease_remaining_sec": 0.0,
                        "read_only_fallback": True,
                        "timestamp": get_current_iso_timestamp()
                    }
                    resp_bytes = json.dumps(fallback_ha).encode("utf-8")
                    self.send_response(200)
                    self.send_header("Content-Type", "application/json")
                    self.send_header("Content-Length", str(len(resp_bytes)))
                    self.send_header("X-PersonalServer-Read-Only", "true")
                    self.send_header("X-PersonalServer-Leader-State", "electing")
                    self.send_header("Access-Control-Allow-Origin", "*")
                    self.end_headers()
                    self.wfile.write(resp_bytes)
                    return True
                except Exception:
                    pass

        # For mutating requests, return 503 explaining failover/degraded state
        if method in ("POST", "PUT", "DELETE", "PATCH"):
            err_payload = json.dumps({
                "error": "Cluster leader election in progress or quorum degraded. Authoritative mutations temporarily unavailable. Please retry in a few seconds.",
                "status": "degraded",
                "leader_state": "electing",
                "retry_after_sec": 3
            }).encode("utf-8")
            self.send_response(503)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(err_payload)))
            self.send_header("Retry-After", "3")
            self.send_header("Access-Control-Allow-Origin", "*")
            self.end_headers()
            try:
                self.wfile.write(err_payload)
            except Exception:
                pass
            return True

        return False

    def proxy_to_router(self, method, full_path, body_bytes=None):
        app_mod = self._app()
        config = self._app().load_config()
        router_url = (config.get("ROUTER_URL") or app_mod.DEFAULT_ROUTER_URL).rstrip("/")
        target_url = f"{router_url}{full_path}"

        headers = {}
        for hdr, val in self.headers.items():
            hdr_lower = hdr.lower()
            if hdr_lower in ("host", "authorization", "x-auth-token", "x-onboarding-code", "cf-access-authenticated-user-email", "cf-access-jwt-assertion", "cf-access-user", "cookie-secret"):
                continue
            headers[hdr] = val

        client_ip = self.client_address[0]
        cf_ip = self.headers.get("Cf-Connecting-Ip") or self.headers.get("X-Forwarded-For")
        remote_ip = cf_ip.split(",")[0].strip() if cf_ip else client_ip
        headers["X-Forwarded-For"] = remote_ip
        headers["X-Forwarded-Proto"] = self.headers.get("X-Forwarded-Proto", "https" if (self.headers.get("Cf-Ray") or self.headers.get("X-Forwarded-Proto") == "https") else "http")
        headers["X-Forwarded-Host"] = self.headers.get("Host", get_platform_config().primary_domain)

        if body_bytes is not None:
            headers["Content-Length"] = str(len(body_bytes))

        req = urllib.request.Request(target_url, data=body_bytes, headers=headers, method=method)
        try:
            with self._app().PROXY_OPENER.open(req, timeout=90) as response:
                resp_data = response.read()
                self.send_response(response.status)
                has_content_length = False
                for k, v in response.headers.items():
                    if k.lower() in ("transfer-encoding", "connection"):
                        continue
                    if k.lower() == "content-length":
                        has_content_length = True
                    self.send_header(k, v)
                if not has_content_length:
                    self.send_header("Content-Length", str(len(resp_data)))
                self.send_header("Access-Control-Allow-Origin", "*")
                self.end_headers()
                try:
                    self.wfile.write(resp_data)
                except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, TimeoutError, socket.timeout):
                    self.close_connection = True
        except urllib.error.HTTPError as e:
            err_body = e.read()
            self.send_response(e.code)
            has_content_length = False
            for k, v in e.headers.items():
                if k.lower() in ("transfer-encoding", "connection"):
                    continue
                if k.lower() == "content-length":
                    has_content_length = True
                self.send_header(k, v)
            if not has_content_length:
                self.send_header("Content-Length", str(len(err_body)))
            self.send_header("Access-Control-Allow-Origin", "*")
            self.end_headers()
            try:
                self.wfile.write(err_body)
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, TimeoutError, socket.timeout):
                self.close_connection = True
        except urllib.error.URLError as e:
            self.send_json(504, {"error": "Application host node is temporarily unreachable", "status": 504})
        except Exception as e:
            self.send_json(502, {"error": "Application gateway error", "status": 502})

