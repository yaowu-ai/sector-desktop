import unittest
from contextlib import ExitStack
from unittest.mock import MagicMock, patch

from platforms.tiktok import actions, fyp


class FollowingCompletionTests(unittest.TestCase):
    def browse(self, states, *, feed="following", like_prob=1):
        page = MagicMock(url="https://www.tiktok.com/" + feed)
        page.viewport_size = {"width": 1280, "height": 800}
        page.locator.return_value.count.return_value = 1
        page.locator.return_value.nth.return_value.is_visible.return_value = True
        stack = ExitStack()
        self.addCleanup(stack.close)
        stack.enter_context(patch.object(actions, "open_tiktok_feed"))
        stack.enter_context(patch.object(actions, "human_pause"))
        stack.enter_context(patch.object(actions.time, "sleep"))
        clock = iter([0] * 40)
        stack.enter_context(patch.object(actions.time, "time", side_effect=lambda: next(clock, 601)))
        stack.enter_context(patch.object(actions.random, "random", return_value=0))
        sequence = iter(states)
        last = states[-1]
        def snapshot(_):
            nonlocal last
            last = next(sequence, last)
            return last
        state = stack.enter_context(patch.object(actions, "_following_video_state", side_effect=snapshot))
        like = stack.enter_context(patch.object(actions, "try_like_with_detail", return_value=(True, "liked")))
        comment = stack.enter_context(patch.object(actions, "try_comment", return_value=True))
        scroll = stack.enter_context(patch.object(actions, "_scroll_to_next_video"))
        result = actions.fyp_browse(page, duration_minutes=10, feed=feed, like_prob=like_prob,
                                   allow_follows=False, comments_target=99, comments_pool=["general"],
                                   comment_prob=1, capture_video_info=False)
        return result, like, comment, scroll, state

    def test_single_video_is_watched_and_commented_once_then_finishes(self):
        result, like, comment, scroll, _ = self.browse([("101", False)])
        self.assertEqual(result["videos"], 1)
        like.assert_called_once()
        comment.assert_called_once()
        self.assertLessEqual(scroll.call_count, 4)
        self.assertEqual(result["end_reason"], "no_new_eligible_videos")

    def test_small_feed_cycle_does_not_rewatch_or_recomment(self):
        result, like, comment, _, _ = self.browse([
            ("101", False), ("102", False), ("101", False), ("102", False), ("101", False),
        ])
        self.assertEqual(result["videos"], 2)
        self.assertEqual(like.call_count, 2)
        self.assertEqual(comment.call_count, 2)

    def test_all_already_liked_finish_without_watching_or_commenting(self):
        result, like, comment, _, _ = self.browse([("101", True), ("102", True), ("103", True)])
        self.assertEqual(result["videos"], 0)
        self.assertEqual(result["like_failures"], 0)
        like.assert_not_called()
        comment.assert_not_called()

    def test_transient_unchanged_video_can_recover_to_new_video(self):
        result, like, comment, _, _ = self.browse([
            ("101", False), ("101", False), ("102", False),
        ])
        self.assertEqual(result["videos"], 2)
        self.assertEqual(like.call_count, 2)
        self.assertEqual(comment.call_count, 2)

    def test_probability_skip_still_marks_video_processed(self):
        result, like, comment, _, _ = self.browse([("101", False)], like_prob=0)
        self.assertEqual(result["videos"], 1)
        like.assert_not_called()
        comment.assert_called_once()

    def test_unreadable_video_or_state_ends_without_actions(self):
        for state in [(None, None), ("101", None)]:
            with self.subTest(state=state):
                result, like, comment, scroll, _ = self.browse([state])
                self.assertEqual(result["videos"], 0)
                self.assertEqual(result["end_reason"], "no_new_eligible_videos")
                self.assertEqual(scroll.call_count, actions.FOLLOWING_NO_NEW_RETRIES)
                like.assert_not_called()
                comment.assert_not_called()

    def test_recommended_feed_does_not_use_following_completion_rules(self):
        result, like, comment, _, state = self.browse([("101", True)], feed="foryou")
        state.assert_not_called()
        self.assertGreater(result["videos"], 1)
        self.assertGreater(like.call_count, 1)
        self.assertGreater(comment.call_count, 1)
        self.assertNotIn("end_reason", result)

    def test_early_completion_is_logged_as_success(self):
        plan = {"duration": 10, "like_prob": 1, "follows_target": 0, "comments_target": 0,
                "comments_pool": [], "comment_prob": 0, "comment_min_videos": 0, "feed": "following"}
        result = {"videos": 1, "likes": 1, "follows": 0, "comments": 0, "end_reason": "no_new_eligible_videos"}
        with patch.object(fyp, "fyp_browse", return_value=result), patch.object(fyp, "log_action") as log:
            returned = fyp.run_following_feed(MagicMock(), {"id": "acc"}, plan, MagicMock())
        completed = [c for c in log.call_args_list if c.args[3:5] == ("following_feed_browse", "ok")]
        self.assertEqual(len(completed), 1)
        self.assertIn("no_new_eligible_videos", completed[0].args[5])
        self.assertEqual(returned["end_reason"], "no_new_eligible_videos")


if __name__ == "__main__":
    unittest.main()
