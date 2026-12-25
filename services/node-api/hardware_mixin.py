"""
PersonalServer Node API — Hardware & Live-Call Mixin
====================================================
Handles camera, microphone, speaker, and live-call hardware routes
for ``NodeAPIHandler``.
"""

import json
import re
import socket
import time
import urllib.error
import urllib.parse
import urllib.request


def _bridge_sensor_rpc(capability: str, operation: str, parameters: dict = None, timeout: float = 4.0) -> dict:
    """Direct newline-delimited JSON RPC to local Android Native Bridge (127.0.0.1:8765)."""
    import uuid
    req_id = f"hw-{uuid.uuid4().hex[:10]}"
    payload = json.dumps({
        "protocol_version": 1,
        "request_id": req_id,
        "capability": capability,
        "operation": operation,
        "parameters": parameters or {},
    }).encode("utf-8") + b"\n"
    try:
        with socket.create_connection(("127.0.0.1", 8765), timeout=timeout) as sock:
            sock.settimeout(timeout)
            sock.sendall(payload)
            chunks = []
            while True:
                chunk = sock.recv(65536)
                if not chunk:
                    break
                chunks.append(chunk)
                if b"\n" in chunk:
                    break
            raw = b"".join(chunks).split(b"\n", 1)[0].decode("utf-8", errors="replace").strip()
            if not raw:
                return {"success": False, "error": "Empty response from Native Bridge"}
            return json.loads(raw)
    except Exception as exc:
        return {"success": False, "error": f"Native Bridge unreachable: {exc}", "error_code": "BRIDGE_UNREACHABLE"}


import collections as _collections
import math as _math

_SPATIAL_HISTORY = _collections.deque(maxlen=40)


def _record_spatial_sample(rssi_dbm, ssid=None, freq_mhz=None, source="unknown"):
    now = time.time()
    sample = {
        "ts": now,
        "rssi_dbm": float(rssi_dbm) if rssi_dbm is not None else None,
        "ssid": ssid,
        "freq_mhz": freq_mhz,
        "source": source,
    }
    if sample["rssi_dbm"] is not None:
        _SPATIAL_HISTORY.append(sample)
    valid = [s["rssi_dbm"] for s in _SPATIAL_HISTORY if s.get("rssi_dbm") is not None]
    if not valid:
        return {
            "status": "NO_SIGNAL",
            "samples": 0,
            "current_rssi_dbm": None,
            "baseline_rssi_dbm": None,
            "delta_dbm": 0.0,
            "std_dbm": 0.0,
            "history": [],
            "source": source,
        }
    cur = valid[-1]
    base_slice = valid[:-3] if len(valid) >= 6 else valid
    baseline = sum(base_slice) / len(base_slice)
    variance = sum((v - baseline) ** 2 for v in valid) / len(valid)
    std_dbm = _math.sqrt(variance)
    delta = cur - baseline
    if abs(delta) >= 4.0 or std_dbm >= 2.5:
        state = "MOTION_ALERT"
    elif abs(delta) >= 2.0 or std_dbm >= 1.2:
        state = "DISTURBED"
    else:
        state = "STEADY"
    return {
        "status": state,
        "samples": len(valid),
        "current_rssi_dbm": round(cur, 2),
        "baseline_rssi_dbm": round(baseline, 2),
        "delta_dbm": round(delta, 2),
        "std_dbm": round(std_dbm, 2),
        "ssid": ssid,
        "freq_mhz": freq_mhz,
        "source": source,
        "history": [{"ts": s["ts"], "rssi_dbm": s["rssi_dbm"]} for s in _SPATIAL_HISTORY],
    }


class HardwareMixin:
    """OOP mixin providing hardware and live-call HTTP and WebSocket route handlers."""

    def _serve_live_call_ws(self, query: dict) -> bool:
        """Upgrades connection to RFC 6455 WebSocket for multiplexed Live Call video, audio, and control."""
        from common.ws_protocol import (
            OP_BINARY, OP_CLOSE, OP_PING, OP_PONG, OP_TEXT,
            WebSocketConn, is_websocket_upgrade, perform_server_handshake,
        )
        if not is_websocket_upgrade(self.headers):
            self.send_json(426, {"error": "Upgrade Required: Expected WebSocket upgrade"})
            return True

        if not perform_server_handshake(self.headers, self.wfile):
            self.send_json(400, {"error": "Invalid WebSocket handshake"})
            return True

        self.close_connection = True
        self.connection.settimeout(None)
        ws = WebSocketConn(self.connection, is_client=False)

        import collections
        import struct
        import threading
        from agent.hardware.manager import HardwareCapabilityManager
        mgr = HardwareCapabilityManager.get_instance()

        cur_sess = mgr.live_call.current_session
        if not cur_sess or cur_sess.state.value != "ACTIVE" or not mgr.live_call.is_active():
            preset_q = query.get("quality", ["480p"])[0] or "480p"
            cam_id = query.get("camera_id", ["0"])[0] or "0"
            target_fps = int(query.get("fps", [10])[0] or 10)
            enable_aud = query.get("audio", ["true"])[0].lower() in ("1", "true", "yes")
            start_res = mgr.live_call.start_session(
                parameters={
                    "quality": preset_q,
                    "camera_id": cam_id,
                    "fps": target_fps,
                    "audio_enabled": enable_aud,
                    "speaker_enabled": True,
                    "jpeg_quality": 45,
                },
                timeout_sec=86400.0,
            )
            if not start_res.get("success") and start_res.get("error") != "SESSION_ALREADY_ACTIVE":
                reason = start_res.get("message") or start_res.get("error") or "Failed to start live call"
                ws.send_text(json.dumps({"type": "terminated", "reason": reason}))
                ws.close()
                return True

        audio_q = collections.deque(maxlen=150)
        audio_ev = threading.Event()

        def _on_audio(pcm_bytes: bytes, sr: int, ch: int):
            if not ws.closed and pcm_bytes:
                audio_q.append((pcm_bytes, sr, ch))
                audio_ev.set()

        mgr.live_call._audio_listeners.append(_on_audio)
        stop_ev = threading.Event()
        target_fps_val = max(1, min(15, int(query.get("fps", [10])[0] or 10)))
        min_frame_interval = 1.0 / float(target_fps_val)

        def _audio_writer_loop():
            try:
                while not stop_ev.is_set() and not ws.closed:
                    if not audio_q:
                        audio_ev.wait(timeout=0.04)
                        audio_ev.clear()
                        continue
                    # Coalesce adjacent PCM chunks with matching sample_rate/channels
                    # to reduce WS framing overhead and eliminate stutter behind video.
                    pcm0, sr0, ch0 = audio_q.popleft()
                    batch = bytearray(pcm0)
                    max_batch_bytes = int(sr0 * ch0 * 2 * 0.08)  # ~80ms fixed slice
                    while audio_q and len(batch) < max_batch_bytes:
                        nxt_pcm, nxt_sr, nxt_ch = audio_q[0]
                        if nxt_sr != sr0 or nxt_ch != ch0:
                            break
                        audio_q.popleft()
                        batch.extend(nxt_pcm)
                    hdr = b"\x02" + struct.pack(">HB", int(sr0), int(ch0))
                    ws.send_binary(hdr + bytes(batch))
                    mgr.live_call.mark_frame_consumed()
            except Exception:
                stop_ev.set()

        def _writer_loop():
            last_ts = 0.0
            last_sent_t = 0.0
            last_status_t = 0.0
            ema_send_dur = 0.0
            try:
                while not stop_ev.is_set() and not ws.closed:
                    sess = mgr.live_call.current_session
                    if not sess or sess.state.value != "ACTIVE":
                        ws.send_text(json.dumps({"type": "terminated", "reason": "Session ended"}))
                        break

                    now_t = time.time()
                    # Smooth EMA pacing prevents a single network hiccup from freezing video
                    # while stepping down gracefully on sustained slow links.
                    adaptive_gap = min(0.4, max(min_frame_interval, ema_send_dur * 1.25))
                    # Briefly yield to queued audio so voice never stalls behind a JPEG frame.
                    if (now_t - last_sent_t) >= adaptive_gap and len(audio_q) < 4:
                        frame, ts = mgr.live_call.get_latest_frame_with_timestamp()
                        if frame and ts > last_ts:
                            last_ts = ts
                            last_sent_t = now_t
                            mgr.live_call.mark_frame_consumed()
                            t_send0 = time.monotonic()
                            ws.send_binary(b"\x01" + frame)
                            send_dur = time.monotonic() - t_send0
                            ema_send_dur = send_dur if ema_send_dur == 0.0 else (0.7 * ema_send_dur + 0.3 * send_dur)

                    if now_t - last_status_t >= 2.0:
                        last_status_t = now_t
                        st = mgr.live_call.get_status()
                        ws.send_text(json.dumps({"type": "status", "status": st}))

                    mgr.live_call.wait_for_next_frame(timeout=0.02)
            except Exception:
                stop_ev.set()

        audio_t = threading.Thread(target=_audio_writer_loop, daemon=True, name="LiveCallWSAudioWriter")
        audio_t.start()
        writer_t = threading.Thread(target=_writer_loop, daemon=True, name="LiveCallWSWriter")
        writer_t.start()

        try:
            while not stop_ev.is_set() and not ws.closed:
                op, payload = ws.recv()
                if op == OP_CLOSE:
                    ws.send_close()
                    break
                if op == OP_PING:
                    ws.send_pong(payload)
                    mgr.live_call.mark_frame_consumed()
                    continue
                if op == OP_PONG:
                    continue
                if op == OP_TEXT:
                    try:
                        msg = json.loads(payload.decode("utf-8"))
                    except Exception:
                        continue
                    mtype = msg.get("type")
                    if mtype == "ping":
                        mgr.live_call.mark_frame_consumed()
                        ws.send_text(json.dumps({"type": "pong"}))
                    elif mtype == "update":
                        params = dict(msg.get("params") or msg)
                        params.pop("type", None)
                        params.pop("params", None)
                        res = mgr.live_call.update_session(parameters=params)
                        ws.send_text(json.dumps({"type": "ack", "action": "update", "result": dict(res)}))
                    elif mtype == "stop":
                        mgr.live_call.stop_session("Stopped via WebSocket")
                        ws.send_text(json.dumps({"type": "terminated", "reason": "Stopped by user"}))
                        break
                elif op == OP_BINARY and len(payload) > 4 and payload[0] == 0x03:
                    sr, ch = struct.unpack(">HB", payload[1:4])
                    mgr.live_call.send_speaker_audio(payload[4:], sample_rate=sr, channels=ch)
                    mgr.live_call.mark_frame_consumed()
        except Exception:
            pass
        finally:
            stop_ev.set()
            try:
                mgr.live_call._audio_listeners.remove(_on_audio)
            except ValueError:
                pass
            ws.close()
        return True

    def handle_hardware_get(self, path: str, query: dict) -> bool:
        """Handles GET /hardware/*, /live-camera, and /hardware/live-call/* routes."""
        app_mod = self._app()
        get_system_info = app_mod.get_system_info
        _cctv_stream_lock = app_mod._cctv_stream_lock
        if path in ("/hardware", "/api/hardware"):
            if not self.check_auth():
                self.send_json(401, {"error": "Unauthorized"})
                return True
            try:
                from agent.hardware.manager import HardwareCapabilityManager
                mgr = HardwareCapabilityManager.get_instance()
                self.send_json(200, {"hardware": mgr.get_full_status()})
                return True
            except Exception as e:
                self.send_json(500, {"error": f"Failed to retrieve hardware status: {e}"})
                return True

        # 3b2. Authenticated, bounded microphone recording retrieval: GET /hardware/microphone/recording
        if path in ("/hardware/microphone/recording", "/api/hardware/microphone/recording"):
            if not self.check_auth(require_explicit=True):
                self.send_json(401, {"error": "Unauthorized: Explicit authentication required to download audio"})
                return True
            session_id = (query.get("session_id", [""])[0] or "").strip()
            if session_id and not re.match(r"^[A-Za-z0-9_-]{4,64}$", session_id):
                self.send_json(400, {"error": "Invalid 'session_id' parameter"})
                return True
            try:
                from agent.hardware.manager import HardwareCapabilityManager
                from agent.device_runtime.android.models import MIC_MAX_FILE_BYTES
                mgr = HardwareCapabilityManager.get_instance()
                wav_path, meta = mgr.microphone.get_recording_file(session_id or None)
                if not wav_path or not wav_path.exists():
                    self.send_json(404, {"error": "Completed recording not found or expired"})
                    return True
                raw_bytes = wav_path.read_bytes()
                if len(raw_bytes) > MIC_MAX_FILE_BYTES:
                    self.send_json(413, {"error": "Recording exceeds maximum transfer size bound"})
                    return True
                download_flag = query.get("download", ["0"])[0] == "1"
                disp = "attachment" if download_flag else "inline"
                fname = (meta or {}).get("file_name") or wav_path.name
                self.send_response(200)
                self.send_header("Content-Type", "audio/wav")
                self.send_header("Content-Length", str(len(raw_bytes)))
                self.send_header("Content-Disposition", f'{disp}; filename="{fname}"')
                if meta and meta.get("sha256"):
                    self.send_header("X-Recording-Sha256", str(meta["sha256"]))
                self.send_header("Cache-Control", "no-store")
                self.send_header("Access-Control-Allow-Origin", "*")
                self.end_headers()
                try:
                    self.wfile.write(raw_bytes)
                except Exception:
                    pass
                return True
            except Exception as e:
                self.send_json(500, {"error": f"Failed to retrieve recording: {e}"})
                return True

        # 3b2g. Managed PostgreSQL Databases (Neon-style): GET /api/databases
        if path in ("/databases", "/api/databases"):
            if not self.check_auth():
                self.send_json(401, {"error": "Unauthorized"})
                return True
            try:
                from config.managed_services import list_databases
                self.send_json(200, list_databases())
            except Exception as exc:
                self.send_json(500, {"success": False, "error": str(exc)})
            return True

        # 3b2h. Quick Container Deployments (Render/Vercel-style, no sleep): GET /api/deploy/quick
        if path in ("/deploy/quick", "/api/deploy/quick"):
            if not self.check_auth():
                self.send_json(401, {"error": "Unauthorized"})
                return True
            try:
                from config.managed_services import list_quick_deployments
                self.send_json(200, list_quick_deployments())
            except Exception as exc:
                self.send_json(500, {"success": False, "error": str(exc)})
            return True

        # 3b2f2. Spatial Stage 2 — Multi-Sensor Presence Fusion Score: GET /hardware/spatial/fusion
        if path in ("/hardware/spatial/fusion", "/api/hardware/spatial/fusion"):
            if not self.check_auth():
                self.send_json(401, {"error": "Unauthorized"})
                return True
            import os as _os
            is_android = _os.path.exists("/data/data/com.termux") or _os.path.exists("/system/build.prop")
            try:
                if is_android:
                    resp = _bridge_sensor_rpc("device_control", "CTRL_WIFI_INFO", {"include_scan": False}, timeout=4.0)
                    w = resp.get("data") if resp.get("success") and isinstance(resp.get("data"), dict) else {}
                    rf = _record_spatial_sample(w.get("rssi_dbm"), w.get("ssid"), w.get("frequency_mhz"), source="android_bridge")
                else:
                    from config.desktop_hardware import get_wifi_info
                    w = get_wifi_info(include_scan=False)
                    rf = _record_spatial_sample(w.get("rssi_dbm"), w.get("ssid"), w.get("frequency_mhz"), source="linux_nmcli")

                # Compute bounded presence fusion score (0-100) from RF variance/delta
                delta_abs = abs(float(rf.get("delta_dbm") or 0.0))
                std_val = float(rf.get("std_dbm") or 0.0)
                rf_score = min(100.0, (delta_abs / 5.0) * 60.0 + (std_val / 3.0) * 40.0)

                # Optional active-sensor contributions passed by client (zero idle drain)
                extra_score = 0.0
                signals = {"rf_tripwire": round(rf_score, 1)}
                try:
                    light_delta = abs(float(query.get("light_delta", [0])[0] or 0.0))
                    if light_delta > 0:
                        ls = min(35.0, (light_delta / 40.0) * 35.0)
                        signals["ambient_light"] = round(ls, 1)
                        extra_score += ls
                except ValueError:
                    pass
                try:
                    motion_delta = abs(float(query.get("motion_delta", [0])[0] or 0.0))
                    if motion_delta > 0:
                        ms = min(40.0, (motion_delta / 1.5) * 40.0)
                        signals["accelerometer"] = round(ms, 1)
                        extra_score += ms
                except ValueError:
                    pass
                try:
                    prox_near = (query.get("proximity_near", ["0"])[0] or "0").lower() in ("1", "true", "yes")
                    if prox_near:
                        signals["proximity"] = 50.0
                        extra_score += 50.0
                except Exception:
                    pass

                total_score = int(round(min(100.0, rf_score + extra_score)))
                if total_score >= 60:
                    fusion_state = "PRESENCE_ALERT"
                elif total_score >= 30:
                    fusion_state = "ACTIVITY"
                else:
                    fusion_state = "QUIET"

                self.send_json(200, {
                    "success": True,
                    "fusion_state": fusion_state,
                    "presence_score": total_score,
                    "signals": signals,
                    "rf": rf,
                    "timestamp": time.time(),
                })
            except Exception as exc:
                self.send_json(500, {"success": False, "error": str(exc)})
            return True

        # 3b2f. Spatial Stage 1 — Live Wi-Fi RSSI Baseline & Walk-By Variance: GET /hardware/spatial
        if path in ("/hardware/spatial", "/api/hardware/spatial"):
            if not self.check_auth():
                self.send_json(401, {"error": "Unauthorized"})
                return True
            import os as _os
            is_android = _os.path.exists("/data/data/com.termux") or _os.path.exists("/system/build.prop")
            try:
                if is_android:
                    resp = _bridge_sensor_rpc("device_control", "CTRL_WIFI_INFO", {"include_scan": False}, timeout=4.0)
                    w = resp.get("data") if resp.get("success") and isinstance(resp.get("data"), dict) else {}
                    res = _record_spatial_sample(w.get("rssi_dbm"), w.get("ssid"), w.get("frequency_mhz"), source="android_bridge")
                else:
                    from config.desktop_hardware import get_wifi_info
                    w = get_wifi_info(include_scan=False)
                    res = _record_spatial_sample(w.get("rssi_dbm"), w.get("ssid"), w.get("frequency_mhz"), source="linux_nmcli")
                self.send_json(200, {"success": True, **res})
            except Exception as exc:
                self.send_json(500, {"success": False, "error": str(exc)})
            return True

        # 3b2e. Phase 2/3 Device Controls Discovery: GET /hardware/controls
        if path in ("/hardware/controls", "/api/hardware/controls"):
            if not self.check_auth():
                self.send_json(401, {"error": "Unauthorized"})
                return True
            import os as _os
            is_android = _os.path.exists("/data/data/com.termux") or _os.path.exists("/system/build.prop")
            if is_android:
                resp = _bridge_sensor_rpc("device_control", "CTRL_DISCOVER", {}, timeout=4.0)
                ok = bool(resp.get("success"))
                self.send_json(200 if ok else 503, {
                    "success": ok,
                    "controls": resp.get("data") if ok else {},
                    "error": None if ok else (resp.get("error") or resp.get("error_message")),
                })
                return True
            try:
                from config.desktop_hardware import discover_desktop_controls
                self.send_json(200, {"success": True, "controls": discover_desktop_controls(), "error": None})
            except Exception as exc:
                self.send_json(500, {"success": False, "controls": {}, "error": str(exc)})
            return True

        # 3b2c. Hardware Sensors Discovery & Telemetry (Phase 1): GET /hardware/sensors
        if path in ("/hardware/sensors", "/api/hardware/sensors"):
            if not self.check_auth():
                self.send_json(401, {"error": "Unauthorized"})
                return True
            try:
                import os as _os
                from config.node_telemetry import collect_comprehensive_telemetry
                sys_info = collect_comprehensive_telemetry() or {}
                is_android = _os.path.exists("/data/data/com.termux") or _os.path.exists("/system/build.prop")
                payload = {
                    "is_android": is_android,
                    "bridge_available": False,
                    "sensors": {},
                    "battery": sys_info.get("battery", {}),
                    "thermals": sys_info.get("thermals", {}),
                    "cpu": sys_info.get("cpu", {}),
                    "memory": sys_info.get("memory", {}),
                    "storage": sys_info.get("storage", {}),
                    "platform": sys_info.get("platform", ""),
                    "timestamp": time.time(),
                }
                if is_android:
                    resp = _bridge_sensor_rpc("sensors", "SENSOR_DISCOVER", {}, timeout=4.0)
                    payload["bridge_available"] = bool(resp.get("success"))
                    if resp.get("success") and isinstance(resp.get("data"), dict):
                        payload["sensors"] = resp["data"].get("sensors", {})
                    else:
                        payload["bridge_error"] = resp.get("error") or resp.get("error_message") or resp.get("error_code") or "Discovery failed"
                self.send_json(200, payload)
                return True
            except Exception as e:
                self.send_json(500, {"error": f"Failed to discover hardware sensors: {e}"})
                return True

        # 3b2d. Hardware Sensor Read (Phase 1): GET /hardware/sensors/read
        if path in ("/hardware/sensors/read", "/api/hardware/sensors/read"):
            if not self.check_auth():
                self.send_json(401, {"error": "Unauthorized"})
                return True
            session_id = (query.get("session_id", [""])[0] or "").strip()
            sensor_type = (query.get("sensor_type", [""])[0] or "").strip() or None
            max_samples = max(1, min(32, int(query.get("max_samples", [10])[0] or 10)))
            if not session_id:
                self.send_json(400, {"error": "Missing required query parameter 'session_id'"})
                return True
            try:
                cap = f"sensor.{sensor_type}" if sensor_type else "sensors"
                resp = _bridge_sensor_rpc(
                    cap,
                    "SENSOR_READ",
                    {"session_id": session_id, "max_samples": max_samples},
                    timeout=4.0,
                )
                ok = bool(resp.get("success"))
                self.send_json(200 if ok else 400, {
                    "success": ok,
                    "session_id": session_id,
                    "sensor_type": sensor_type,
                    "data": resp.get("data") or {},
                    "error": None if ok else (resp.get("error") or resp.get("error_message")),
                    "error_code": None if ok else resp.get("error_code"),
                })
                return True
            except Exception as e:
                self.send_json(500, {"error": f"Failed to read sensor session: {e}"})
                return True

        # 3b2b. Live Call / Camera Status & Thermals: GET /camera/status, /cctv/status, /hardware/live-call/status
        if path in (
            "/camera/status",
            "/cctv/status",
            "/hardware/live-call/status",
            "/api/camera/status",
            "/api/cctv/status"
        ):
            if not self.check_auth():
                self.send_json(401, {"error": "Unauthorized"})
                return True
            try:
                from agent.hardware.manager import HardwareCapabilityManager
                mgr = HardwareCapabilityManager.get_instance()
                st = mgr.live_call.get_status()
                self.send_json(200, st)
                return True
            except Exception as e:
                self.send_json(500, {"error": f"Failed to get camera status: {e}"})
                return True

        # 3b3. On-Demand Live Call Video Stream (Continuous MJPEG) (E07): GET /hardware/live-call/stream, /camera/stream, /cctv/stream
        if path in (
            "/hardware/live-call/stream",
            "/api/hardware/live-call/stream",
            "/hardware/camera/stream",
            "/api/hardware/camera/stream",
            "/camera/stream",
            "/cctv/stream",
            "/api/camera/stream",
            "/api/cctv/stream"
        ):
            if not self.check_auth():
                self.send_json(401, {"error": "Unauthorized"})
                return True
            with _cctv_stream_lock:
                app_mod._active_stream_viewers += 1

            try:
                from agent.hardware.manager import HardwareCapabilityManager
                mgr = HardwareCapabilityManager.get_instance()
                cur_sess = mgr.live_call.current_session
                frame, ts = mgr.live_call.get_latest_frame_with_timestamp()
                stale = (ts > 0 and (time.time() - ts > 8.0))
                if not cur_sess or cur_sess.state.value != "ACTIVE" or stale or not mgr.live_call.is_active():
                    if stale or (cur_sess and not mgr.live_call.is_active()):
                        mgr.live_call.stop_session("Auto-recovering stale camera session")
                        time.sleep(0.2)
                    preset_q = query.get("quality", ["480p"])[0] or "480p"
                    cam_id = query.get("camera_id", ["0"])[0] or "0"
                    target_fps = int(query.get("fps", [30])[0] or 30)
                    enable_aud = query.get("audio", ["false"])[0].lower() in ("1", "true", "yes")
                    res = mgr.live_call.start_session(
                        parameters={"quality": preset_q, "camera_id": cam_id, "fps": target_fps, "audio_enabled": enable_aud, "jpeg_quality": 60},
                        timeout_sec=86400.0
                    )
                    ok = bool(res.get("success"))
                    if not ok and res.get("error") != "SESSION_ALREADY_ACTIVE":
                        self.send_json(503, {"error": "No active camera session and auto-start failed", "details": res})
                        return True
                    mgr.live_call.wait_for_next_frame(timeout=2.0)
                    cur_sess = mgr.live_call.current_session
                self.send_response(200)
                self.send_header("Content-Type", "multipart/x-mixed-replace; boundary=frame")
                self.send_header("Cache-Control", "no-store, no-cache, must-revalidate, pre-check=0, post-check=0, max-age=0")
                self.send_header("Pragma", "no-cache")
                self.send_header("Connection", "close")
                self.send_header("Access-Control-Allow-Origin", "*")
                self.end_headers()

                last_ts = 0.0
                stream_active = True
                while stream_active:
                    cur_sess = mgr.live_call.current_session
                    if not cur_sess or cur_sess.state.value != "ACTIVE":
                        break
                    frame, ts = mgr.live_call.get_latest_frame_with_timestamp()
                    if frame and ts > last_ts:
                        last_ts = ts
                        mgr.live_call.mark_frame_consumed()
                        part_header = f"--frame\r\nContent-Type: image/jpeg\r\nContent-Length: {len(frame)}\r\n\r\n".encode("utf-8")
                        try:
                            self.wfile.write(part_header + frame + b"\r\n")
                            self.wfile.flush()
                        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, socket.timeout):
                            stream_active = False
                            break
                    mgr.live_call.wait_for_next_frame(timeout=0.015)
                return True
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, socket.timeout):
                self.close_connection = True
                return True
            except Exception as e:
                self.send_json(500, {"error": f"Failed streaming live call: {e}"})
                return True
            finally:
                with _cctv_stream_lock:
                    app_mod._active_stream_viewers = max(0, app_mod._active_stream_viewers - 1)
                    remaining = app_mod._active_stream_viewers
                # Do not immediately kill live_call on MJPEG socket close: browser may be using
                # frame-loop fallback (/live-call/frame) or switching cameras. The 15s inactivity
                # watchdog in LiveCallProvider safely releases hardware when no consumers remain.

        # 3b4. On-Demand Live Call Video Frame (E07): GET /hardware/live-call/frame, /camera/frame, /cctv/frame
        if path in (
            "/hardware/live-call/frame",
            "/api/hardware/live-call/frame",
            "/hardware/camera/frame",
            "/api/hardware/camera/frame",
            "/camera/frame",
            "/cctv/frame",
            "/api/camera/frame",
            "/api/cctv/frame"
        ):
            if not self.check_auth():
                self.send_json(401, {"error": "Unauthorized"})
                return True
            try:
                from agent.hardware.manager import HardwareCapabilityManager
                mgr = HardwareCapabilityManager.get_instance()
                cur_sess = mgr.live_call.current_session
                was_active = bool(cur_sess and cur_sess.state.value == "ACTIVE" and mgr.live_call.is_active())
                if not was_active:
                    preset_q = query.get("quality", ["480p"])[0] or "480p"
                    cam_id = query.get("camera_id", ["0"])[0] or "0"
                    ok, res = mgr.live_call.start_session(
                        parameters={"quality": preset_q, "camera_id": cam_id, "audio_enabled": False, "jpeg_quality": 50},
                        timeout_sec=30.0
                    )
                    if not ok and res.get("error") != "SESSION_ALREADY_ACTIVE":
                        self.send_json(503, {"error": "No active camera session and auto-start failed", "details": res})
                        return True
                    mgr.live_call.wait_for_next_frame(timeout=1.5)

                frame, ts = mgr.live_call.get_latest_frame_with_timestamp()
                mgr.live_call.mark_frame_consumed()
                if not frame:
                    self.send_json(503, {"error": "No video frame available yet"})
                    return True

                # If this was a one-off snapshot and no streaming viewer is connected, release camera
                with _cctv_stream_lock:
                    has_viewers = app_mod._active_stream_viewers > 0
                if not was_active and not has_viewers:
                    mgr.live_call.stop_session("Snapshot complete - releasing camera")

                self.send_response(200)
                self.send_header("Content-Type", "image/jpeg")
                self.send_header("Content-Length", str(len(frame)))
                self.send_header("X-Frame-Timestamp", str(ts))
                self.send_header("Cache-Control", "no-store, no-cache, must-revalidate")
                self.send_header("Access-Control-Allow-Origin", "*")
                self.end_headers()
                try:
                    self.wfile.write(frame)
                except Exception:
                    pass
                return True
            except Exception as e:
                self.send_json(500, {"error": f"Failed retrieving live call frame: {e}"})
                return True

        # 3b5. On-Demand Live Call Phone Microphone Audio Chunk (E07): GET /hardware/live-call/audio
        if path in ("/hardware/live-call/audio", "/api/hardware/live-call/audio"):
            if not self.check_auth():
                self.send_json(401, {"error": "Unauthorized"})
                return True
            try:
                import base64
                from agent.hardware.manager import HardwareCapabilityManager
                mgr = HardwareCapabilityManager.get_instance()
                sess = mgr.live_call.current_session
                if not sess or sess.state.value != "ACTIVE":
                    self.send_json(200, {"active": False, "pcm_base64": "", "sample_rate": 16000, "channels": 1, "bytes": 0})
                    return True
                chunk, sr, ch = mgr.live_call.get_audio_chunk(max_bytes=16000)
                b64_data = base64.b64encode(chunk).decode("ascii") if chunk else ""
                self.send_json(200, {
                    "active": True,
                    "pcm_base64": b64_data,
                    "sample_rate": sr,
                    "channels": ch,
                    "bytes": len(chunk)
                })
                return True
            except Exception as e:
                self.send_json(500, {"error": f"Failed retrieving live call audio: {e}"})
                return True

        # 3b6. WebSocket Multiplexed Live Call Stream (Option A): GET /hardware/live-call/ws
        if path in ("/hardware/live-call/ws", "/api/hardware/live-call/ws"):
            if not self.check_auth():
                self.send_json(401, {"error": "Unauthorized"})
                return True
            return self._serve_live_call_ws(query)

        # 3c. Continuous Live Camera Streaming: GET /live-camera or /api/live-camera
        if path in ("/live-camera", "/api/live-camera"):
            if not self.check_auth():
                self.send_json(401, {"error": "Unauthorized"})
                return True
            try:
                from agent.hardware.manager import HardwareCapabilityManager
                mgr = HardwareCapabilityManager.get_instance()
                self.send_json(200, {"live_camera": mgr.camera.get_live_camera_status()})
                return True
            except Exception as e:
                self.send_json(500, {"error": f"Failed to query live camera status: {e}"})
                return True

        # 3a. Dedicated Public Share Namespace: GET /share/<path_or_share_id>...
        return False

    def handle_hardware_post(self, path: str, query: dict) -> bool:
        """Handles POST /hardware/*, /live-camera, and /camera/* routes."""
        if path in ("/hardware", "/api/hardware"):
            if not self.check_auth():
                self.send_json(401, {"error": "Unauthorized"})
                return True

            body = self.read_json_body()
            if not body or not isinstance(body, dict):
                self.send_json(400, {"error": "Invalid request body: Expected JSON object"})
                return True

            operation = body.get("operation")
            if not operation:
                self.send_json(400, {"error": "Missing required field 'operation'"})
                return True

            op_upper = str(operation).upper().strip()
            if op_upper in ("START_RECORDING", "STOP_RECORDING", "RECORDING_STATUS", "RECORDING_DISCOVER"):
                if not self.check_auth(require_explicit=True):
                    self.send_json(401, {"error": "Unauthorized: Explicit authentication required for microphone capture"})
                    return True

            params = body.get("params", body)
            if isinstance(params, dict) and "operation" in params and params is body:
                params = {k: v for k, v in params.items() if k != "operation"}

            try:
                from agent.hardware.manager import HardwareCapabilityManager
                mgr = HardwareCapabilityManager.get_instance()
                res = mgr.execute_operation(operation, parameters=params)
                result_obj = res.get("result") or {}
                err_code = str(result_obj.get("error_code") or result_obj.get("error") or res.get("error") or "").upper()
                if res.get("success"):
                    status_code = 200
                elif err_code == "SESSION_ALREADY_ACTIVE":
                    status_code = 200
                    res["success"] = True
                    res["already_active"] = True
                    res["status"] = "ACTIVE"
                elif err_code == "THERMAL_COOLDOWN_ACTIVE":
                    status_code = 429
                elif err_code in ("PERMISSION_DENIED", "UNAUTHORIZED"):
                    status_code = 403
                else:
                    status_code = 400
                self.send_json(status_code, res)
                return True
            except Exception as e:
                self.send_json(500, {"error": f"Failed to execute hardware operation: {e}"})
                return True

        # 0a3. On-Demand Live Call Speaker Audio (Browser -> Phone Speaker) (E07): POST /hardware/live-call/speak
        if path in ("/hardware/live-call/speak", "/api/hardware/live-call/speak"):
            if not self.check_auth():
                self.send_json(401, {"error": "Unauthorized"})
                return True
            body = self.read_json_body()
            pcm_b64 = (body or {}).get("pcm_base64") or (body or {}).get("audio_base64") or ""
            sr = int((body or {}).get("sample_rate", 16000))
            ch = int((body or {}).get("channels", 1))
            try:
                import base64
                from agent.hardware.manager import HardwareCapabilityManager
                mgr = HardwareCapabilityManager.get_instance()
                raw_pcm = base64.b64decode(pcm_b64) if pcm_b64 else b""
                ok = mgr.live_call.send_speaker_audio(raw_pcm, sample_rate=sr, channels=ch)
                self.send_json(200, {"success": ok})
                return True
            except Exception as e:
                self.send_json(500, {"error": f"Failed writing to speaker: {e}"})
                return True

        # 0a3b. Live Call Speaker Volume Control: POST /hardware/live-call/volume or /camera/volume
        if path in ("/hardware/live-call/volume", "/api/hardware/live-call/volume", "/camera/volume", "/api/camera/volume"):
            if not self.check_auth():
                self.send_json(401, {"error": "Unauthorized"})
                return True
            body = self.read_json_body() or {}
            vol = float(body.get("volume", body.get("speaker_volume", query.get("volume", [1.0])[0])))
            try:
                from agent.hardware.manager import HardwareCapabilityManager
                mgr = HardwareCapabilityManager.get_instance()
                res = mgr.live_call.set_speaker_volume(vol)
                self.send_json(200, res)
                return True
            except Exception as e:
                self.send_json(500, {"error": f"Failed setting speaker volume: {e}"})
                return True

        # 0a3c. Live Call Session Update: POST /hardware/live-call/update or /camera/update
        if path in ("/hardware/live-call/update", "/api/hardware/live-call/update", "/camera/update", "/api/camera/update"):
            if not self.check_auth():
                self.send_json(401, {"error": "Unauthorized"})
                return True
            body = self.read_json_body() or {}
            try:
                from agent.hardware.manager import HardwareCapabilityManager
                mgr = HardwareCapabilityManager.get_instance()
                res = mgr.live_call.update_session(parameters=body)
                self.send_json(200, res)
                return True
            except Exception as e:
                self.send_json(500, {"error": f"Failed updating live call session: {e}"})
                return True

        # 0a3h. Managed PostgreSQL Create: POST /api/databases
        if path in ("/databases", "/api/databases"):
            if not self.check_auth():
                self.send_json(401, {"error": "Unauthorized"})
                return True
            body = self.read_json_body() or {}
            try:
                from config.managed_services import create_postgres_database
                res = create_postgres_database(
                    name=str(body.get("name") or ""),
                    db_user=str(body.get("user") or ""),
                    db_name=str(body.get("database") or ""),
                )
                self.send_json(200 if res.get("success") else 400, res)
            except Exception as exc:
                self.send_json(500, {"success": False, "error": str(exc)})
            return True

        # 0a3i. Managed PostgreSQL Delete: POST /api/databases/delete
        if path in ("/databases/delete", "/api/databases/delete"):
            if not self.check_auth():
                self.send_json(401, {"error": "Unauthorized"})
                return True
            body = self.read_json_body() or {}
            try:
                from config.managed_services import delete_postgres_database
                res = delete_postgres_database(str(body.get("id") or body.get("name") or ""))
                self.send_json(200 if res.get("success") else 400, res)
            except Exception as exc:
                self.send_json(500, {"success": False, "error": str(exc)})
            return True

        # 0a3j. Quick Container Deploy Create: POST /api/deploy/quick
        if path in ("/deploy/quick", "/api/deploy/quick"):
            if not self.check_auth():
                self.send_json(401, {"error": "Unauthorized"})
                return True
            body = self.read_json_body() or {}
            try:
                from config.managed_services import deploy_quick_app
                res = deploy_quick_app(
                    name=str(body.get("name") or ""),
                    image=str(body.get("image") or ""),
                    repo_url=str(body.get("repo_url") or ""),
                    container_port=int(body.get("port") or 8080),
                    env=body.get("env") if isinstance(body.get("env"), dict) else {},
                    runtime_pref=str(body.get("runtime") or "auto"),
                )
                self.send_json(200 if res.get("success") else 400, res)
            except Exception as exc:
                self.send_json(500, {"success": False, "error": str(exc)})
            return True

        # 0a3l. Replicate built Docker image to peer nodes (tarball + udocker load): POST /api/deploy/quick/sync
        if path in ("/deploy/quick/sync", "/api/deploy/quick/sync"):
            if not self.check_auth():
                self.send_json(401, {"error": "Unauthorized"})
                return True
            body = self.read_json_body() or {}
            image_ref = str(body.get("image") or "").strip()
            peers = body.get("peers") or [
                {"ip": "100.85.108.5", "ssh_port": 8022, "user": "u0_a244"},
                {"ip": "100.73.52.72", "ssh_port": 8022, "user": ""},
            ]
            if not image_ref:
                self.send_json(400, {"success": False, "error": "Missing required field 'image'"})
                return True
            try:
                from config.image_sync import sync_image_to_peers
                res = sync_image_to_peers(image_ref, peers)
                self.send_json(200 if res.get("success") else 400, res)
            except Exception as exc:
                self.send_json(500, {"success": False, "error": str(exc)})
            return True

        # 0a3k. Quick Container Deploy Action (stop/start/delete/logs): POST /api/deploy/quick/action
        if path in ("/deploy/quick/action", "/api/deploy/quick/action"):
            if not self.check_auth():
                self.send_json(401, {"error": "Unauthorized"})
                return True
            body = self.read_json_body() or {}
            try:
                from config.managed_services import manage_quick_deployment
                res = manage_quick_deployment(
                    dep_id=str(body.get("id") or body.get("name") or ""),
                    action=str(body.get("action") or ""),
                )
                self.send_json(200 if res.get("success") else 400, res)
            except Exception as exc:
                self.send_json(500, {"success": False, "error": str(exc)})
            return True

        # 0a3g. Spatial Stage 1 — Reset Empty-Room Baseline: POST /hardware/spatial/reset
        if path in ("/hardware/spatial/reset", "/api/hardware/spatial/reset"):
            if not self.check_auth():
                self.send_json(401, {"error": "Unauthorized"})
                return True
            _SPATIAL_HISTORY.clear()
            self.send_json(200, {"success": True, "samples": 0, "status": "RESET"})
            return True

        # 0a3f. Phase 2/3 Device Controls Action: POST /hardware/controls
        if path in ("/hardware/controls", "/api/hardware/controls"):
            if not self.check_auth():
                self.send_json(401, {"error": "Unauthorized"})
                return True
            body = self.read_json_body() or {}
            action = str(body.get("action") or body.get("operation") or "").strip().upper()
            params = body.get("params") if isinstance(body.get("params"), dict) else {
                k: v for k, v in body.items() if k not in ("action", "operation", "params")
            }
            import os as _os
            is_android = _os.path.exists("/data/data/com.termux") or _os.path.exists("/system/build.prop")
            if not is_android:
                try:
                    from config.desktop_hardware import run_desktop_action
                    data = run_desktop_action(action, params)
                    ok = bool(data.get("ok", True)) and not data.get("error")
                    self.send_json(200 if ok else 400, {
                        "success": ok,
                        "operation": action,
                        "data": data,
                        "error": None if ok else data.get("error"),
                    })
                except Exception as exc:
                    self.send_json(500, {"success": False, "error": str(exc)})
                return True
            op_map = {
                "DISCOVER": "CTRL_DISCOVER",
                "VIBRATE": "CTRL_VIBRATE",
                "TORCH": "CTRL_TORCH",
                "VOLUME_GET": "CTRL_VOLUME_GET",
                "VOLUME_SET": "CTRL_VOLUME_SET",
                "BEEP": "CTRL_TONE_BEEP",
                "TONE_BEEP": "CTRL_TONE_BEEP",
                "TTS": "CTRL_TTS_SPEAK",
                "TTS_SPEAK": "CTRL_TTS_SPEAK",
                "WIFI": "CTRL_WIFI_INFO",
                "WIFI_INFO": "CTRL_WIFI_INFO",
                "GPS": "CTRL_GPS_FIX",
                "GPS_FIX": "CTRL_GPS_FIX",
                "POWER": "CTRL_POWER_INFO",
                "POWER_INFO": "CTRL_POWER_INFO",
                "ENABLE_ADB_WIFI": "CTRL_ENABLE_ADB_WIFI",
            }
            op = op_map.get(action, action if action.startswith("CTRL_") else "")
            if not op:
                self.send_json(400, {"error": f"Unknown control action '{action}'", "allowed": sorted(op_map.keys())})
                return True
            resp = _bridge_sensor_rpc("device_control", op, params, timeout=6.0)
            ok = bool(resp.get("success"))
            self.send_json(200 if ok else 400, {
                "success": ok,
                "operation": op,
                "data": resp.get("data") or {},
                "error": None if ok else (resp.get("error") or resp.get("error_message")),
            })
            return True

        # 0a3d. Hardware Sensor Start (Phase 1): POST /hardware/sensors/start
        if path in ("/hardware/sensors/start", "/api/hardware/sensors/start"):
            if not self.check_auth():
                self.send_json(401, {"error": "Unauthorized"})
                return True
            body = self.read_json_body() or {}
            sensor_type = str(body.get("sensor_type") or "").strip().lower()
            allowed_sensors = {"accelerometer", "gyroscope", "magnetometer", "ambient_light", "proximity"}
            if sensor_type not in allowed_sensors:
                self.send_json(400, {"error": f"Unsupported sensor_type '{sensor_type}'", "allowed": sorted(allowed_sensors)})
                return True
            interval_ms = max(50, min(5000, int(body.get("sampling_interval_ms", 250) or 250)))
            max_dur_sec = max(5.0, min(300.0, float(body.get("max_duration_sec", 120.0) or 120.0)))
            try:
                resp = _bridge_sensor_rpc(
                    f"sensor.{sensor_type}",
                    "SENSOR_START",
                    {
                        "sensor_type": sensor_type,
                        "sampling_interval_ms": interval_ms,
                        "max_duration_sec": max_dur_sec,
                        "max_buffer_samples": 32,
                    },
                    timeout=5.0,
                )
                ok = bool(resp.get("success"))
                data = resp.get("data") if isinstance(resp.get("data"), dict) else {}
                sess_obj = data.get("session") if isinstance(data.get("session"), dict) else {}
                session_id = data.get("session_id") or sess_obj.get("session_id")
                self.send_json(200 if ok else 400, {
                    "success": ok,
                    "sensor_type": sensor_type,
                    "session_id": session_id,
                    "data": data,
                    "error": None if ok else (resp.get("error") or resp.get("error_message")),
                    "error_code": None if ok else resp.get("error_code"),
                })
                return True
            except Exception as e:
                self.send_json(500, {"error": f"Failed to start sensor session: {e}"})
                return True

        # 0a3e. Hardware Sensor Stop (Phase 1): POST /hardware/sensors/stop
        if path in ("/hardware/sensors/stop", "/api/hardware/sensors/stop"):
            if not self.check_auth():
                self.send_json(401, {"error": "Unauthorized"})
                return True
            body = self.read_json_body() or {}
            session_id = str(body.get("session_id") or "").strip()
            sensor_type = str(body.get("sensor_type") or "").strip().lower() or None
            reason = str(body.get("reason") or "Stopped by operator")
            if not session_id:
                self.send_json(400, {"error": "Missing required field 'session_id'"})
                return True
            try:
                cap = f"sensor.{sensor_type}" if sensor_type else "sensors"
                resp = _bridge_sensor_rpc(
                    cap,
                    "SENSOR_STOP",
                    {"session_id": session_id, "reason": reason},
                    timeout=4.0,
                )
                ok = bool(resp.get("success"))
                self.send_json(200 if ok else 400, {
                    "success": ok,
                    "session_id": session_id,
                    "data": resp.get("data") or {},
                    "error": None if ok else (resp.get("error") or resp.get("error_message")),
                })
                return True
            except Exception as e:
                self.send_json(500, {"error": f"Failed to stop sensor session: {e}"})
                return True

        # 0a2. Continuous Live Camera Streaming: POST /live-camera or /api/live-camera
        if path in ("/live-camera", "/api/live-camera"):
            if not self.check_auth():
                self.send_json(401, {"error": "Unauthorized"})
                return True

            body = self.read_json_body()
            if not body or not isinstance(body, dict):
                self.send_json(400, {"error": "Invalid request body: Expected JSON object"})
                return True

            op = body.get("operation") or body.get("action") or "START_LIVE_CAMERA"
            params = body.get("parameters") or body.get("params") or body
            if isinstance(params, dict) and params is body:
                params = {k: v for k, v in params.items() if k not in ("operation", "action", "parameters", "params")}

            try:
                from agent.hardware.manager import HardwareCapabilityManager
                mgr = HardwareCapabilityManager.get_instance()
                res = mgr.execute_operation(op, parameters=params)
                status_code = 200 if res.get("success") else 400
                self.send_json(status_code, res)
                return True
            except Exception as e:
                self.send_json(500, {"error": f"Failed to execute live camera operation: {e}"})
                return True

        # 0b. Storage Subsystem: POST /storage/share (Create/Toggle Share)
        return False
