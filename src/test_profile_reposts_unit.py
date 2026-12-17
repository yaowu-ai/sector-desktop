import sqlite3
import unittest
from contextlib import nullcontext
from unittest.mock import MagicMock, patch

import profile_stats
from core import runtime


class ProfileRepostsTests(unittest.TestCase):
    def collect(self, states):
        page = MagicMock(url="https://www.tiktok.com/@owner")
        page.get_by_role.return_value.all.return_value = [MagicMock()]
        sequence = iter(states)
        last = states[-1]
        def observe(_):
            nonlocal last
            last = next(sequence, last)
            return last
        with patch.object(profile_stats, "read_reposts_dom", side_effect=observe):
            result = profile_stats.read_reposts(page, 1)
        return result, page

    def test_missing_tab_after_ready_profile_is_zero(self):
        result, page = self.collect([{"tab": False, "ready": True}])
        self.assertEqual(result["reposts"], 0)
        self.assertTrue(result["reposts_complete"])
        self.assertEqual(result["reposts_status"], "tab_absent")
        page.get_by_role.assert_not_called()

    def test_missing_tab_while_loading_is_unknown_not_zero(self):
        result, _ = self.collect([{"tab": False, "ready": False}])
        self.assertIsNone(result["reposts"])
        self.assertFalse(result["reposts_complete"])

    def test_lazy_loaded_cards_are_deduplicated_and_complete_only_with_end(self):
        result, page = self.collect([
            {"tab": True},
            {"tab": True, "selected": False, "ids": ["999"]},
            {"tab": True, "selected": True, "ids": ["101", "102"]},
            {"tab": True, "selected": True, "ids": ["102", "103"], "end": True},
        ])
        self.assertEqual(result["reposts"], 3)
        self.assertEqual(result["reposts_loaded"], 3)
        self.assertTrue(result["reposts_complete"])
        page.get_by_role.return_value.all.return_value[0].click.assert_called_once()

    def test_single_card_without_end_is_positive_evidence_not_total(self):
        result, _ = self.collect([
            {"tab": True}, {"tab": True, "selected": True, "ids": ["101"]},
        ])
        self.assertEqual(result["reposts_loaded"], 1)
        self.assertIsNone(result["reposts"])
        self.assertFalse(result["reposts_complete"])
        self.assertEqual(result["reposts_status"], "loaded_list_stable")

    def test_explicit_empty_tab_is_zero(self):
        result, _ = self.collect([
            {"tab": True}, {"tab": True, "selected": True, "ids": [], "empty": True},
        ])
        self.assertEqual(result["reposts"], 0)
        self.assertEqual(result["reposts_status"], "empty")

    def test_verification_or_read_failure_never_becomes_zero(self):
        result, _ = self.collect([{"tab": False, "ready": True, "blocked": True}])
        self.assertIsNone(result["reposts"])
        self.assertEqual(result["reposts_status"], "blocked")
        page = MagicMock(url="https://www.tiktok.com/@owner")
        with patch.object(profile_stats, "read_reposts_dom", side_effect=RuntimeError("disconnected")):
            result = profile_stats.read_reposts(page, 1)
        self.assertIsNone(result["reposts"])
        self.assertEqual(result["reposts_status"], "ui_unavailable")

    def test_profile_change_rejects_collection(self):
        page = MagicMock(url="https://www.tiktok.com/@owner")
        page.wait_for_timeout.side_effect = lambda _: setattr(page, "url", "https://www.tiktok.com/@other")
        with patch.object(profile_stats, "read_reposts_dom", return_value={"tab": False, "ready": True}):
            with self.assertRaises(profile_stats.ProfileIdentityMismatch):
                profile_stats.read_reposts(page, 1)

    def test_repost_fields_are_included_in_current_account_collection(self):
        page = MagicMock(url="https://www.tiktok.com/@owner")
        page.get_by_role.return_value.all.return_value = [MagicMock()]
        with patch.object(profile_stats, "open_current_account_profile", return_value=nullcontext((page, "owner"))), \
                patch.object(profile_stats, "read_stats", return_value={"followers": 7}), \
                patch.object(profile_stats, "read_reposts_dom", side_effect=[
                    {"tab": True}, {"tab": True, "selected": True, "ids": ["101"], "end": True},
                ]), \
                patch.object(profile_stats, "read_liked", return_value={"liked": 2}), \
                patch.object(profile_stats, "read_activity", return_value={}), \
                patch.object(profile_stats, "logged_in_handle", return_value="owner"):
            result = profile_stats.collect_current_account(MagicMock(), 1)
        self.assertEqual(result["reposts"], 1)
        self.assertEqual(result["reposts_loaded"], 1)
        self.assertEqual(result["followers"], 7)
        self.assertEqual(result["liked"], 2)

    def test_disappearing_tab_after_positive_evidence_never_overwrites_to_zero(self):
        result, _ = self.collect([
            {"tab": True}, {"tab": True, "selected": True, "ids": ["101"]},
            {"tab": False, "ready": True},
        ])
        self.assertEqual(result["reposts_loaded"], 1)
        self.assertIsNone(result["reposts"])
        self.assertEqual(result["reposts_status"], "tab_disappeared")


class RepostSnapshotStorageTests(unittest.TestCase):
    def test_snapshot_stores_partial_evidence_and_preserves_unknown_total(self):
        conn = sqlite3.connect(":memory:")
        try:
            runtime.initialize_db_schema(conn)
            runtime.save_profile_snapshot(conn, {
                "account_id": "owner", "status": "success", "reposts": None,
                "reposts_loaded": 20, "reposts_complete": False, "reposts_status": "loaded_list_stable",
            })
            self.assertEqual(conn.execute(
                "SELECT reposts,reposts_loaded,reposts_complete,reposts_status FROM profile_stats_snapshots"
            ).fetchone(), (None, 20, 0, "loaded_list_stable"))
        finally:
            conn.close()

    def test_migration_preserves_old_rows_as_uncollected(self):
        conn = sqlite3.connect(":memory:")
        try:
            runtime.initialize_db_schema(conn)
            runtime.save_profile_snapshot(conn, {"account_id": "owner", "status": "success", "followers": 7})
            for name in ["reposts", "reposts_loaded", "reposts_complete", "reposts_status"]:
                conn.execute(f"ALTER TABLE profile_stats_snapshots DROP COLUMN {name}")
            runtime.initialize_db_schema(conn)
            self.assertEqual(conn.execute(
                "SELECT followers,reposts,reposts_loaded,reposts_complete,reposts_status FROM profile_stats_snapshots"
            ).fetchone(), (7, None, None, None, None))
        finally:
            conn.close()


if __name__ == "__main__":
    unittest.main()
