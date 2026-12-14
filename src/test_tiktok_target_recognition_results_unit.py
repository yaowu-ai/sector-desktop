"""Regression coverage for target-only recognition and result propagation."""
import json
import sqlite3
import unittest
from contextlib import ExitStack
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

from auth_adapters import AuthResult, LoginState
from core import runtime
from core.runner import build_batch_message, publication_exit_code
from platforms.tiktok import engagement, runner, target, target_page


class TargetRecognitionTests(unittest.TestCase):
    def test_identified_neutral_hearts_support_css_color_representations(self):
        for fill in ("rgba(255,255,255,0.9)", "rgb(234,234,234)",
                     "color(srgb 1 1 1 / 0.9)"):
            with self.subTest(fill=fill):
                button = MagicMock()
                button.evaluate.return_value = {
                    "pressed": None, "label": "Like", "text": "", "marker": "like-icon",
                    "fills": [fill], "heart_fills": [fill],
                }
                self.assertIs(target_page.toggle_state(button, "like"), False)

    def test_username_subtitle_can_identify_profile_with_different_display_name(self):
        page = MagicMock()
        page.url = "https://www.tiktok.com/@brand"
        display, username = MagicMock(), MagicMock()
        display.inner_text.return_value = "Brand Display Name"
        username.inner_text.return_value = "brand"
        def candidates(selector):
            items = [display, username] if 'user-subtitle' in selector else [display]
            locator = MagicMock()
            locator.count.return_value = len(items)
            locator.nth.side_effect = items.__getitem__
            return locator
        page.locator.side_effect = candidates
        self.assertIs(target_page.profile_title(page, "brand"), username)
        page.url = "https://www.tiktok.com/@unrelated"
        self.assertIsNone(target_page.profile_title(page, "brand"))

    def test_loading_profile_is_not_reported_as_empty(self):
        page = MagicMock()
        page.url = "https://www.tiktok.com/@brand"
        page.get_by_role.return_value.count.return_value = 0
        page.get_by_text.return_value.count.return_value = 0
        page.locator.return_value.count.return_value = 0
        with self.assertRaisesRegex(RuntimeError, "target_profile_content_timeout"):
            engagement.fetch_recent_videos(page, "brand")
        self.assertLessEqual(page.mouse.wheel.call_count, target_page.MAX_PROFILE_SCROLLS)

    def test_content_scan_respects_elapsed_time_budget(self):
        page = MagicMock()
        page.url = "https://www.tiktok.com/@brand"
        page.get_by_role.return_value.count.return_value = 0
        page.get_by_text.return_value.count.return_value = 0
        with patch.object(engagement.time, "monotonic", side_effect=[0, 9]), \
                self.assertRaisesRegex(RuntimeError, "target_profile_content_timeout"):
            engagement.fetch_recent_videos(page, "brand")
        page.locator.assert_not_called()

    def test_explicit_empty_profile_remains_a_normal_empty_result(self):
        page = MagicMock()
        page.url = "https://www.tiktok.com/@brand"
        page.get_by_role.return_value.count.return_value = 0
        page.locator.return_value.count.return_value = 0
        def text_locator(pattern):
            locator = MagicMock()
            locator.count.return_value = int(bool(pattern.fullmatch("No videos yet")))
            return locator
        page.get_by_text.side_effect = text_locator
        self.assertEqual(engagement.fetch_recent_videos(page, "brand"), [])
        page.mouse.wheel.assert_not_called()

    def test_late_video_cards_are_collected_after_initial_scroll_window(self):
        page = MagicMock()
        page.url = "https://www.tiktok.com/@brand"
        page.viewport_size = {"width": 1280, "height": 800}
        page.get_by_role.return_value.count.return_value = 0
        page.get_by_text.return_value.count.return_value = 0
        links = page.locator.return_value
        links.count.side_effect = [0] * 6 + [1]
        links.nth.return_value.get_attribute.return_value = "/@brand/video/101"
        self.assertEqual(engagement.fetch_recent_videos(page, "brand"), ["101"])
        self.assertEqual(page.mouse.wheel.call_count, target_page.MAX_PROFILE_SCROLLS)

    def test_late_control_is_resolved_without_clicking_or_changing_page(self):
        page, control = MagicMock(), MagicMock()
        page.url = "https://www.tiktok.com/@brand/video/101"
        resolve = MagicMock(side_effect=[None, None, control])
        self.assertIs(engagement._wait_for_control(page, resolve), control)
        self.assertEqual(page.wait_for_timeout.call_count, 2)
        page.mouse.down.assert_not_called()

    def test_control_wait_aborts_after_navigation(self):
        page = MagicMock()
        page.url = "https://www.tiktok.com/@brand/video/101"
        def navigate(_):
            page.url = "https://www.tiktok.com/@other/video/999"
        page.wait_for_timeout.side_effect = navigate
        resolve = MagicMock(return_value=None)
        self.assertIsNone(engagement._wait_for_control(page, resolve))
        resolve.assert_called_once()

    def test_initial_follow_lookup_recovers_from_transient_read_timeout(self):
        page = MagicMock()
        page.url = "https://www.tiktok.com/@brand"
        before, after = MagicMock(), MagicMock()
        with patch.object(engagement, "profile_follow_button", side_effect=[
            TimeoutError("profile title changed during read"), before,
        ] + [after] * engagement.LIKE_CONFIRM_SAMPLES), \
                patch.object(engagement, "toggle_state", side_effect=[False, False] + [True] * engagement.LIKE_CONFIRM_SAMPLES), \
                patch.object(engagement, "human_click_locator", return_value=True) as click, \
                patch.object(engagement, "human_pause"):
            self.assertEqual(engagement.follow_target_profile(page, "brand"), "followed")
        click.assert_not_called()
        self.assertEqual(before.click.call_count, 2)
        before.click.assert_any_call(trial=True, timeout=2000)
        before.click.assert_any_call(timeout=3000)
        page.wait_for_timeout.assert_called_with(engagement.LIKE_CONFIRM_INTERVAL_MS)

    def test_persistent_initial_follow_lookup_errors_are_bounded_without_click(self):
        page = MagicMock()
        page.url = "https://www.tiktok.com/@brand"
        diagnostics = {}
        with patch.object(engagement, "profile_follow_button", side_effect=TimeoutError("title read timed out")) as resolve, \
                patch.object(engagement, "human_click_locator") as click:
            self.assertEqual(engagement.follow_target_profile(page, "brand", diagnostics=diagnostics), "unknown")
        self.assertEqual(resolve.call_count, engagement.FOLLOW_PREPARE_ATTEMPTS)
        self.assertEqual(page.wait_for_timeout.call_count, engagement.FOLLOW_PREPARE_ATTEMPTS - 1)
        self.assertEqual(diagnostics["phase"], "button_prepare")
        click.assert_not_called()

    def test_control_read_failure_aborts_when_navigation_changed(self):
        page = MagicMock()
        page.url = "https://www.tiktok.com/@brand"
        def changed_during_read():
            page.url = "https://www.tiktok.com/@other"
            raise TimeoutError("original title disappeared")
        resolve = MagicMock(side_effect=changed_during_read)
        self.assertIsNone(engagement._wait_for_control(page, resolve))
        resolve.assert_called_once()
        page.wait_for_timeout.assert_not_called()

    def test_follow_confirmation_waits_for_delayed_state_without_reclick(self):
        page = MagicMock()
        page.url = "https://www.tiktok.com/@brand"
        before, loading, after = MagicMock(), MagicMock(), MagicMock()
        with patch.object(engagement, "profile_follow_button", side_effect=[before, loading] + [after] * 5), \
                patch.object(engagement, "toggle_state", side_effect=[False, False, False] + [True] * 5), \
                patch.object(engagement, "human_click_locator", return_value=True) as click, \
                patch.object(engagement, "human_pause"):
            self.assertEqual(engagement.follow_target_profile(page, "brand"), "followed")
        click.assert_not_called()
        self.assertEqual(before.click.call_count, 2)
        before.click.assert_any_call(trial=True, timeout=2000)
        before.click.assert_any_call(timeout=3000)
        page.wait_for_timeout.assert_called()

    def test_follow_reversion_is_not_confirmed_or_clicked_again(self):
        page = MagicMock()
        page.url = "https://www.tiktok.com/@brand"
        button = MagicMock()
        with patch.object(engagement, "profile_follow_button", return_value=button), \
                patch.object(engagement, "toggle_state", side_effect=[False, False, True, False]), \
                patch.object(engagement, "human_click_locator", return_value=True) as click, \
                patch.object(engagement, "human_pause"):
            self.assertEqual(engagement.follow_target_profile(page, "brand"), "fail")
        click.assert_not_called()
        self.assertEqual(button.click.call_count, 2)
        button.click.assert_any_call(trial=True, timeout=2000)
        button.click.assert_any_call(timeout=3000)


class TargetResultTests(unittest.TestCase):
    def setUp(self):
        self.conn = sqlite3.connect(":memory:")
        runtime.initialize_db_schema(self.conn)
        self.addCleanup(self.conn.close)
        self.stack = ExitStack()
        self.addCleanup(self.stack.close)
        for name in ("session_log", "human_pause"):
            self.stack.enter_context(patch.object(target, name))
        self.stack.enter_context(patch.object(target, "navigate_target_page", return_value=(True, "ok")))
        self.stack.enter_context(patch.object(target, "load_comment_file", return_value=["hello"]))
        self.config = {"target_accounts": {
            "enabled": True, "participants": ["acc"], "handles": ["first", "second"],
            "first_run_latest_n": 1, "max_videos_per_run": 1,
        }}

    def run_target(self):
        return target.run_target_engagement(MagicMock(), {"id": "acc"}, self.config, self.conn)

    def test_all_fetch_errors_are_returned_with_each_target_reason(self):
        with patch.object(target, "fetch_recent_videos", side_effect=RuntimeError("target_profile_content_timeout")):
            result = self.run_target()
        self.assertEqual(result.get("status"), "error")
        self.assertEqual(result.get("outcome"), "failed")
        self.assertEqual([item["handle"] for item in result["targets"]], ["first", "second"])
        self.assertEqual(len(result["errors"]), 2)
        self.assertTrue(all("target_profile_content_timeout" in error for error in result["errors"]))

    def test_session_log_preserves_each_target_fetch_failure_reason(self):
        with patch.object(target, "fetch_recent_videos", side_effect=RuntimeError("target_profile_content_timeout")):
            self.run_target()
        lines = [call.args[0] for call in target.session_log.call_args_list]
        details = [json.loads(line.split(" | TARGET ERROR | ", 1)[1])
                   for line in lines if " | TARGET ERROR | " in line]
        self.assertEqual([item["handle"] for item in details], ["first", "second"])
        self.assertTrue(all(item["errors"] == ["fetch: target_profile_content_timeout"] for item in details))
        self.assertTrue(all(item["status"] == "error" for item in details))

    def test_session_log_preserves_redacted_failed_action_diagnostics(self):
        self.config["target_accounts"]["handles"] = ["first"]
        with patch.dict("os.environ", {"AM_TEST_TOKEN": "diagnostic-redaction-sentinel"}), \
                patch.object(target, "fetch_recent_videos", return_value=["101"]), \
                patch.object(target, "engage_target_video", return_value={
                    "opened": True, "liked": False, "like_attempted": True,
                    "like_reason": "state_reverted", "like_status": "failed",
                    "like_diagnostics": {"down_requests": 1, "up_requests": 1,
                                         "observed_clicks": 1, "states": [True, True, False],
                                         "control": {"text": "diagnostic-redaction-sentinel"}},
                    "commented": False, "comment_attempted": True, "comment_status": "unknown",
                    "comment_diagnostics": {"reason": "submit_unconfirmed", "error_type": "TimeoutError",
                                            "error_message": "diagnostic-redaction-sentinel"},
                }):
            self.assertEqual(self.run_target()["outcome"], "partial_failed")
        lines = [call.args[0] for call in target.session_log.call_args_list]
        like_line = next(line for line in lines if " | TARGET LIKE | " in line)
        comment_line = next(line for line in lines if " | TARGET COMMENT | " in line)
        self.assertIn("acc | TARGET LIKE | first/101 reason=state_reverted", like_line)
        self.assertIn("observed_clicks=1 states=liked,liked,unliked", like_line)
        self.assertIn("first/101 status=unknown", comment_line)
        self.assertIn("submit_unconfirmed", comment_line)
        self.assertNotIn("diagnostic-redaction-sentinel", "\n".join(lines))

    def test_unrecognized_like_is_failure_while_comment_success_is_preserved(self):
        with patch.object(target, "fetch_recent_videos", return_value=["101"]), \
                patch.object(target, "engage_target_video", return_value={
                    "opened": True, "liked": False, "like_attempted": False,
                    "like_reason": "state_unknown", "commented": True, "comment_attempted": True,
                }):
            result = self.run_target()
        self.assertEqual(result["like_failures"], 2)
        self.assertEqual(result["comments"], 2)
        self.assertEqual(result.get("outcome"), "partial_failed")
        self.assertEqual(self.conn.execute("SELECT DISTINCT status FROM action_log WHERE action='target_like'").fetchall(), [("fail",)])
        self.assertIsNone(runtime.get_target_watermark(self.conn, "tiktok", "acc", "second"))
        self.assertEqual(runtime.get_target_progress(self.conn, "tiktok", "acc", "second", "101")["comment_status"], "success")

    def test_normal_probability_skip_is_not_failure(self):
        with patch.object(target, "fetch_recent_videos", return_value=["101"]), \
                patch.object(target, "engage_target_video", return_value={
                    "opened": True, "liked": False, "like_attempted": False,
                    "like_reason": "not_attempted", "commented": False,
                }):
            result = self.run_target()
        self.assertEqual(result.get("status"), "ok")
        self.assertEqual(result.get("errors"), [])
        self.assertFalse(any(" | TARGET ERROR | " in call.args[0]
                             or " | TARGET LIKE | " in call.args[0]
                             or " | TARGET COMMENT | " in call.args[0]
                             for call in target.session_log.call_args_list))

    def test_no_new_videos_is_explicit_skip(self):
        for handle in ("first", "second"):
            runtime.record_target_engagement(self.conn, "tiktok", "acc", handle, "101", True, True)
        with patch.object(target, "fetch_recent_videos", return_value=["101"]), \
                patch.object(target, "engage_target_video") as engage:
            result = self.run_target()
        engage.assert_not_called()
        self.assertEqual(result.get("status"), "skip")
        self.assertTrue(all(item["reason"] == "no_new_videos" for item in result["targets"]))

    def test_unknown_follow_is_reported_as_failure(self):
        self.config["target_accounts"].update(follow=True, follow_probability=1)
        with patch.object(target, "follow_target_profile", return_value="unknown"), \
                patch.object(target, "fetch_recent_videos", return_value=[]):
            result = self.run_target()
        self.assertEqual(result.get("status"), "error")
        self.assertEqual(result.get("follow_failures"), 2)

    def test_first_target_failure_does_not_prevent_second_target_success(self):
        with patch.object(target, "fetch_recent_videos", side_effect=[RuntimeError("timeout"), ["101"]]), \
                patch.object(target, "engage_target_video", return_value={
                    "opened": True, "liked": True, "like_attempted": True,
                    "like_reason": "liked", "commented": False,
                }) as engage:
            result = self.run_target()
        self.assertEqual(result["outcome"], "partial_failed")
        self.assertEqual([item["status"] for item in result["targets"]], ["error", "ok"])
        self.assertEqual(engage.call_args.args[1], "second")

    def test_comment_failure_is_reported_while_successful_like_is_preserved(self):
        with patch.object(target, "fetch_recent_videos", return_value=["101"]), \
                patch.object(target, "engage_target_video", return_value={
                    "opened": True, "liked": True, "like_attempted": True,
                    "like_reason": "liked", "commented": False, "comment_attempted": True,
                }):
            result = self.run_target()
        self.assertEqual(result["likes"], 2)
        self.assertEqual(result["comment_failures"], 2)
        self.assertEqual(result["status"], "error")

    def test_target_only_exit_code_and_batch_text_preserve_failure(self):
        summary = {"account_id": "acc", "platform": "tiktok", "task_type": "target_engagement",
                   "status": "error", "target_outcome": "partial_failed", "error": "second: state_unknown",
                   "videos": 0, "target_videos": 1, "target_likes": 0, "target_comments": 1,
                   "target_follows": 0, "duration_actual_min": 1}
        self.assertEqual(publication_exit_code([summary]), 1)
        title, text = build_batch_message([summary])
        self.assertIn("second: state_unknown", text)
        self.assertIn("目标", title)
        # Other task exit contracts are preserved.
        self.assertEqual(publication_exit_code([{**summary, "task_type": "fyp"}]), 0)
        self.assertEqual(publication_exit_code([{**summary, "platform": "instagram"}]), 0)


class TargetRunnerResultTests(unittest.TestCase):
    def test_profile_statistics_cannot_turn_target_failure_into_success(self):
        summary = self.run_target_result({
            "videos": 1, "likes": 0, "like_failures": 1, "comments": 1,
            "follows": 0, "status": "error", "outcome": "partial_failed",
            "errors": ["second: state_unknown"], "targets": [],
        })
        self.assertEqual(summary["status"], "error")
        self.assertEqual(summary.get("target_outcome"), "partial_failed")
        self.assertIn("second: state_unknown", summary["error"])

    def test_normal_completion_and_no_new_videos_keep_distinct_results(self):
        for status, outcome in (("ok", "completed"), ("skip", "skipped")):
            with self.subTest(status=status):
                summary = self.run_target_result({
                    "videos": int(status == "ok"), "likes": 0, "comments": 0, "follows": 0,
                    "status": status, "outcome": outcome, "errors": [], "targets": [],
                })
                self.assertEqual(summary["status"], status)
                self.assertIsNone(summary["error"])
                self.assertEqual(publication_exit_code([summary]), 0)

    def run_target_result(self, target_result):
        provider, browser, playwright, manager = (MagicMock() for _ in range(4))
        provider.name = "fake"
        provider.is_open.return_value = False
        provider.start_session.return_value = SimpleNamespace(cdp_endpoint="http://localhost:9222", profile_id="p")
        browser.contexts = [MagicMock()]
        playwright.chromium.connect_over_cdp.return_value = browser
        with ExitStack() as stack:
            patches = {
                "requested_tiktok_task": "target_engagement", "build_fyp_plan": {"duration": 0.1},
                "provider_for_account": provider, "bitbrowser_profile_id": "p", "test_cdp_endpoint": None,
                "start_sync_playwright": (manager, playwright), "background_browser_enabled": False,
                "auto_close_profile_enabled": True,
                "ensure_tiktok_authenticated": AuthResult(platform="tiktok", state=LoginState.LOGGED_IN, detail="ok"),
                "run_target_engagement": target_result,
                "collect_profile_after_task": {}, "session_log": None, "log_action": None, "emit_browser_preview": None,
            }
            mocks = {name: stack.enter_context(patch.object(runner, name, return_value=value)) for name, value in patches.items()}
            stack.enter_context(patch.object(runner.time, "sleep"))
            summary = runner.run_session({"id": "acc", "platform": "tiktok"}, {}, MagicMock())
        mocks["collect_profile_after_task"].assert_called_once()
        browser.close.assert_called_once()
        return summary


if __name__ == "__main__":
    unittest.main()
