import sqlite3
import unittest

from core import runtime


class RepostPersistenceTests(unittest.TestCase):
    def setUp(self):
        self.conn = sqlite3.connect(":memory:")
        runtime.initialize_db_schema(self.conn)
        self.addCleanup(self.conn.close)

    def record(self, **overrides):
        row = {
            "session_id": "session", "video_index": 1, "video_id": "101",
            "video_url": "https://www.tiktok.com/@author/video/101",
            "capture_status": "ok", "reposted": False,
        }
        row.update(overrides)
        return runtime.record_fyp_video_view(self.conn, "tiktok", "acc", row)

    def test_schema_and_record_store_repost_flag(self):
        self.assertIn("reposted", runtime.table_columns(self.conn, "fyp_video_views"))
        self.record(reposted=True)
        self.assertEqual(
            self.conn.execute("SELECT reposted FROM fyp_video_views").fetchone()[0], 1,
        )

    def test_interaction_update_sets_repost_without_changing_other_flags(self):
        self.record(liked=True)
        self.assertTrue(runtime.update_fyp_video_interactions(
            self.conn, "tiktok", "acc", "session", 1, reposted=True,
        ))
        self.assertEqual(
            self.conn.execute(
                "SELECT liked,followed,commented,reposted FROM fyp_video_views"
            ).fetchone(),
            (1, 0, 0, 1),
        )

    def test_duplicate_merge_never_erases_successful_repost(self):
        self.record(reposted=True)
        self.record(reposted=False, video_index=2)
        self.assertEqual(
            self.conn.execute("SELECT COUNT(*),MAX(reposted) FROM fyp_video_views").fetchone(),
            (1, 1),
        )

    def test_legacy_table_gains_reposted_column(self):
        conn = sqlite3.connect(":memory:")
        try:
            conn.execute("""CREATE TABLE fyp_video_views (
                id INTEGER PRIMARY KEY AUTOINCREMENT, platform TEXT NOT NULL,
                account_id TEXT NOT NULL, session_id TEXT NOT NULL,
                video_index INTEGER NOT NULL, video_id TEXT, video_url TEXT,
                author_handle TEXT, author_name TEXT, title TEXT, description TEXT,
                watch_seconds REAL, liked INTEGER DEFAULT 0, followed INTEGER DEFAULT 0,
                commented INTEGER DEFAULT 0, capture_status TEXT NOT NULL,
                capture_error TEXT, raw_source TEXT, collected_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                UNIQUE(platform,account_id,session_id,video_index))""")
            runtime.initialize_db_schema(conn)
            self.assertIn("reposted", runtime.table_columns(conn, "fyp_video_views"))
        finally:
            conn.close()


if __name__ == "__main__":
    unittest.main()
