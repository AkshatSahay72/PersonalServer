import http.server
import json
import tempfile
import threading
import unittest
import urllib.request
from pathlib import Path
from unittest import mock

from common import domain_routes


class TestM6DomainRoutes(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.routes_file = Path(self.tmp.name) / "domain_routes.json"
        self.cf_file = Path(self.tmp.name) / "cloudflare_api.json"
        self.p1 = mock.patch.object(domain_routes, "get_routes_file", return_value=self.routes_file)
        self.p2 = mock.patch.object(domain_routes, "CF_SECRETS_FILE", self.cf_file)
        self.p1.start()
        self.p2.start()

    def tearDown(self):
        self.p1.stop()
        self.p2.stop()
        self.tmp.cleanup()

    def test_01_reserved_routes_rejected(self):
        ok, res = domain_routes.create_domain_route({"mode": "subdomain", "subdomain": "server", "target_port": 3000})
        self.assertFalse(ok)
        self.assertIn("reserved", res["error"].lower())

        ok2, res2 = domain_routes.create_domain_route({"mode": "path", "path": "/share", "target_port": 3000})
        self.assertFalse(ok2)
        self.assertIn("reserved", res2["error"].lower())

    def test_02_create_match_toggle_delete_routes(self):
        ok, r1 = domain_routes.create_domain_route({
            "mode": "subdomain",
            "subdomain": "hello",
            "target_type": "node_port",
            "target_node": "local",
            "target_port": 4001,
        })
        self.assertTrue(ok, r1)
        self.assertEqual(r1["route"]["host"], "hello.akshatsahay.in")

        ok2, r2 = domain_routes.create_domain_route({
            "mode": "path",
            "path": "/hello",
            "target_type": "node_port",
            "target_node": "local",
            "target_port": 4002,
        })
        self.assertTrue(ok2, r2)

        matched_sub, rem_sub = domain_routes.match_custom_domain_route("hello.akshatsahay.in:8088", "/status")
        self.assertIsNotNone(matched_sub)
        self.assertEqual(matched_sub["target_port"], 4001)
        self.assertEqual(rem_sub, "/status")

        matched_path, rem_path = domain_routes.match_custom_domain_route("akshatsahay.in", "/hello/world")
        self.assertIsNotNone(matched_path)
        self.assertEqual(matched_path["target_port"], 4002)
        self.assertEqual(rem_path, "/world")

        # Toggle off -> should no longer match
        ok_t, tog = domain_routes.toggle_domain_route(r1["route"]["route_id"])
        self.assertTrue(ok_t)
        self.assertFalse(tog["route"]["enabled"])
        m_off, _ = domain_routes.match_custom_domain_route("hello.akshatsahay.in", "/")
        self.assertIsNone(m_off)

        # Delete
        ok_d, _ = domain_routes.delete_domain_route(r2["route"]["route_id"])
        self.assertTrue(ok_d)
        self.assertEqual(len(domain_routes.load_domain_routes()), 1)

    def test_03_router_proxies_custom_subdomain_and_path(self):
        class UpstreamHandler(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                body = f"UPSTREAM:{self.path}".encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "text/plain")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
            def log_message(self, *args):
                pass

        up = http.server.ThreadingHTTPServer(("127.0.0.1", 0), UpstreamHandler)
        up_port = up.server_address[1]
        threading.Thread(target=up.serve_forever, daemon=True).start()

        domain_routes.create_domain_route({
            "mode": "subdomain",
            "subdomain": "demo",
            "target_type": "node_port",
            "target_node": "local",
            "target_port": up_port,
        })
        domain_routes.create_domain_route({
            "mode": "path",
            "path": "/hello",
            "target_type": "node_port",
            "target_node": "local",
            "target_port": up_port,
        })

        from router.app_router import RouterHTTPHandler
        gw = http.server.ThreadingHTTPServer(("127.0.0.1", 0), RouterHTTPHandler)
        gw_port = gw.server_address[1]
        threading.Thread(target=gw.serve_forever, daemon=True).start()
        try:
            req1 = urllib.request.Request(f"http://127.0.0.1:{gw_port}/ping", headers={"Host": "demo.akshatsahay.in"})
            with urllib.request.urlopen(req1, timeout=5) as resp1:
                self.assertEqual(resp1.read().decode(), "UPSTREAM:/ping")

            req2 = urllib.request.Request(f"http://127.0.0.1:{gw_port}/hello/test", headers={"Host": "akshatsahay.in"})
            with urllib.request.urlopen(req2, timeout=5) as resp2:
                self.assertEqual(resp2.read().decode(), "UPSTREAM:/test")
        finally:
            gw.shutdown()
            gw.server_close()
            up.shutdown()
            up.server_close()


if __name__ == "__main__":
    unittest.main()
