"""Phase 3 Desktop/Laptop Hardware Controls & RF Diagnostics.

Pure Python 3.9+ stdlib module supporting Linux (Mint HP 14s) and Windows (Aki)
using only tools already present on the host. Never fabricates missing hardware.
"""

import os
import platform
import re
import shutil
import subprocess
from typing import Any, Dict, List


def _run_cmd(cmd: List[str], timeout: float = 5.0) -> tuple:
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
        return proc.returncode, proc.stdout.strip(), proc.stderr.strip()
    except Exception as exc:
        return 1, "", str(exc)


def _signal_pct_to_dbm(pct: int) -> int:
    """Convert NetworkManager 0-100 signal quality to approximate dBm."""
    return int(round((max(0, min(100, pct)) / 2.0) - 100.0))


def get_wifi_info(include_scan: bool = False) -> Dict[str, Any]:
    if not shutil.which("nmcli"):
        return {"available": False, "error": "nmcli not available"}
    cmd = ["nmcli", "-t", "-f", "ACTIVE,SSID,BSSID,SIGNAL,FREQ", "dev", "wifi"]
    rc, out, err = _run_cmd(cmd, timeout=6.0)
    if rc != 0:
        return {"available": True, "enabled": False, "error": err or "nmcli failed"}

    connected: Dict[str, Any] = {}
    nearby: List[Dict[str, Any]] = []
    for line in out.splitlines():
        if not line.strip():
            continue
        # Escape colons in BSSID before splitting on ':'
        parts = re.split(r"(?<!\\):", line)
        if len(parts) < 5:
            continue
        active = parts[0].strip().lower() == "yes"
        ssid = parts[1].replace("\\:", ":").strip()
        bssid = parts[2].replace("\\:", ":").strip()
        try:
            sig_pct = int(parts[3].strip())
        except ValueError:
            sig_pct = 0
        freq_str = parts[4].strip()
        freq_m = re.search(r"(\d+)", freq_str)
        freq_mhz = int(freq_m.group(1)) if freq_m else None
        rssi_dbm = _signal_pct_to_dbm(sig_pct)
        entry = {
            "ssid": ssid or "(hidden)",
            "bssid": bssid,
            "signal_pct": sig_pct,
            "rssi_dbm": rssi_dbm,
            "frequency_mhz": freq_mhz,
        }
        if active and not connected:
            connected = entry
        elif include_scan:
            nearby.append(entry)

    res: Dict[str, Any] = {
        "available": True,
        "enabled": True,
        "ssid": connected.get("ssid"),
        "bssid": connected.get("bssid"),
        "rssi_dbm": connected.get("rssi_dbm"),
        "signal_pct": connected.get("signal_pct"),
        "frequency_mhz": connected.get("frequency_mhz"),
    }
    if include_scan:
        nearby.sort(key=lambda x: x.get("signal_pct", 0), reverse=True)
        res["nearby"] = nearby[:12]
    return res


def get_volume_info() -> Dict[str, Any]:
    if shutil.which("pactl"):
        rc, out, _ = _run_cmd(["pactl", "get-sink-volume", "@DEFAULT_SINK@"])
        if rc == 0:
            m = re.search(r"(\d+)%", out)
            if m:
                return {"music": {"current": int(m.group(1)), "max": 100}}
    if shutil.which("amixer"):
        rc, out, _ = _run_cmd(["amixer", "get", "Master"])
        if rc == 0:
            m = re.search(r"\[(\d+)%\]", out)
            if m:
                return {"music": {"current": int(m.group(1)), "max": 100}}
    return {}


def set_volume(percent: int) -> Dict[str, Any]:
    pct = max(0, min(100, int(percent)))
    if shutil.which("pactl"):
        rc, _, err = _run_cmd(["pactl", "set-sink-volume", "@DEFAULT_SINK@", f"{pct}%"])
        return {"ok": rc == 0, "current": pct, "max": 100, "error": None if rc == 0 else err}
    if shutil.which("amixer"):
        rc, _, err = _run_cmd(["amixer", "set", "Master", f"{pct}%"])
        return {"ok": rc == 0, "current": pct, "max": 100, "error": None if rc == 0 else err}
    return {"ok": False, "error": "No Linux volume utility (pactl/amixer) found"}


def speak_tts(text: str) -> Dict[str, Any]:
    msg = (text or "").strip()[:500]
    if not msg:
        return {"ok": False, "error": "Missing 'text'"}
    if shutil.which("spd-say"):
        rc, _, err = _run_cmd(["spd-say", msg], timeout=5.0)
        return {"ok": rc == 0, "text": msg, "error": None if rc == 0 else err}
    if shutil.which("espeak"):
        rc, _, err = _run_cmd(["espeak", msg], timeout=5.0)
        return {"ok": rc == 0, "text": msg, "error": None if rc == 0 else err}
    if platform.system() == "Windows":
        ps = f"Add-Type -AssemblyName System.Speech; (New-Object System.Speech.Synthesis.SpeechSynthesizer).Speak('{msg.replace(chr(39), chr(39)*2)}')"
        rc, _, err = _run_cmd(["powershell", "-Command", ps], timeout=8.0)
        return {"ok": rc == 0, "text": msg, "error": None if rc == 0 else err}
    return {"ok": False, "error": "No TTS engine available on this host"}


def send_notification(title: str, body: str) -> Dict[str, Any]:
    t = (title or "PersonalServer").strip()[:80]
    b = (body or "").strip()[:300]
    if not b:
        return {"ok": False, "error": "Missing notification message"}
    if shutil.which("notify-send"):
        rc, _, err = _run_cmd(["notify-send", t, b], timeout=4.0)
        return {"ok": rc == 0, "title": t, "body": b, "error": None if rc == 0 else err}
    return {"ok": False, "error": "notify-send unavailable on this host"}


def get_mounts_and_thermals() -> Dict[str, Any]:
    mounts: List[Dict[str, Any]] = []
    if shutil.which("df"):
        rc, out, _ = _run_cmd(["df", "-BG", "-P", "--output=source,target,size,used,avail,pcent"])
        if rc == 0:
            for line in out.splitlines()[1:]:
                cols = line.split()
                if len(cols) >= 6 and (cols[1] == "/" or cols[1].startswith("/mnt/")):
                    mounts.append({
                        "device": cols[0],
                        "mount": cols[1],
                        "size": cols[2],
                        "used": cols[3],
                        "avail": cols[4],
                        "percent": cols[5],
                    })
    thermals: List[str] = []
    if shutil.which("sensors"):
        rc, out, _ = _run_cmd(["sensors"], timeout=4.0)
        if rc == 0:
            for line in out.splitlines():
                if "°C" in line or "temp" in line.lower() or "Tctl" in line or "edge:" in line:
                    thermals.append(line.strip())
    return {"mounts": mounts, "thermals": thermals[:10]}


def discover_desktop_controls() -> Dict[str, Any]:
    vols = get_volume_info()
    has_vol = bool(vols) or bool(shutil.which("pactl") or shutil.which("amixer"))
    has_tts = bool(shutil.which("spd-say") or shutil.which("espeak") or platform.system() == "Windows")
    has_notify = bool(shutil.which("notify-send"))
    has_wifi = bool(shutil.which("nmcli"))
    health = get_mounts_and_thermals()
    return {
        "desktop": True,
        "platform": f"{platform.system()} {platform.release()}",
        "volume": has_vol,
        "volumes": vols,
        "tts": has_tts,
        "notify": has_notify,
        "wifi": has_wifi,
        "wifi_info": get_wifi_info(False) if has_wifi else {},
        "mounts": health["mounts"],
        "thermals": health["thermals"],
        "vibrator": False,
        "torch": False,
        "tone": False,
        "gps": False,
    }


def run_desktop_action(action: str, params: Dict[str, Any]) -> Dict[str, Any]:
    act = (action or "").upper().replace("CTRL_", "")
    if act == "DISCOVER":
        return discover_desktop_controls()
    if act == "VOLUME_GET":
        return {"ok": True, "volumes": get_volume_info()}
    if act == "VOLUME_SET":
        pct = params.get("percent", params.get("level", 50))
        return set_volume(int(pct))
    if act in ("TTS", "TTS_SPEAK"):
        return speak_tts(str(params.get("text") or ""))
    if act == "NOTIFY":
        return send_notification(str(params.get("title") or "PersonalServer"), str(params.get("text") or params.get("body") or ""))
    if act in ("WIFI", "WIFI_INFO"):
        return get_wifi_info(bool(params.get("include_scan", False)))
    if act == "HEALTH":
        return {"ok": True, **get_mounts_and_thermals()}
    return {"ok": False, "error": f"Unsupported desktop control action: {act}"}
