import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

from config.ha.models import LeaderLease
from config.structured_logger import rotate_file_if_oversized
from controller.stores.base import atomic_save_json
from controller.stores.sqlite_store import get_journal_mode, sqlite_load_store


class TestM3AHygieneAndSqlite(unittest.TestCase):
    def test_01_bounded_log_rotation(self):
        with tempfile.TemporaryDirectory() as tmp:
            log_file = Path(tmp) / "node-api.log"
            log_file.write_bytes(b"x" * 1024)
            rotated = rotate_file_if_oversized(log_file, max_bytes=512, backup_count=3)
            self.assertTrue(rotated)
            self.assertFalse(log_file.exists())
            self.assertTrue((Path(tmp) / "node-api.log.1").exists())

    def test_02_sqlite_wal_dual_write_and_roundtrip(self):
        with tempfile.TemporaryDirectory() as tmp:
            data_dir = Path(tmp)
            target = data_dir / "nodes.json"
            backup = data_dir / "nodes.json.bak"
            payload = {"nodes": {"n1": {"status": "ONLINE"}}}
            atomic_save_json(target, backup, payload, bump_ha=False)

            db_path = data_dir / "personalserver.db"
            self.assertTrue(db_path.exists())
            self.assertEqual(get_journal_mode(db_path), "wal")
            loaded = sqlite_load_store(db_path, "nodes")
            self.assertEqual(loaded, payload)

    def test_03_ha_leader_lease_monotonic_immunity(self):
        lease = LeaderLease(term=5, leader_id="y31", leader_url="http://100.85.108.5:8000", ttl_sec=30.0)
        self.assertTrue(lease.is_valid())
        self.assertGreater(lease.time_remaining_sec(), 25.0)

        # Simulate wall-clock NTP jump forward by 1 hour: monotonic lease must remain valid
        with mock.patch("config.ha.models.time.time", return_value=time.time() + 3600.0):
            self.assertTrue(lease.is_valid())
            self.assertGreater(lease.time_remaining_sec(), 25.0)


if __name__ == "__main__":
    unittest.main()
