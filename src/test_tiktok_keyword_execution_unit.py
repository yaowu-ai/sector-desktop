import json
import os
import sqlite3
import tempfile
from pathlib import Path
import stats
import unittest
from contextlib import ExitStack
from unittest.mock import MagicMock, patch

from core.runner import publication_exit_code
from platforms.tiktok import keyword as kw, runner
from platforms.tiktok.keyword_page import parse_video, search_path
from platforms.tiktok.runner import requested_tiktok_task


class KeywordExecutionTests(unittest.TestCase):
    def setUp(self):
        self.conn = sqlite3.connect(":memory:")
        self.addCleanup(self.conn.close)
        self.conn.execute("CREATE TABLE action_log(platform, account_id, action, status, detail, ts)")
        self.page = MagicMock()
        self.page.url = "https://www.tiktok.com/search/video?q=one"
        self.page.locator.return_value.count.return_value = 0
        self.page.get_by_text.return_value.first.is_visible.return_value = False
        self.page.get_by_role.return_value.first.is_visible.return_value = False
        self.profile = dict(id="g", name="test", account_ids=["a", "b"], enabled=True,
                            keywords=["one", "two", "three"], strategy="round_robin")
        self.cfg = {"platforms": {"tiktok": {"keyword_warmup": {
            "groups": [self.profile], "keywords_per_session": [2, 2],
            "videos_per_keyword": [1, 1], "duration_minutes": [1, 1],
            "like_probability": 0, "follows_per_session": [0, 0], "comment": {"enabled": False},
        }}}}
        self.plan = self.build("a")

    def build(self, account):
        return kw.build_keyword_plan({"id": account}, self.cfg, self.conn)

    def execute(self):
        return kw.run_keyword_warmup(self.page, self.plan, self.conn)

    def reasons(self):
        return [json.loads(r[0])["reason"] for r in self.conn.execute("SELECT detail FROM action_log")]

    def test_query_and_identity(self):
        self.assertEqual(search_path("https://www.tiktok.com/search/video?q=face+wash", "face wash"), "/search/video")
        for url in ["https://www.tiktok.com/search/video?q=old", "https://evil.com/search/video?q=one",
                    "https://www.tiktok.com/search/user?q=one", "https://www.tiktok.com/search/video?q=one&q=two"]:
            self.assertIsNone(search_path(url, "one"))
        self.assertEqual(parse_video("/@author/video/123?t=1"), ("author", "123"))
        for href in ["//evil.example/@a/video/123", "/@a/photo/123", "/@a/live", "/@a/video/123/more"]:
            self.assertIsNone(parse_video(href))

    def test_manual_and_scheduled_sessions_have_independent_history(self):
        provider, browser, driver = MagicMock(), MagicMock(), MagicMock()
        provider.is_open.return_value = False
        browser.contexts = [self.page.context]
        self.page.context.pages = [self.page]
        self.page.url = "https://www.tiktok.com/foryou"
        driver.chromium.connect_over_cdp.return_value = browser
        with ExitStack() as stack:
            stack.enter_context(patch.dict(os.environ, AM_TASK_TYPE="keyword",
                                          AM_KEYWORD_PROFILE=json.dumps(self.plan["profile"])))
            mocks = {key: stack.enter_context(patch.object(runner, key)) for key in (
                "provider_for_account", "bitbrowser_profile_id", "test_cdp_endpoint", "time",
                "start_sync_playwright", "ensure_tiktok_authenticated", "collect_profile_after_task",
                "run_tiktok_fyp", "session_log", "emit_browser_preview", "background_browser_enabled",
                "auto_close_profile_enabled")}
            mocks["provider_for_account"].return_value = provider
            mocks["time"].time.side_effect = [0.0, 3.0, 4.0, 7.0]
            mocks["start_sync_playwright"].return_value = (MagicMock(), driver)
            mocks["ensure_tiktok_authenticated"].return_value.state = runner.LoginState.LOGGED_IN
            mocks["background_browser_enabled"].return_value = False
            mocks["auto_close_profile_enabled"].return_value = True
            search = stack.enter_context(patch.object(kw, "search_videos", return_value=[]))
            result = runner.run_session({"id": "a"}, self.cfg, self.conn)
            with patch.dict(os.environ, AM_KEYWORD_PROFILE="{}"):
                scheduled = runner.run_session({"id": "b"}, self.cfg, self.conn, task_type="scheduler_keyword")
        self.assertEqual(scheduled["status"], "ok", scheduled["error"])
        rows = self.conn.execute("SELECT account_id,source,reason FROM keyword_runs ORDER BY account_id").fetchall()
        self.assertEqual(rows, [("a", "manual", "no_eligible_videos"), ("b", "scheduler", "no_eligible_videos")])
        self.assertNotEqual(result["task_run_id"], scheduled["task_run_id"])
        self.assertEqual(result["task_type"], "keyword")
        self.assertEqual(result["status"], "ok", result["error"])
        self.assertEqual([call.args[1] for call in search.call_args_list], ["one", "two"] * 2)
        mocks["run_tiktok_fyp"].assert_not_called()
        self.assertEqual(provider.close_session.call_count, 2)

    def test_empty_search_advances_only_own_cursor(self):
        with patch.object(kw, "search_videos", return_value=[]):
            self.assertEqual(self.execute()["end_reason"], "no_eligible_videos")
        self.assertEqual(self.reasons().count("no_results"), 2)
        self.assertEqual(self.build("a")["words"], ["three", "one"])
        self.assertEqual(self.build("b")["words"], ["one", "two"])

    def test_report_counts_distinct_tasks_and_keeps_skips_separate(self):
        with patch.object(kw, "search_videos", side_effect=[[("maker", "10")],
                [("maker", "10"), ("maker", "20")]]), \
                patch.object(kw, "watch_video", return_value="watched"), \
                patch.object(kw, "check_session"):
            self.assertEqual(self.execute()["videos"], 2)
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "actions.db"
            db = sqlite3.connect(path)
            self.conn.backup(db)
            db.close()
            with patch.object(stats, "LOG_DB", path):
                totals = stats.aggregate_keywords(account="a", group="g")[0]
                self.assertEqual((totals["tasks"], totals["videos"], totals["duplicates"]), (1, 2, 1))
                self.assertEqual(stats.aggregate_keywords(keyword="two")[0]["videos"], 1)
                self.assertFalse(stats.aggregate_keywords(account="b"))
                self.assertFalse(stats.aggregate_keywords(group="other"))
                self.assertFalse(stats.aggregate_keywords(keyword="missing"))

    def test_timeout_retries_once_and_does_not_consume_unsearched_words(self):
        with patch.object(kw, "search_videos", side_effect=TimeoutError) as search:
            result = self.execute()
        self.assertEqual(search.call_count, 4)
        self.assertEqual(result["status"], "error")
        self.assertEqual(self.build("a")["words"], ["one", "two"])

    def test_deadline_does_not_start_another_word(self):
        with patch.object(kw, "search_videos", side_effect=[[], kw.DeadlineReached]):
            self.assertEqual(self.execute()["end_reason"], "duration_limit")
        self.assertEqual(self.build("a")["words"], ["two", "three"])

    def test_session_interruption_stops_without_retry(self):
        with patch.object(kw, "search_videos", side_effect=kw.SessionInterrupted("captcha")) as search:
            result = self.execute()
        search.assert_called_once()
        self.assertEqual(result["end_reason"], "auth_interrupted")
        self.assertEqual(publication_exit_code([{**result, "task_type": "keyword"}]), 1)

    def test_no_interactions_on_mismatch_and_no_duplicate_attempt(self):
        with patch.object(kw, "search_videos", return_value=[("author", "123")]), \
                patch.object(kw, "watch_video", return_value="video_mismatch") as watch, \
                patch.object(kw, "_interact") as actions:
            self.assertEqual(self.execute()["videos"], 0)
        watch.assert_called_once()
        actions.assert_not_called()
        self.assertIn("duplicate", self.reasons())
        self.assertIn("video_mismatch", self.reasons())

    def test_queued_profile_must_match_confirmation(self):
        with patch.dict(os.environ, AM_TASK_TYPE="keyword", AM_KEYWORD_PROFILE=json.dumps(self.plan["profile"])):
            self.assertEqual(requested_tiktok_task(), "keyword")
            self.build("a")
            self.profile["keywords"].append("changed")
            with self.assertRaises(ValueError):
                self.build("a")


if __name__ == "__main__":
    unittest.main()
