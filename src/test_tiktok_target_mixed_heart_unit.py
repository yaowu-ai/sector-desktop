"""Actual mixed-colour heart snapshot and comment timeout diagnostic regression."""
import unittest
from unittest.mock import MagicMock, patch

from human_mouse import MouseState
from platforms.tiktok import engagement, target_page
from test_tiktok_target_like_persistence_unit import TargetVideoPage


class MixedHeartTests(unittest.TestCase):
    @staticmethod
    def snapshot(pressed="false", coloured=False):
        fills = ["rgb(22, 24, 35)", "rgb(22, 24, 35)", "rgb(255, 255, 255)"]
        if coloured:
            fills.append("color(display-p3 1 0 0.2)")
        return {"pressed": pressed, "label": "2 赞", "text": "2", "marker": "",
                "tag": "BUTTON", "role": None, "fills": fills, "heart_fills": fills}

    def test_unpressed_button_with_mixed_dark_white_layers_is_unliked(self):
        control = MagicMock()
        control.evaluate.return_value = self.snapshot()
        self.assertIs(target_page.toggle_state(control, "like"), False)

    def test_mixed_layers_alone_without_pressed_attribute_are_not_click_authority(self):
        control = MagicMock()
        control.evaluate.return_value = self.snapshot(pressed=None)
        self.assertIsNone(target_page.toggle_state(control, "like"))

    def test_unknown_coloured_layer_still_blocks_unpressed_button(self):
        control = MagicMock()
        control.evaluate.return_value = self.snapshot(coloured=True)
        self.assertIsNone(target_page.toggle_state(control, "like"))

    def test_known_red_heart_conflicting_with_unpressed_attribute_is_not_clicked(self):
        control = MagicMock()
        snapshot = self.snapshot()
        snapshot["heart_fills"] = ["rgb(22, 24, 35)", "rgb(254,44,85)"]
        control.evaluate.return_value = snapshot
        self.assertIsNone(target_page.toggle_state(control, "like"))

    def test_reported_snapshot_can_send_one_like_and_confirm_it(self):
        page = TargetVideoPage()
        original = page.like.evaluate
        def evaluate(script, point=None):
            if "pressed:" in script and not page.liked:
                return self.snapshot()
            return original(script, point)
        with patch.object(page.like, "evaluate", side_effect=evaluate), \
                patch.object(engagement, "target_like_button", return_value=page.like):
            result = engagement._like_target_video(page, MouseState())
        self.assertEqual(result, (True, "liked", True))
        self.assertEqual(page.events.count(("down", "left")), 1)
        self.assertEqual(page.events.count(("up", "left")), 1)
        self.assertEqual(page.events.count(("click", "like")), 1)


class CommentTimeoutDiagnosticTests(unittest.TestCase):
    def test_timeout_retains_call_log_without_proving_dispatch_or_retrying(self):
        page = TargetVideoPage()
        diagnostics = {}
        message = "Timeout 2000ms exceeded. Call log: element intercepts pointer events"
        with patch.object(engagement, "unique_visible", side_effect=[None, None, page.editor, page.post]), \
                patch.object(engagement, "human_pause"), \
                patch.object(page.post, "click", side_effect=TimeoutError(message)) as click:
            result = engagement._comment_on_video_page(page, MouseState(), "hello", diagnostics=diagnostics)
        self.assertFalse(result)
        self.assertIn("element intercepts pointer events", diagnostics.get("error_message", ""))
        self.assertEqual(diagnostics.get("submit_method"), "click")
        self.assertEqual(diagnostics.get("url"), page.url)
        self.assertTrue(diagnostics.get("submission_attempted"))
        click.assert_called_once()
        self.assertEqual(page.comments, [])


if __name__ == "__main__":
    unittest.main()
