import sqlite3
import unittest
from unittest.mock import MagicMock, patch

from core import runtime
from platforms.tiktok import actions, fyp, target


class SplitTargetTaskTests(unittest.TestCase):
    def setUp(self):
        self.conn = sqlite3.connect(":memory:")
        runtime.initialize_db_schema(self.conn)
        self.config = {
            "platforms": {
                "tiktok": {
                    "warmup": {
                        "fyp_browse_minutes": [2, 4],
                        "like_probability": 0.2,
                        "comment": {
                            "enabled": True,
                            "comments_per_session": [1, 1],
                            "probability": 0.5,
                            "min_video_comments": 10,
                        },
                    },
                    "target_engagement": {
                        "enabled": True,
                        "handles": ["brand"],
                        "participants": ["acc"],
                        "follow_task_enabled": True,
                        "following_feed_enabled": True,
                        "following_browse_minutes": [5, 7],
                        "following_like_probability": 0.8,
                        "follow_probability": 1.0,
                    },
                }
            },
            "comments": {"general_file": "comments.txt"},
            "ai_comment": {"enabled": False},
        }

    def tearDown(self):
        self.conn.close()

    @patch("platforms.tiktok.fyp.random.uniform", return_value=6)
    @patch("platforms.tiktok.fyp.load_comments", return_value=["general"])
    def test_following_plan_uses_general_pool_and_own_duration(self, load_comments, _uniform):
        plan = fyp.build_following_feed_plan({"id": "acc", "platform": "tiktok"}, self.config)
        self.assertEqual(plan["comments_pool"], ["general"])
        self.assertEqual(plan["duration"], 6)
        self.assertEqual(plan["like_prob"], 0.8)

    @patch("platforms.tiktok.target.run_following_feed")
    @patch("platforms.tiktok.target.build_following_feed_plan")
    def test_following_task_never_follows(self, build_plan, run_feed):
        build_plan.return_value = {"duration": 1}
        run_feed.return_value = {"videos": 2, "likes": 1, "comments": 1, "follows": 0, "like_failures": 0}
        result = target.run_following_feed_engagement(
            MagicMock(), {"id": "acc", "platform": "tiktok"}, self.config, self.conn
        )
        self.assertEqual(result["follows"], 0)
        self.assertEqual(result["videos"], 2)
        run_feed.assert_called_once()

    @patch("platforms.tiktok.target.follow_target_profile", side_effect=["already", "followed"])
    @patch("platforms.tiktok.target.navigate_target_page", return_value=(True, "ok"))
    def test_follow_task_only_opens_profiles_serially(self, navigate, follow):
        config = self.config
        config["platforms"]["tiktok"]["target_engagement"]["handles"] = ["brand", "other"]
        result = target.run_target_follow(
            MagicMock(), {"id": "acc", "platform": "tiktok"}, config, self.conn
        )
        self.assertEqual(navigate.call_count, 2)
        self.assertEqual(follow.call_count, 2)
        self.assertEqual(result["follows"], 1)
        self.assertEqual(result["videos"], 0)
        self.assertEqual(result["comments"], 0)

    def test_follow_task_disabled_and_nonparticipant_do_not_navigate(self):
        settings = self.config["platforms"]["tiktok"]["target_engagement"]
        with patch.object(target, "navigate_target_page") as navigate:
            target.run_target_follow(MagicMock(), {"id": "other"}, self.config, self.conn)
            settings["follow_task_enabled"] = False
            target.run_target_follow(MagicMock(), {"id": "acc"}, self.config, self.conn)
        navigate.assert_not_called()

    def test_following_task_does_not_require_targets_or_open_profiles(self):
        self.config["platforms"]["tiktok"]["target_engagement"]["handles"] = []
        with patch.object(target, "run_following_feed", return_value={"videos": 1}), \
                patch.object(fyp, "load_comments", return_value=["general"]), \
                patch.object(target, "navigate_target_page") as navigate:
            result = target.run_following_feed_engagement(MagicMock(), {"id": "acc"}, self.config, self.conn)
        self.assertEqual(result["status"], "ok")
        navigate.assert_not_called()

    def test_saved_split_configuration_disables_legacy_target_video_pipeline(self):
        with patch.object(target, "navigate_target_page") as navigate:
            target.run_target_engagement(MagicMock(), {"id": "acc"}, self.config, self.conn)
        navigate.assert_not_called()

    def test_shared_feed_loop_never_follows_in_following_mode(self):
        page = MagicMock(url="https://www.tiktok.com/following")
        page.viewport_size = {"width": 1280, "height": 800}
        page.locator.return_value.count.return_value = 1
        page.locator.return_value.nth.return_value.is_visible.return_value = True
        with patch.object(actions, "open_tiktok_feed"), \
                patch.object(actions, "_following_video_state", return_value=("101", False)), \
                patch.object(actions, "human_pause"), patch.object(actions.time, "sleep"), \
                patch.object(actions.time, "time", side_effect=[0, 0, 120]), \
                patch.object(actions.random, "random", return_value=0), \
                patch.object(actions, "try_like_with_detail", return_value=(True, "liked")), \
                patch.object(actions, "try_comment", return_value=True), \
                patch.object(actions, "try_follow") as follow, \
                patch.object(actions, "_scroll_to_next_video"):
            result = actions.fyp_browse(page, duration_minutes=1, feed="following", allow_follows=False,
                                        follows_target=3, like_prob=1, comments_target=1,
                                        comments_pool=["general"], comment_prob=1)
        follow.assert_not_called()
        self.assertEqual((result["videos"], result["likes"], result["comments"], result["follows"]), (1, 1, 1, 0))


class FollowingNavigationTests(unittest.TestCase):
    def make_page(self, label="已关注", href="/following", role="link"):
        page = MagicMock(url="https://www.tiktok.com/foryou")
        empty, entries, navigation, button = MagicMock(), MagicMock(), MagicMock(), MagicMock()
        empty.count.return_value = 0
        entries.count.return_value = 1
        entries.nth.return_value = button
        button.is_visible.return_value = True
        button.get_attribute.return_value = href
        button.click.side_effect = lambda **kw: setattr(page, "url", "https://www.tiktok.com/following")
        page.locator.return_value = empty
        def match_entry(requested_role, **kwargs):
            return entries if requested_role == role and kwargs["name"].fullmatch(label) else empty
        def page_role(requested_role, **kwargs):
            if requested_role == "navigation":
                return navigation
            return match_entry(requested_role, **kwargs) if role == "link" else empty
        page.get_by_role.side_effect = page_role
        navigation.get_by_role.side_effect = match_entry
        return page, button

    @patch.object(actions, "human_pause")
    def test_bilingual_navigation_requires_confirmed_following_route(self, _pause):
        for label in ["Following", "关注", "已关注", "正在关注", "關注", "已關注", "正在關注"]:
            with self.subTest(label=label):
                page, button = self.make_page(label)
                actions.open_tiktok_feed(page, "following")
                button.click.assert_called_once()
                self.assertEqual(page.url, "https://www.tiktok.com/following")

    @patch.object(actions, "human_pause")
    def test_failed_switch_does_not_silently_accept_recommended_feed(self, _pause):
        page, button = self.make_page()
        button.click.side_effect = None
        with self.assertRaisesRegex(RuntimeError, "following_feed_navigation_unconfirmed"):
            actions.open_tiktok_feed(page, "following")

    @patch.object(actions, "human_pause")
    def test_missing_entry_stops_task(self, _pause):
        page, button = self.make_page(label="Other")
        with self.assertRaisesRegex(RuntimeError, "following_feed_entry_not_found"):
            actions.open_tiktok_feed(page, "following")
        button.click.assert_not_called()

    @patch.object(actions, "human_pause")
    def test_navigation_scoped_chinese_button_is_supported(self, _pause):
        page, button = self.make_page(role="button")
        actions.open_tiktok_feed(page, "following")
        button.click.assert_called_once()
        self.assertFalse(any(c.args[0] == "button" for c in page.get_by_role.call_args_list))

    @patch.object(actions, "human_pause")
    def test_following_href_takes_priority_over_translated_label(self, _pause):
        page, button = self.make_page(label="Localized navigation")
        entries = MagicMock()
        entries.count.return_value = 1
        entries.nth.return_value = button
        page.locator.return_value = entries
        actions.open_tiktok_feed(page, "following")
        button.click.assert_called_once()

    @patch.object(actions, "human_pause")
    def test_author_link_named_following_is_not_a_feed_entry(self, _pause):
        for href in ["/@author", "https://other.example/following"]:
            with self.subTest(href=href):
                page, button = self.make_page(href=href)
                with self.assertRaisesRegex(RuntimeError, "following_feed_entry_not_found"):
                    actions.open_tiktok_feed(page, "following")
                button.click.assert_not_called()
                page.get_by_text.assert_not_called()


if __name__ == "__main__":
    unittest.main()
