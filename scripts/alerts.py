#!/usr/bin/env python3
"""
PersonalServer Alert Dispatcher (ntfy or Telegram) with Cooldown Deduplication
==============================================================================
Reads config/alerts.json (kept out of Git if containing secrets):
{
  "enabled": true,
  "channel": "ntfy",          // or "telegram"
  "ntfy_url": "https://ntfy.sh/your-private-topic",
  "telegram_bot_token": "",
  "telegram_chat_id": "",
  "cooldown_sec": 1800
}
"""

import argparse
import json
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
CONFIG_FILE = REPO_ROOT / "config" / "alerts.json"
STATE_FILE = REPO_ROOT / "runtime" / "alerts_state.json"


def load_json(path: Path, default: dict) -> dict:
    if not path.exists():
        return default
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return default


def send_alert(key: str, title: str, message: str, force: bool = False) -> dict:
    cfg = load_json(CONFIG_FILE, {"enabled": False})
    if not cfg.get("enabled"):
        return {"sent": False, "reason": "alerts_disabled"}

    cooldown = int(cfg.get("cooldown_sec", 1800))
    state = load_json(STATE_FILE, {})
    now = time.time()
    last_sent = float(state.get(key, 0.0))
    if not force and (now - last_sent) < cooldown:
        return {"sent": False, "reason": "cooldown_suppressed", "retry_after_sec": int(cooldown - (now - last_sent))}

    channel = str(cfg.get("channel") or "").lower()
    if channel == "ntfy":
        url = str(cfg.get("ntfy_url") or "").strip()
        if not url:
            return {"sent": False, "reason": "missing_ntfy_url"}
        req = urllib.request.Request(
            url,
            data=f"{title}\n{message}".encode("utf-8"),
            headers={"Title": title, "User-Agent": "PersonalServer-Alerts/1.0"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=8) as resp:
            ok = 200 <= resp.status < 300
    elif channel == "telegram":
        token = str(cfg.get("telegram_bot_token") or "").strip()
        chat_id = str(cfg.get("telegram_chat_id") or "").strip()
        if not token or not chat_id:
            return {"sent": False, "reason": "missing_telegram_config"}
        api = f"https://api.telegram.org/bot{token}/sendMessage"
        payload = urllib.parse.urlencode({"chat_id": chat_id, "text": f"[{title}]\n{message}"}).encode("utf-8")
        req = urllib.request.Request(api, data=payload, method="POST")
        with urllib.request.urlopen(req, timeout=8) as resp:
            ok = 200 <= resp.status < 300
    else:
        return {"sent": False, "reason": f"unknown_channel:{channel}"}

    if ok:
        state[key] = now
        STATE_FILE.parent.mkdir(parents=True, exist_ok=True)
        STATE_FILE.write_text(json.dumps(state, indent=2) + "\n", encoding="utf-8")
    return {"sent": ok, "channel": channel, "key": key}


def main() -> int:
    ap = argparse.ArgumentParser(description="Send deduplicated PersonalServer alert")
    ap.add_argument("key")
    ap.add_argument("title")
    ap.add_argument("message")
    ap.add_argument("--force", action="store_true")
    args = ap.parse_args()
    print(json.dumps(send_alert(args.key, args.title, args.message, force=args.force), indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
