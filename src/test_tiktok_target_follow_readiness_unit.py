import unittest
from unittest.mock import MagicMock, call, patch

from platforms.tiktok import engagement


def follow_button(text="Follow"):
    button = MagicMock()
    button.evaluate.return_value = {
        "pressed": None, "label": "", "text": text, "marker": "", "fills": [],
    }
    return button


class FollowReadinessTests(unittest.TestCase):
    def setUp(self):
        self.page = MagicMock(url="https://www.tiktok.com/@brand")
        self.pause = patch.object(engagement, "human_pause").start()
        self.addCleanup(patch.stopall)

    def test_retry_preparation_after_layout_timeout_relocates_then_clicks_once(self):
        old, ready = follow_button(), follow_button()
        old.scroll_into_view_if_needed.side_effect = TimeoutError("waiting for element to be stable")
        old.click.side_effect = TimeoutError("waiting for element to be stable")
        with patch.object(engagement, "profile_follow_button", side_effect=[old, ready] + [
            follow_button("Following") for _ in range(engagement.LIKE_CONFIRM_SAMPLES)
        ]):
            result = engagement.follow_target_profile(self.page, "brand")
        self.assertEqual(result, "followed")
        old.click.assert_called_once_with(trial=True, timeout=2000)
        self.assertEqual(ready.click.call_args_list, [call(trial=True, timeout=2000), call(timeout=3000)])
        ready.scroll_into_view_if_needed.assert_not_called()

    def test_exhausted_preparation_is_bounded_and_never_clicks_for_real(self):
        button = follow_button()
        button.scroll_into_view_if_needed.side_effect = TimeoutError("unstable")
        button.click.side_effect = TimeoutError("unstable")
        diagnostics = {}
        with patch.object(engagement, "profile_follow_button", return_value=button):
            result = engagement.follow_target_profile(self.page, "brand", diagnostics=diagnostics)
        self.assertEqual(result, "unknown")
        self.assertEqual(button.click.call_args_list, [call(trial=True, timeout=2000)] * 3)
        self.assertEqual(diagnostics["phase"], "button_prepare")

    def test_followed_during_preparation_is_not_toggled(self):
        button = follow_button()
        button.click.side_effect = lambda **kw: button.evaluate.return_value.update(text="Following")
        with patch.object(engagement, "profile_follow_button", return_value=button):
            self.assertEqual(engagement.follow_target_profile(self.page, "brand"), "already")
        button.click.assert_called_once_with(trial=True, timeout=2000)

    def test_navigation_change_during_preparation_prevents_real_click(self):
        button = follow_button()
        button.click.side_effect = lambda **kw: setattr(self.page, "url", "https://www.tiktok.com/@other")
        with patch.object(engagement, "profile_follow_button", return_value=button):
            self.assertEqual(engagement.follow_target_profile(self.page, "brand"), "unknown")
        button.click.assert_called_once_with(trial=True, timeout=2000)

    def test_uncertain_actual_click_checks_state_without_retrying_click(self):
        button = follow_button()
        button.click.side_effect = [None, TimeoutError("click acknowledgement lost")]
        with patch.object(engagement, "profile_follow_button", side_effect=[button] + [
            follow_button("Following") for _ in range(engagement.LIKE_CONFIRM_SAMPLES)
        ]):
            self.assertEqual(engagement.follow_target_profile(self.page, "brand"), "followed")
        self.assertEqual(button.click.call_args_list, [call(trial=True, timeout=2000), call(timeout=3000)])

    def test_unconfirmed_actual_click_is_not_retried(self):
        button = follow_button()
        with patch.object(engagement, "profile_follow_button", return_value=button):
            self.assertEqual(engagement.follow_target_profile(self.page, "brand"), "fail")
        self.assertEqual(button.click.call_args_list, [call(trial=True, timeout=2000), call(timeout=3000)])


if __name__ == "__main__":
    unittest.main()
