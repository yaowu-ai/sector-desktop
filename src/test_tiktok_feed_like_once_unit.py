import unittest
from unittest.mock import MagicMock, patch

from platforms.tiktok import actions


def button(video_id="101", pressed=None, fills=None):
    control = MagicMock()
    control.element_handle.return_value = control
    state = {"pressed": pressed, "label": "Like", "text": "", "marker": "like-icon",
             "fills": fills or [], "heart_fills": fills or []}
    def evaluate(script):
        return video_id if "feedVideoIdentity" in script else state.copy()
    control.evaluate.side_effect = evaluate
    def click(**kwargs):
        state.update(pressed="true", fills=["rgb(254,44,85)"], heart_fills=["rgb(254,44,85)"])
    control.click.side_effect = click
    return control, state


class FeedLikeOnceTests(unittest.TestCase):
    def setUp(self):
        self.sleep = patch.object(actions.time, "sleep").start()
        self.addCleanup(patch.stopall)

    def like(self, control, attempts=None):
        with patch.object(actions, "_find_active_like_button", return_value=control):
            return actions.try_like_with_detail(MagicMock(), MagicMock(), attempted_likes=attempts)

    def test_red_heart_without_aria_is_never_clicked(self):
        control, _ = button(fills=["rgb(254,44,85)"])
        self.assertEqual(self.like(control), (False, "already_liked"))
        control.click.assert_not_called()

    def test_unknown_or_conflicting_state_is_never_clicked(self):
        for pressed, fills in [(None, []), ("false", ["rgb(254,44,85)"])]:
            control, _ = button(pressed=pressed, fills=fills)
            self.assertEqual(self.like(control), (False, "state_unknown"))
            control.click.assert_not_called()

    def test_white_heart_gets_one_click_and_verified_success(self):
        control, _ = button(fills=["rgb(255,255,255)"])
        self.assertEqual(self.like(control, set()), (True, "liked"))
        control.click.assert_called_once_with(timeout=2000)

    def test_same_video_after_rerender_or_rollback_is_not_clicked_again(self):
        attempted = set()
        first, _ = button(pressed="false")
        self.assertEqual(self.like(first, attempted), (True, "liked"))
        rerendered, _ = button(pressed="false")
        self.assertEqual(self.like(rerendered, attempted), (False, "already_attempted"))
        rerendered.click.assert_not_called()
        other, _ = button(video_id="102", pressed="false")
        self.assertEqual(self.like(other, attempted), (True, "liked"))

    def test_click_timeout_never_allows_second_attempt_on_same_video(self):
        attempted = set()
        control, _ = button(pressed="false")
        control.click.side_effect = TimeoutError("acknowledgement lost")
        self.assertFalse(self.like(control, attempted)[0])
        self.assertEqual(self.like(control, attempted), (False, "already_attempted"))
        control.click.assert_called_once_with(timeout=2000)

    def test_unknown_video_identity_is_not_clicked(self):
        control, _ = button(video_id=None, pressed="false")
        self.assertEqual(self.like(control), (False, "video_identity_unknown"))
        control.click.assert_not_called()

    def test_failed_scroll_and_state_rollback_in_either_feed_do_not_toggle_twice(self):
        for feed in ["foryou", "following"]:
            with self.subTest(feed=feed):
                page = MagicMock(url="https://www.tiktok.com/" + feed)
                page.viewport_size = {"width": 1280, "height": 800}
                page.locator.return_value.count.return_value = 1
                page.locator.return_value.nth.return_value.is_visible.return_value = True
                control, state = button(pressed="false")
                def failed_scroll(*args):
                    state.update(pressed="false", fills=[], heart_fills=[])
                with patch.object(actions, "open_tiktok_feed"), \
                        patch.object(actions, "human_pause"), \
                        patch.object(actions.time, "time", side_effect=[0, 0, 0, 120]), \
                        patch.object(actions.random, "random", return_value=0), \
                        patch.object(actions, "_find_active_like_button", return_value=control), \
                        patch.object(actions, "_scroll_to_next_video", side_effect=failed_scroll):
                    result = actions.fyp_browse(page, duration_minutes=1, feed=feed, like_prob=1,
                                                allow_follows=False, capture_video_info=False)
                control.click.assert_called_once_with(timeout=2000)
                self.assertEqual(result["videos"], 1 if feed == "following" else 2)
                self.assertEqual(result["likes"], 1)
                self.assertEqual(result["like_failures"], 0)

    def test_id_change_during_click_is_not_counted_as_success_for_next_video(self):
        first, _ = button(video_id="101", pressed="false")
        next_video, _ = button(video_id="102", pressed="true")
        with patch.object(actions, "_find_active_like_button", side_effect=[first, next_video]):
            result = actions.try_like_with_detail(MagicMock(), MagicMock(), attempted_likes=set())
        self.assertEqual(result, (False, "video_changed"))
        first.click.assert_called_once_with(timeout=2000)
        next_video.click.assert_not_called()


if __name__ == "__main__":
    unittest.main()
