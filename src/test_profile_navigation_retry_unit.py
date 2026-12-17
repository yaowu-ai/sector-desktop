import unittest
from unittest.mock import MagicMock, patch

import profile_stats


NAVIGATION_ERROR = "Locator.all: Execution context was destroyed, most likely because of a navigation."


class ProfileNavigationRetryTests(unittest.TestCase):
    def page(self):
        return MagicMock(url="https://www.tiktok.com/@owner")

    def test_login_navigation_lookup_recovers_and_relocates(self):
        page = self.page()
        link = MagicMock()
        link.get_attribute.return_value = "/@owner"
        page.get_by_role.return_value.all.side_effect = [RuntimeError(NAVIGATION_ERROR), [link]]
        self.assertEqual(profile_stats.logged_in_handle(page, 1), "owner")
        self.assertEqual(page.get_by_role.call_count, 2)
        page.wait_for_load_state.assert_called_once()
        page.goto.assert_not_called()

    def test_statistics_lookup_recovers_from_destroyed_context(self):
        page = self.page()
        heading = MagicMock()
        heading.inner_text.return_value = "1 Following 2 Followers 3 Likes"
        page.get_by_role.return_value.all.side_effect = [RuntimeError(NAVIGATION_ERROR), [heading]]
        with patch.object(profile_stats, "assert_own_profile_identity") as verify:
            result = profile_stats.read_stats(page, 1, own_profile=True)
        self.assertEqual((result["following"], result["followers"], result["likes"]), (1, 2, 3))
        self.assertEqual(page.get_by_role.call_count, 2)
        verify.assert_called_once_with(page, "owner", 1)

    def test_navigation_read_failures_stop_after_three_attempts(self):
        page = self.page()
        page.get_by_role.return_value.all.side_effect = RuntimeError(NAVIGATION_ERROR)
        with self.assertRaisesRegex(RuntimeError, "context was destroyed"):
            profile_stats.logged_in_handle(page, 1)
        self.assertEqual(page.get_by_role.call_count, 3)
        self.assertEqual(page.wait_for_load_state.call_count, 2)

    def test_closed_browser_is_not_retried(self):
        page = self.page()
        page.get_by_role.return_value.all.side_effect = RuntimeError("Target page, context or browser has been closed")
        with self.assertRaisesRegex(RuntimeError, "closed"):
            profile_stats.logged_in_handle(page, 1)
        page.get_by_role.assert_called_once()
        page.wait_for_load_state.assert_not_called()

    def test_identity_change_during_statistics_recovery_is_rejected(self):
        page = self.page()
        def interrupted():
            page.url = "https://www.tiktok.com/@other"
            raise RuntimeError(NAVIGATION_ERROR)
        page.get_by_role.return_value.all.side_effect = interrupted
        with self.assertRaises(profile_stats.ProfileIdentityMismatch):
            profile_stats.read_stats(page, 1)
        self.assertEqual(page.get_by_role.call_count, 1)

    def test_profile_url_is_rechecked_after_login_identity_read(self):
        page = self.page()
        def identity(*args):
            page.url = "https://www.tiktok.com/@other"
            return "owner"
        with patch.object(profile_stats, "logged_in_handle", side_effect=identity):
            with self.assertRaises(profile_stats.ProfileIdentityMismatch):
                profile_stats.assert_own_profile_identity(page, "owner", 1)

    def test_login_change_during_statistics_retry_prevents_further_read(self):
        page = self.page()
        page.get_by_role.return_value.all.side_effect = RuntimeError(NAVIGATION_ERROR)
        with patch.object(profile_stats, "assert_own_profile_identity",
                          side_effect=profile_stats.ProfileIdentityMismatch("account switched")):
            with self.assertRaises(profile_stats.ProfileIdentityMismatch):
                profile_stats.read_stats(page, 1, own_profile=True)
        self.assertEqual(page.get_by_role.call_count, 1)

    def test_exhaustion_keeps_failed_snapshot_without_inventing_zero(self):
        page = self.page()
        page.get_by_role.return_value.all.side_effect = RuntimeError(NAVIGATION_ERROR)
        with patch.object(profile_stats, "collect", side_effect=lambda *a, **k: profile_stats.logged_in_handle(page, 1)):
            result = profile_stats.collect_profile_snapshot(MagicMock(), {"id": "acc"}, timeout=1)
        self.assertEqual(result["status"], "failed")
        self.assertIn("context was destroyed", result["error"])
        self.assertNotIn("followers", result)
        self.assertNotIn("reposts", result)

    def test_reposts_dom_recovers_without_treating_missing_context_as_zero(self):
        page = self.page()
        page.get_by_role.return_value.all.return_value = [MagicMock()]
        with patch.object(profile_stats, "read_reposts_dom", side_effect=[
            RuntimeError(NAVIGATION_ERROR), {"tab": True},
            {"tab": True, "selected": True, "ids": ["101"], "end": True},
        ]), patch.object(profile_stats, "assert_own_profile_identity") as verify:
            result = profile_stats.read_reposts(page, 1, own_profile=True)
        self.assertEqual(result["reposts"], 1)
        verify.assert_called_once_with(page, "owner", 1)

    def test_reposts_tab_locator_is_reacquired_after_navigation(self):
        page = self.page()
        tab = MagicMock()
        page.get_by_role.return_value.all.side_effect = [RuntimeError(NAVIGATION_ERROR), [tab]]
        with patch.object(profile_stats, "read_reposts_dom", side_effect=[
            {"tab": True}, {"tab": True, "selected": True, "ids": [], "empty": True},
        ]), patch.object(profile_stats, "assert_own_profile_identity") as verify:
            result = profile_stats.read_reposts(page, 1, own_profile=True)
        self.assertEqual(result["reposts"], 0)
        self.assertEqual(result["reposts_status"], "empty")
        tab.click.assert_called_once()
        verify.assert_called_once_with(page, "owner", 1)

    def test_explicit_public_profile_statistics_remain_supported(self):
        page = self.page()
        heading = MagicMock()
        heading.inner_text.return_value = "1 Following 2 Followers 3 Likes"
        page.get_by_role.return_value.all.side_effect = [RuntimeError(NAVIGATION_ERROR), [heading]]
        with patch.object(profile_stats, "assert_own_profile_identity") as verify:
            result = profile_stats.read_stats(page, 1)
        self.assertEqual(result["followers"], 2)
        verify.assert_not_called()


if __name__ == "__main__":
    unittest.main()
