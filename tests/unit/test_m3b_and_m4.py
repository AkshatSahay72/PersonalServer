import tempfile
import unittest
from pathlib import Path
from unittest import mock

from config import maintenance_manager
from controller.stores.base import atomic_save_json
from controller.stores.sqlite_store import sqlite_load_store


class TestM3BAndM4(unittest.TestCase):
    def test_01_m3b_maintenance_cycle_and_benchmark(self):
        with tempfile.TemporaryDirectory() as tmp:
            logs_dir = Path(tmp) / "logs"
            rt_dir = Path(tmp) / "runtime"
            with mock.patch.object(maintenance_manager, "LOGS_DIR", logs_dir), \
                 mock.patch.object(maintenance_manager, "RUNTIME_DIR", rt_dir), \
                 mock.patch.object(maintenance_manager, "MAINT_LOG", logs_dir / "maintenance.log"), \
                 mock.patch.object(maintenance_manager, "ERROR_LOG", logs_dir / "error.log"), \
                 mock.patch.object(maintenance_manager, "BENCHMARK_FILE", rt_dir / "benchmark.json"):
                res = maintenance_manager.run_maintenance_cycle(node_id="test-node")
                self.assertTrue(res["success"])
                self.assertIn("assigned_role", res["benchmark"])
                status = maintenance_manager.get_maintenance_status()
                self.assertGreaterEqual(len(status["maintenance_logs"]), 3)
                self.assertEqual(len(status["schedule"]), 3)

    def test_02_m4_apps_store_sqlite_wal_atomic(self):
        with tempfile.TemporaryDirectory() as tmp:
            data_dir = Path(tmp)
            apps_f = data_dir / "apps.json"
            bak_f = data_dir / "apps.json.bak"
            payload = {"apps": {"demo": {"status": "RUNNING", "active_deployment_id": "dep-1"}}}
            atomic_save_json(apps_f, bak_f, payload, bump_ha=False)
            loaded = sqlite_load_store(data_dir / "personalserver.db", "apps")
            self.assertEqual(loaded["apps"]["demo"]["active_deployment_id"], "dep-1")


if __name__ == "__main__":
    unittest.main()
