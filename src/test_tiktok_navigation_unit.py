import unittest
from unittest.mock import MagicMock, patch

from bitbrowser import BitBrowserClient
from ixbrowser import IXBrowserClient
from platforms.tiktok.actions import open_tiktok_feed
from platforms.tiktok.navigation import navigate_tiktok_page
from platforms.tiktok.runner import choose_tiktok_page


FOR_YOU = "https://www.tiktok.com/foryou"
EXPLORE = "https://www.tiktok.com/explore"


class TikTokStartupTests(unittest.TestCase):
    @patch("bitbrowser.requests.post")
    def test_bitbrowser_profile_start_page_is_platform_specific(self, post):
        post.return_value.json.return_value = {"success": True, "data": {"id": "1"}}
        client = BitBrowserClient()
        for name in ("tiktok_1", "instagram_1", "whatsapp_1", "douyin_1"):
            with self.subTest(name=name):
                client.create_browser(name, "http", "127.0.0.1", 8080)
                payload = post.call_args.kwargs["json"]
                self.assertEqual(payload.get("url"), FOR_YOU if name == "tiktok_1" else None)

    def test_ixbrowser_profile_starts_on_for_you(self):
        sdk = MagicMock()
        sdk.create_profile.return_value = {"profile_id": 11}
        with patch("ixbrowser.Profile"), patch("ixbrowser.Preference"), patch("ixbrowser.Proxy"):
            IXBrowserClient(sdk_client=sdk).create_browser("tiktok_1")
        sdk.create_profile.call_args.args[0].set_custom_page.assert_called_once_with(FOR_YOU)

    def test_existing_for_you_tab_wins_over_explore(self):
        explore = MagicMock(url=EXPLORE)
        feed = MagicMock(url=FOR_YOU + "/?lang=en")
        self.assertIs(choose_tiktok_page(MagicMock(pages=[explore, feed])), feed)
        feed.bring_to_front.assert_called_once()
        feed.goto.assert_not_called()
        explore.bring_to_front.assert_not_called()

    def test_restored_explore_tab_is_navigated_to_for_you(self):
        explore = MagicMock(url=EXPLORE)
        context = MagicMock(pages=[MagicMock(url="about:blank"), explore])
        self.assertIs(choose_tiktok_page(context), explore)
        self.assertEqual(explore.goto.call_args.args[0], FOR_YOU)

    def test_login_page_is_left_to_authentication(self):
        login = MagicMock(url="https://www.tiktok.com/login/phone-or-email")
        self.assertIs(choose_tiktok_page(MagicMock(pages=[login])), login)
        login.goto.assert_not_called()

    @patch("platforms.tiktok.actions.human_pause")
    def test_for_you_retries_an_explore_redirect_once(self, _pause):
        page = MagicMock(url=EXPLORE)
        arrivals = iter([EXPLORE + "?lang=en", FOR_YOU + "/?lang=en"])
        page.goto.side_effect = lambda *args, **kwargs: setattr(page, "url", next(arrivals))
        open_tiktok_feed(page)
        self.assertEqual([call.args[0] for call in page.goto.call_args_list], [FOR_YOU, FOR_YOU])

    @patch("platforms.tiktok.actions.human_pause")
    def test_wrong_feed_stops_and_login_is_not_retried(self, _pause):
        for url, attempts in [(EXPLORE, 2), ("https://www.tiktok.com/", 2),
                              ("https://www.tiktok.com/login", 1), ("https://example.com/foryou", 1)]:
            with self.subTest(url=url):
                page = MagicMock(url=url)
                with self.assertRaisesRegex(RuntimeError, "foryou_feed_navigation_unconfirmed"):
                    open_tiktok_feed(page)
                self.assertEqual(page.goto.call_count, attempts)


class TikTokNavigationTests(unittest.TestCase):
    def test_retries_network_failures_up_to_three_times_with_30_second_timeout(self):
        page = MagicMock(name="page")
        page.goto.side_effect = [
            Exception("net::ERR_SOCKS_CONNECTION_FAILED"),
            TimeoutError("navigation timed out"),
            Exception("net::ERR_CONNECTION_RESET"),
            None,
        ]

        result = navigate_tiktok_page(page)

        self.assertIs(result, page)
        self.assertEqual(page.goto.call_count, 4)
        self.assertEqual(
            [call.kwargs["timeout"] for call in page.goto.call_args_list],
            [30000, 30000, 30000, 30000],
        )

    def test_does_not_retry_non_network_navigation_errors(self):
        page = MagicMock(name="page")
        page.goto.side_effect = Exception("page was closed")

        with self.assertRaisesRegex(Exception, "page was closed"):
            navigate_tiktok_page(page)

        page.goto.assert_called_once()

    def test_raises_the_final_network_error_after_three_retries(self):
        page = MagicMock(name="page")
        page.goto.side_effect = [
            Exception("net::ERR_SOCKS_CONNECTION_FAILED"),
            Exception("net::ERR_SOCKS_CONNECTION_FAILED"),
            Exception("net::ERR_SOCKS_CONNECTION_FAILED"),
            Exception("net::ERR_SOCKS_CONNECTION_FAILED final"),
        ]

        with self.assertRaisesRegex(Exception, "final"):
            navigate_tiktok_page(page)

        self.assertEqual(page.goto.call_count, 4)

    def test_waits_for_domcontentloaded_with_the_same_30_second_timeout(self):
        page = MagicMock(name="page")

        navigate_tiktok_page(page, wait_for_domcontentloaded=True)

        page.goto.assert_called_once_with(
            'https://www.tiktok.com/foryou', timeout=30000, wait_until='domcontentloaded')
        page.wait_for_load_state.assert_called_once_with(
            "domcontentloaded",
            timeout=30000,
        )


if __name__ == "__main__":
    unittest.main()
