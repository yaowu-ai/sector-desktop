"""Target-only retry, diagnostics and completion-watermark regression tests."""
import sqlite3
import unittest
from contextlib import ExitStack
from unittest.mock import MagicMock, patch

from core import runtime
from platforms.tiktok import engagement, target, target_page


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


class TargetActionRetryTests(unittest.TestCase):
    def run_video(self, progress):
        page = MagicMock()
        page.url = "https://www.tiktok.com/@brand/video/103"
        with patch.object(engagement, "_open_target_video", return_value=(True, "ok")), \
                patch.object(engagement, "human_pause"), patch.object(engagement.time, "sleep"), \
                patch.object(engagement, "_like_target_video", return_value=(True, "liked", True)) as like, \
                patch.object(engagement, "_comment_on_video_page", return_value=True) as comment, \
                patch.object(engagement, "target_like_button", return_value=MagicMock()), \
                patch.object(engagement, "toggle_state", return_value=True):
            result = engagement.engage_target_video(page, "brand", "103", ["hello"], 1, 1, progress=progress)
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

    def test_uncertain_submitted_comment_is_not_blindly_resubmitted(self):
        result, _, comment = self.run_video({"comment_status": "unknown"})
        comment.assert_not_called()
        self.assertEqual(result["comment_status"], "unknown")

    def test_navigation_retries_once_then_recovers(self):
        page = MagicMock()
        page.url = "https://www.tiktok.com/foryou"
        with patch.object(engagement, "navigate_target_page", side_effect=[
            (False, "navigation_failed"), (True, "ok"),
        ]) as navigate:
            self.assertEqual(engagement._open_target_video(page, "brand", "103"), (True, "ok"))
        self.assertEqual(navigate.call_count, 2)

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
