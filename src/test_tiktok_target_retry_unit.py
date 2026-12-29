"""Target-only retry, diagnostics and completion-watermark regression tests."""
import sqlite3
import tempfile
import unittest
from contextlib import ExitStack
from unittest.mock import MagicMock, patch
from pathlib import Path

from core import runtime
from platforms.tiktok import engagement, target, target_page
from test_tiktok_target_like_persistence_unit import TargetVideoPage


class TargetRetryTests(unittest.TestCase):
    def setUp(self):
        self.conn = sqlite3.connect(":memory:")
        runtime.initialize_db_schema(self.conn)
        self.addCleanup(self.conn.close)
        self.stack = ExitStack()
        self.addCleanup(self.stack.close)
        for name in ("human_pause", "session_log"):
            self.stack.enter_context(patch.object(target, name))
        self.stack.enter_context(patch.object(target, "navigate_target_page", return_value=(True, "ok")))
        self.stack.enter_context(patch.object(target, "load_comment_file", return_value=["hello"]))
        self.stack.enter_context(patch.object(target, "fetch_recent_videos", return_value=["103", "102", "101"]))
        self.config = {"target_accounts": {
            "enabled": True, "participants": ["acc"], "handles": ["brand"],
            "first_run_latest_n": 1, "max_videos_per_run": 3,
            "like_probability": 1, "comment_probability": 1,
        }}

    def run_target(self):
        return target.run_target_engagement(MagicMock(), {"id": "acc"}, self.config, self.conn)

    def test_unknown_like_does_not_advance_watermark_and_remains_retryable(self):
        with patch.object(target, "engage_target_video", return_value={
            "opened": True, "liked": False, "like_attempted": False,
            "like_reason": "state_unknown", "commented": True, "comment_attempted": True,
        }):
            self.run_target()
        self.assertIsNone(runtime.get_target_watermark(self.conn, "tiktok", "acc", "brand"))
        # The failed first-run video remains selected even after it leaves the latest grid.
        target.fetch_recent_videos.return_value = ["999", "998"]
        with patch.object(target, "engage_target_video", return_value={
            "opened": True, "liked": True, "like_attempted": True,
            "like_reason": "liked", "commented": False, "comment_attempted": False,
            "comment_status": "success",
        }) as engage:
            self.run_target()
        self.assertEqual(engage.call_args_list[0].args[2], "103")
        self.assertEqual(engage.call_args_list[0].kwargs["progress"]["comment_status"], "success")

    def test_partial_like_success_is_retained_until_comment_retry_succeeds(self):
        with patch.object(target, "engage_target_video", return_value={
            "opened": True, "liked": True, "like_attempted": True, "like_reason": "liked",
            "commented": False, "comment_attempted": True, "comment_status": "failed",
        }):
            self.run_target()
        self.assertIsNone(runtime.get_target_watermark(self.conn, "tiktok", "acc", "brand"))
        with patch.object(target, "engage_target_video", return_value={
            "opened": True, "liked": False, "like_attempted": False, "like_reason": "already_liked",
            "like_status": "success", "commented": True, "comment_attempted": True,
        }) as engage:
            self.run_target()
        self.assertEqual(engage.call_args.kwargs["progress"]["like_status"], "success")
        self.assertEqual(self.conn.execute(
            "SELECT video_id,liked,commented FROM target_engagements"
        ).fetchall(), [("103", 1, 1)])

    def test_normal_probability_skip_is_a_completed_decision(self):
        with patch.object(target, "engage_target_video", return_value={
            "opened": True, "liked": False, "like_attempted": False, "like_reason": "not_attempted",
            "commented": False, "comment_attempted": False,
        }):
            self.run_target()
        self.assertEqual(runtime.get_target_watermark(self.conn, "tiktok", "acc", "brand"), 103)

    def test_action_failure_stops_newer_videos_from_advancing_completion(self):
        runtime.record_target_engagement(self.conn, "tiktok", "acc", "brand", "100", True, True)
        with patch.object(target, "engage_target_video", return_value={
            "opened": True, "liked": False, "like_attempted": False, "like_reason": "state_unknown",
            "commented": True, "comment_attempted": True,
        }) as engage:
            self.run_target()
        engage.assert_called_once()
        self.assertEqual(engage.call_args.args[2], "101")
        self.assertEqual(runtime.get_target_watermark(self.conn, "tiktok", "acc", "brand"), 100)

    def test_follow_failure_prevents_completion_but_other_handles_continue(self):
        self.config["target_accounts"].update(handles=["brand", "other"], follow=True, follow_probability=1)
        with patch.object(target, "follow_target_profile", side_effect=["unknown", "already"]), \
                patch.object(target, "engage_target_video", return_value={
                    "opened": True, "liked": True, "like_attempted": True, "like_reason": "liked",
                    "commented": True, "comment_attempted": True,
                }):
            result = self.run_target()
        self.assertIsNone(runtime.get_target_watermark(self.conn, "tiktok", "acc", "brand"))
        self.assertEqual(runtime.get_target_watermark(self.conn, "tiktok", "acc", "other"), 103)
        self.assertEqual(result["outcome"], "partial_failed")

    def test_explicit_legacy_failure_can_retry_without_resetting_history(self):
        runtime.record_target_engagement(self.conn, "tiktok", "acc", "brand", "103", False, True)
        runtime.log_action(self.conn, "tiktok", "acc", "target_engage", "fail", "brand/103 like=False comment=True")
        with patch.object(target, "engage_target_video", return_value={
            "opened": True, "liked": True, "like_attempted": True, "like_reason": "liked",
            "commented": False, "comment_attempted": False, "comment_status": "success",
        }) as engage:
            self.run_target()
        engage.assert_called_once()
        self.assertEqual(engage.call_args.args[2], "103")
        self.assertEqual(engage.call_args.kwargs["progress"]["comment_status"], "success")
        self.assertEqual(self.conn.execute("SELECT liked,commented FROM target_engagements").fetchall(), [(1, 1)])

    def test_legacy_false_flags_alone_do_not_trigger_mass_reprocessing(self):
        runtime.record_target_engagement(self.conn, "tiktok", "acc", "brand", "103", False, False)
        with patch.object(target, "engage_target_video") as engage:
            self.run_target()
        engage.assert_not_called()

    def test_real_comment_success_is_saved_and_not_repeated_on_next_run(self):
        page = TargetVideoPage()
        page.url = "https://www.tiktok.com/@brand/video/103"
        attempts = []
        def like(*args, **kwargs):
            attempts.append(1)
            if len(attempts) == 1:
                return False, "state_unknown", False
            page.like.receive_click()
            return True, "liked", True
        with patch.object(engagement, "_open_target_video", return_value=(True, "ok")), \
                patch.object(engagement, "human_pause"), patch.object(engagement.time, "sleep"), \
                patch.object(engagement, "_like_target_video", side_effect=like), \
                patch.object(engagement, "target_like_button", return_value=page.like), \
                patch.object(engagement, "unique_visible", side_effect=[None, None, page.editor, page.post]):
            target.run_target_engagement(page, {"id": "acc"}, self.config, self.conn)
            self.assertIsNone(runtime.get_target_watermark(self.conn, "tiktok", "acc", "brand"))
            self.assertEqual(runtime.get_target_progress(self.conn, "tiktok", "acc", "brand", "103")["comment_status"], "success")
            target.run_target_engagement(page, {"id": "acc"}, self.config, self.conn)
        self.assertEqual(page.comments, ["hello"])
        self.assertEqual(page.events.count(("click", "like")), 1)
        self.assertEqual(runtime.get_target_watermark(self.conn, "tiktok", "acc", "brand"), 103)
        self.assertEqual(self.conn.execute("SELECT liked,commented FROM target_engagements").fetchall(), [(1, 1)])

    def test_unconfirmed_comment_is_retried_on_next_run_and_completes(self):
        page = TargetVideoPage()
        page.url = "https://www.tiktok.com/@brand/video/103"
        def like(*args, **kwargs):
            page.like.receive_click()
            return True, "liked", True
        def submit_with_first_ack_lost(**kwargs):
            saved = runtime.get_target_progress(self.conn, "tiktok", "acc", "brand", "103")
            self.assertEqual(saved["comment_status"], "unknown")
            page.post.receive_click()
            if len(page.comments) == 1:
                raise TimeoutError("submission acknowledgement lost")
        with patch.object(engagement, "_open_target_video", return_value=(True, "ok")), \
                patch.object(engagement, "human_pause"), patch.object(engagement.time, "sleep"), \
                patch.object(engagement, "_like_target_video", side_effect=like), \
                patch.object(engagement, "target_like_button", return_value=page.like), \
                patch.object(engagement, "unique_visible", side_effect=[None, None, page.editor, page.post] * 2), \
                patch.object(page.post, "click", side_effect=submit_with_first_ack_lost) as post:
            target.run_target_engagement(page, {"id": "acc"}, self.config, self.conn)
            self.assertEqual(runtime.get_target_progress(
                self.conn, "tiktok", "acc", "brand", "103"
            )["comment_status"], "unknown")
            self.assertIsNone(runtime.get_target_watermark(self.conn, "tiktok", "acc", "brand"))
            target.run_target_engagement(page, {"id": "acc"}, self.config, self.conn)
        self.assertEqual(post.call_count, 2)
        self.assertEqual(page.comments, ["hello", "hello"])
        self.assertEqual(page.events.count(("click", "like")), 1)
        self.assertEqual(runtime.get_target_watermark(self.conn, "tiktok", "acc", "brand"), 103)
        self.assertEqual(runtime.get_target_retry_videos(self.conn, "tiktok", "acc", "brand"), [])

    def test_newer_success_log_prevents_recovering_old_legacy_failure(self):
        runtime.record_target_engagement(self.conn, "tiktok", "acc", "brand", "103", False, True)
        runtime.log_action(self.conn, "tiktok", "acc", "target_engage", "fail", "brand/103 like=False comment=True")
        runtime.log_action(self.conn, "tiktok", "acc", "target_engage", "ok", "brand/103 like=True comment=True")
        self.assertEqual(runtime.get_target_retry_videos(self.conn, "tiktok", "acc", "brand"), [])

    def test_newer_completed_record_prevents_recovering_stale_failure_log(self):
        runtime.log_action(self.conn, "tiktok", "acc", "target_engage", "fail", "brand/103 like=False comment=False")
        # This test requires a strictly older failure, even on coarse Windows clocks.
        self.conn.execute("UPDATE action_log SET ts='2020-01-01T00:00:00' WHERE id=last_insert_rowid()")
        runtime.record_target_engagement(self.conn, "tiktok", "acc", "brand", "103", True, True)
        self.assertEqual(runtime.get_target_retry_videos(self.conn, "tiktok", "acc", "brand"), [])

    def test_legacy_recovery_is_scoped_to_account_and_target(self):
        runtime.record_target_engagement(self.conn, "tiktok", "other", "brand", "103", False, False)
        runtime.log_action(self.conn, "tiktok", "other", "target_engage", "fail", "brand/103 like=False comment=False")
        self.assertEqual(runtime.get_target_retry_videos(self.conn, "tiktok", "acc", "brand"), [])
        self.assertEqual(runtime.get_target_retry_videos(self.conn, "tiktok", "other", "brand2"), [])


class TargetProgressStorageTests(unittest.TestCase):
    def test_other_platform_completed_write_keeps_original_replacement_behavior(self):
        conn = sqlite3.connect(":memory:")
        try:
            runtime.initialize_db_schema(conn)
            runtime.record_target_engagement(conn, "instagram", "ig", "brand", "100", True, True)
            runtime.record_target_engagement(conn, "instagram", "ig", "brand", "100", False, False)
            self.assertEqual(conn.execute("SELECT liked,commented FROM target_engagements").fetchall(), [(0, 0)])
        finally:
            conn.close()

    def test_completed_write_supports_legacy_primary_key_after_platform_upgrade(self):
        conn = sqlite3.connect(":memory:")
        try:
            conn.execute("CREATE TABLE target_engagements (our_account TEXT,handle TEXT,video_id TEXT,"
                         "liked INTEGER,commented INTEGER,ts TEXT,PRIMARY KEY(our_account,handle,video_id))")
            conn.execute("INSERT INTO target_engagements VALUES ('acc','brand','100',1,1,'old')")
            runtime.initialize_db_schema(conn)
            runtime.record_target_engagement(conn, "tiktok", "acc", "brand", "100", False, False)
            self.assertEqual(conn.execute("SELECT platform,liked,commented FROM target_engagements").fetchall(), [("tiktok", 1, 1)])
        finally:
            conn.close()

    def test_progress_survives_reopening_database_without_becoming_watermark(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "progress.db"
            conn = sqlite3.connect(path)
            runtime.initialize_db_schema(conn)
            runtime.save_target_progress(conn, "tiktok", "acc", "brand", "103", {
                "like_status": "success", "liked": True, "comment_status": "unknown",
            })
            conn.close()
            conn = sqlite3.connect(path)
            try:
                runtime.initialize_db_schema(conn)
                saved = runtime.get_target_progress(conn, "tiktok", "acc", "brand", "103")
                self.assertEqual(saved["like_status"], "success")
                self.assertEqual(saved["comment_status"], "unknown")
                self.assertIsNone(runtime.get_target_watermark(conn, "tiktok", "acc", "brand"))
                self.assertEqual(runtime.get_target_retry_videos(conn, "tiktok", "acc", "brand"), ["103"])
            finally:
                conn.close()

    def test_additive_schema_keeps_existing_completed_records(self):
        conn = sqlite3.connect(":memory:")
        try:
            runtime.initialize_db_schema(conn)
            runtime.record_target_engagement(conn, "tiktok", "acc", "brand", "100", True, True)
            conn.execute("DROP TABLE target_video_progress")
            runtime.initialize_db_schema(conn)
            self.assertEqual(conn.execute("SELECT video_id,liked,commented FROM target_engagements").fetchall(), [("100", 1, 1)])
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM target_video_progress").fetchone()[0], 0)
            runtime.record_target_engagement(conn, "tiktok", "acc", "brand", "100", False, False)
            self.assertEqual(conn.execute("SELECT liked,commented FROM target_engagements").fetchall(), [(1, 1)])
        finally:
            conn.close()


class TargetActionRetryTests(unittest.TestCase):
    def run_video(self, progress, comment_prob=1):
        page = MagicMock()
        page.url = "https://www.tiktok.com/@brand/video/103"
        with patch.object(engagement, "_open_target_video", return_value=(True, "ok")), \
                patch.object(engagement, "human_pause"), patch.object(engagement.time, "sleep"), \
                patch.object(engagement, "_like_target_video", return_value=(True, "liked", True)) as like, \
                patch.object(engagement, "_comment_on_video_page", return_value=True) as comment, \
                patch.object(engagement, "target_like_button", return_value=MagicMock()), \
                patch.object(engagement, "toggle_state", return_value=True):
            result = engagement.engage_target_video(page, "brand", "103", ["hello"], 1, comment_prob, progress=progress)
        return result, like, comment

    def test_confirmed_comment_is_not_submitted_again_during_like_retry(self):
        result, like, comment = self.run_video({"comment_status": "success", "commented": True})
        like.assert_called_once()
        comment.assert_not_called()
        self.assertEqual(result["comment_status"], "success")

    def test_confirmed_like_is_not_toggled_during_comment_retry(self):
        result, like, comment = self.run_video({"like_status": "success", "liked": True})
        like.assert_not_called()
        comment.assert_called_once()
        self.assertEqual(result["like_status"], "success")

    def test_uncertain_comment_is_retried_without_rerolling_probability(self):
        with patch.object(engagement.random, "random", return_value=0.99):
            result, _, comment = self.run_video({"comment_status": "unknown"}, comment_prob=0.2)
        comment.assert_called_once()
        self.assertTrue(result["comment_attempted"])
        self.assertTrue(result["commented"])
        self.assertEqual(result["comment_status"], "success")

    def test_disabling_comments_does_not_resubmit_an_uncertain_comment(self):
        result, _, comment = self.run_video({"comment_status": "unknown"}, comment_prob=0)
        comment.assert_not_called()
        self.assertEqual(result["comment_status"], "skipped_by_probability")

    def test_previous_probability_skip_is_not_rerolled_during_other_action_retry(self):
        result, like, comment = self.run_video({"like_status": "skipped_by_probability", "comment_status": "failed"})
        like.assert_not_called()
        comment.assert_called_once()
        self.assertEqual(result["like_status"], "skipped_by_probability")

    def test_navigation_has_no_third_attempt_and_verification_is_not_retried(self):
        page = MagicMock()
        page.url = "https://www.tiktok.com/foryou"
        for reason, calls in (("navigation_failed", 2), ("verification_required", 1)):
            with self.subTest(reason=reason), \
                    patch.object(engagement, "navigate_target_page", return_value=(False, reason)) as navigate:
                self.assertEqual(engagement._open_target_video(page, "brand", "103"), (False, reason))
                self.assertEqual(navigate.call_count, calls)

    def test_navigation_retries_once_then_recovers(self):
        page = MagicMock()
        page.url = "https://www.tiktok.com/foryou"
        with patch.object(engagement, "navigate_target_page", side_effect=[
            (False, "navigation_failed"), (True, "ok"),
        ]) as navigate:
            self.assertEqual(engagement._open_target_video(page, "brand", "103"), (True, "ok"))
        self.assertEqual(navigate.call_count, 2)

    def test_late_navigation_is_rechecked_without_another_goto(self):
        page = MagicMock()
        page.url = "https://www.tiktok.com/foryou"
        with patch.object(engagement, "navigate_target_page", return_value=(False, "navigation_failed")) as navigate, \
                patch.object(engagement, "target_page_state", return_value=(True, "ok")):
            self.assertEqual(engagement._open_target_video(page, "brand", "103"), (True, "ok"))
        navigate.assert_called_once()

    def test_follow_unknown_includes_actual_control_attributes(self):
        page, control = MagicMock(), MagicMock()
        page.url = "https://www.tiktok.com/@brand"
        control.evaluate.return_value = {
            "pressed": None, "label": "", "text": "", "marker": "follow-button",
            "fills": [], "heart_fills": [],
        }
        diagnostics = {}
        with patch.object(engagement, "profile_follow_button", return_value=control):
            self.assertEqual(engagement.follow_target_profile(page, "brand", diagnostics=diagnostics), "unknown")
        self.assertEqual(diagnostics["phase"], "button_prepare")
        control.click.assert_not_called()
        self.assertEqual(diagnostics["control"]["data-e2e"], "follow-button")
        self.assertEqual(diagnostics["control"]["url"], page.url)

    def test_unknown_like_has_control_attributes_in_diagnostics(self):
        page, control = MagicMock(), MagicMock()
        page.url = "https://www.tiktok.com/@brand/video/103"
        control.element_handle.return_value = control
        control.evaluate.return_value = {
            "pressed": None, "label": "Like", "text": "5", "marker": "like-icon",
            "fills": ["color(display-p3 1 0 0.2)"], "heart_fills": ["color(display-p3 1 0 0.2)"],
        }
        diagnostics = {}
        with patch.object(engagement, "target_like_button", return_value=control):
            result = engagement._like_target_video(page, MagicMock(), diagnostics=diagnostics)
        self.assertEqual(result, (False, "state_unknown", False))
        self.assertIn("control", diagnostics)
        self.assertEqual(diagnostics["control"]["aria-label"], "Like")
        self.assertEqual(diagnostics["control"]["data-e2e"], "like-icon")
        self.assertEqual(diagnostics["control"]["url"], page.url)


if __name__ == "__main__":
    unittest.main()
