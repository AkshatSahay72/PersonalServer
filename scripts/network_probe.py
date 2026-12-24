#!/usr/bin/env python3
"""
PersonalServer Public URL, Failover & Cloudflare Access Verification Probe
==========================================================================
Checks:
- https://akshatsahay.in/ (My-Portfolio)
- https://akshatsahay.in/exambuddy/ (ExamBuddy)
- https://server.akshatsahay.in/ (must enforce Cloudflare Access redirect, not bypass)
"""

import json
import urllib.error
import urllib.request
from datetime import datetime, timezone


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


OPENER = urllib.request.build_opener(NoRedirect)


def probe(url: str, timeout: float = 8.0) -> dict:
    req = urllib.request.Request(url, headers={"User-Agent": "PersonalServer-Probe/1.0"})
    try:
        with OPENER.open(req, timeout=timeout) as resp:
            return {
                "url": url,
                "status": resp.status,
                "upstream": resp.headers.get("X-PersonalServer-Upstream", ""),
                "location": resp.headers.get("Location", ""),
            }
    except urllib.error.HTTPError as e:
        return {
            "url": url,
            "status": e.code,
            "upstream": e.headers.get("X-PersonalServer-Upstream", "") if e.headers else "",
            "location": e.headers.get("Location", "") if e.headers else "",
        }
    except Exception as e:
        return {"url": url, "status": 0, "error": str(e)}


def main() -> int:
    portfolio = probe("https://akshatsahay.in/")
    exambuddy = probe("https://akshatsahay.in/exambuddy/")
    dashboard = probe("https://server.akshatsahay.in/")

    cf_access_enforced = dashboard.get("status") in (302, 303, 307, 401, 403) and (
        "cloudflareaccess" in dashboard.get("location", "").lower() or dashboard.get("status") in (401, 403)
    )
    report = {
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "portfolio": portfolio,
        "exambuddy": exambuddy,
        "dashboard": dashboard,
        "cloudflare_access_enforced": cf_access_enforced,
    }
    print(json.dumps(report, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
