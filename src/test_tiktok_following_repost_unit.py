import unittest
from unittest.mock import MagicMock, patch

from platforms.tiktok import actions, fyp


class FollowingRepostTests(unittest.TestCase):
    def setUp(self):
        self.page = MagicMock()
        self.share = MagicMock()
        self.repost = MagicMock()

    def run_action(self, state="available", confirmed=True, attempted=None):
        with patch.object(actions, "_find_active_share_button", return_value=self.share), \
                patch.object(actions, "_open_repost_dialog", return_value=(state, self.repost)), \
                patch.object(actions, "_repost_confirmed", return_value=confirmed):
            return actions.try_repost_with_detail(
                self.page, "101", attempted_reposts=attempted,
            )

    def test_available_repost_is_clicked_once_and_confirmed(self):
        attempted = set()
        self.assertEqual(self.run_action(attempted=attempted), (True, "reposted"))
        self.repost.click.assert_called_once_with(timeout=2500)
        self.assertEqual(attempted, {"101"})

    def test_click_timeout_is_observed_without_second_repost_click(self):
        self.repost.click.side_effect = TimeoutError("acknowledgement lost")
        self.assertEqual(self.run_action(), (True, "reposted"))
        self.repost.click.assert_called_once_with(timeout=2500)

    def test_unconfirmed_click_is_not_retried(self):
        self.assertEqual(self.run_action(confirmed=False), (False, "state_unconfirmed"))
        self.repost.click.assert_called_once_with(timeout=2500)

    def test_already_reposted_and_repeated_video_are_skipped(self):
        with patch.object(actions, "_close_share_dialog") as close:
            self.assertEqual(self.run_action(state="already_reposted"), (False, "already_reposted"))
        self.repost.click.assert_not_called()
        close.assert_called_once_with(self.page)
        with patch.object(actions, "_find_active_share_button") as find:
            self.assertEqual(
                actions.try_repost_with_detail(self.page, "101", attempted_reposts={"101"}),
                (False, "already_attempted"),
            )
        find.assert_not_called()

    def test_missing_or_unavailable_control_never_clicks(self):
        with patch.object(actions, "_find_active_share_button", return_value=None):
            self.assertEqual(
                actions.try_repost_with_detail(self.page, "101"),
                (False, "share_button_not_found"),
            )
        self.assertEqual(self.run_action(state="repost_not_available"), (False, "repost_not_available"))
        self.repost.click.assert_not_called()

    def test_following_plan_reads_repost_settings(self):
        config = {"platforms": {"tiktok": {
            "warmup": {"fyp_browse_minutes": [1, 1], "like_probability": 0,
                       "follows_per_session": [0, 0], "comment": {"enabled": False}},
            "target_engagement": {"following_repost_enabled": True,
                                  "following_repost_probability": 0.45},
        }}}
        plan = fyp.build_following_feed_plan({"id": "acc", "platform": "tiktok"}, config)
        self.assertTrue(plan["repost_enabled"])
        self.assertEqual(plan["repost_prob"], 0.45)

    def test_repost_is_disabled_by_default(self):
        config = {"platforms": {"tiktok": {
            "warmup": {"fyp_browse_minutes": [1, 1], "like_probability": 0,
                       "follows_per_session": [0, 0], "comment": {"enabled": False}},
            "target_engagement": {},
        }}}
        plan = fyp.build_following_feed_plan({"id": "acc", "platform": "tiktok"}, config)
        self.assertFalse(plan["repost_enabled"])
        self.assertEqual(plan["repost_prob"], 0)

    def test_repost_labels_cover_english_and_chinese_without_matching_remove(self):
        for label in ["Repost", "转发", "轉發"]:
            self.assertIsNotNone(actions.REPOST_NAME.fullmatch(label))
            self.assertIsNone(actions.REMOVE_REPOST_NAME.fullmatch(label))
        for label in ["Remove repost", "Undo repost", "取消转发", "移除转发", "取消轉發"]:
            self.assertIsNotNone(actions.REMOVE_REPOST_NAME.fullmatch(label))
            self.assertIsNone(actions.REPOST_NAME.fullmatch(label))

    def test_open_dialog_clicks_share_once_and_reads_state(self):
        with patch.object(actions, "_share_dialog", return_value=MagicMock()), \
                patch.object(actions, "_repost_dialog_state", return_value=("available", self.repost)):
            self.assertEqual(actions._open_repost_dialog(self.page, self.share), ("available", self.repost))
        self.share.click.assert_called_once_with(timeout=2500)

    def test_share_click_timeout_still_observes_opened_dialog(self):
        self.share.click.side_effect = TimeoutError("acknowledgement lost")
        with patch.object(actions, "_share_dialog", return_value=MagicMock()), \
                patch.object(actions, "_repost_dialog_state", return_value=("available", self.repost)):
            self.assertEqual(actions._open_repost_dialog(self.page, self.share), ("available", self.repost))
        self.share.click.assert_called_once_with(timeout=2500)

    def test_feed_loop_reposts_only_in_following(self):
        for feed, expected in [("following", 1), ("foryou", 0)]:
            with self.subTest(feed=feed):
                page = MagicMock(url="https://www.tiktok.com/" + feed)
                page.viewport_size = {"width": 1280, "height": 800}
                with patch.object(actions, "open_tiktok_feed"), \
                        patch.object(actions, "_following_video_state", return_value=("101", False)), \
                        patch.object(actions.time, "time", side_effect=[0, 0, 120]), \
                        patch.object(actions.time, "sleep"), patch.object(actions, "human_pause"), \
                        patch.object(actions.random, "random", return_value=0), \
                        patch.object(actions, "try_like_with_detail", return_value=(False, "already_liked")), \
                        patch.object(actions, "try_repost_with_detail", return_value=(True, "reposted")) as repost, \
                        patch.object(actions, "_scroll_to_next_video"):
                    result = actions.fyp_browse(
                        page, duration_minutes=1, feed=feed, like_prob=0,
                        repost_enabled=True, repost_prob=1, capture_video_info=False,
                        allow_follows=False,
                    )
                self.assertEqual(repost.call_count, expected)
                self.assertEqual(result["reposts"], expected)

    def test_successful_repost_updates_video_detail_row(self):
        page = MagicMock(url="https://www.tiktok.com/following")
        page.viewport_size = {"width": 1280, "height": 800}
        with patch.object(actions, "open_tiktok_feed"), \
                patch.object(actions, "_following_video_state", return_value=("101", False)), \
                patch.object(actions.time, "time", side_effect=[0, 0, 120]), \
                patch.object(actions.time, "sleep"), patch.object(actions, "human_pause"), \
                patch.object(actions.random, "random", return_value=0), \
                patch.object(actions, "capture_active_video_info", return_value={
                    "video_id": "101", "capture_status": "ok",
                }), \
                patch.object(actions, "record_fyp_video_view", return_value=1), \
                patch.object(actions, "try_repost_with_detail", return_value=(True, "reposted")), \
                patch.object(actions, "update_fyp_video_interactions", return_value=True) as update, \
                patch.object(actions, "_scroll_to_next_video"):
            result = actions.fyp_browse(
                page, duration_minutes=1, feed="following", like_prob=0,
                allow_follows=False, repost_enabled=True, repost_prob=1,
                conn=MagicMock(), account_id="acc",
            )
        self.assertEqual(result["reposts"], 1)
        self.assertTrue(update.call_args.kwargs["reposted"])

    def test_already_reposted_is_observed_in_detail_but_not_counted_as_new(self):
        page = MagicMock(url="https://www.tiktok.com/following")
        page.viewport_size = {"width": 1280, "height": 800}
        with patch.object(actions, "open_tiktok_feed"), \
                patch.object(actions, "_following_video_state", return_value=("101", False)), \
                patch.object(actions.time, "time", side_effect=[0, 0, 120]), \
                patch.object(actions.time, "sleep"), patch.object(actions, "human_pause"), \
                patch.object(actions.random, "random", return_value=0), \
                patch.object(actions, "capture_active_video_info", return_value={
                    "video_id": "101", "capture_status": "ok",
                }), \
                patch.object(actions, "record_fyp_video_view", return_value=1), \
                patch.object(actions, "try_repost_with_detail", return_value=(False, "already_reposted")), \
                patch.object(actions, "update_fyp_video_interactions", return_value=True) as update, \
                patch.object(actions, "_scroll_to_next_video"):
            result = actions.fyp_browse(
                page, duration_minutes=1, feed="following", like_prob=0,
                allow_follows=False, repost_enabled=True, repost_prob=1,
                conn=MagicMock(), account_id="acc",
            )
        self.assertEqual(result["reposts"], 0)
        self.assertEqual(result["repost_failures"], 0)
        self.assertEqual(result["repost_skip_reasons"], {"already_reposted": 1})
        self.assertTrue(update.call_args.kwargs["reposted"])

    def test_repost_summary_is_logged_and_returned(self):
        plan = {
            "duration": 1, "like_prob": 0, "follows_target": 0,
            "comments_target": 0, "comments_pool": [], "comment_prob": 0,
            "comment_min_videos": 0, "repost_enabled": True,
            "repost_prob": 1, "feed": "following",
        }
        result = {
            "videos": 1, "likes": 0, "like_failures": 0, "follows": 0,
            "follow_failures": 0, "comments": 0, "comment_failures": 0,
            "reposts": 1, "repost_failures": 0,
            "repost_skip_reasons": {"already_reposted": 2},
        }
        with patch.object(fyp, "fyp_browse", return_value=result), \
                patch.object(fyp, "log_action") as log:
            returned = fyp.run_following_feed(self.page, {"id": "acc"}, plan, MagicMock())
        self.assertEqual(returned["reposts"], 1)
        self.assertTrue(any(call.args[3:6] == ("repost", "ok", "count=1")
                            for call in log.call_args_list))
        self.assertTrue(any(call.args[3:5] == ("repost", "skip")
                            and "reason=already_reposted count=2" in call.args[5]
                            for call in log.call_args_list))

    def test_repost_failure_does_not_block_next_video(self):
        page = MagicMock(url="https://www.tiktok.com/following")
        page.viewport_size = {"width": 1280, "height": 800}
        with patch.object(actions, "open_tiktok_feed"), \
                patch.object(actions, "_following_video_state", side_effect=[("101", False), ("102", False)]), \
                patch.object(actions.time, "time", side_effect=[0, 0, 0, 120]), \
                patch.object(actions.time, "sleep"), patch.object(actions, "human_pause"), \
                patch.object(actions.random, "random", return_value=0), \
                patch.object(actions, "try_repost_with_detail", side_effect=[
                    (False, "state_unconfirmed"), (True, "reposted"),
                ]) as repost, \
                patch.object(actions, "_scroll_to_next_video"):
            result = actions.fyp_browse(
                page, duration_minutes=1, feed="following", like_prob=0,
                allow_follows=False, repost_enabled=True, repost_prob=1,
                capture_video_info=False,
            )
        self.assertEqual(repost.call_count, 2)
        self.assertEqual(result["videos"], 2)
        self.assertEqual(result["reposts"], 1)
        self.assertEqual(result["repost_failures"], 1)
        self.assertEqual(result["repost_failure_reasons"], {"state_unconfirmed": 1})


if __name__ == "__main__":
    unittest.main()
