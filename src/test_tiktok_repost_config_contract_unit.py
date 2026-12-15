import unittest
from pathlib import Path


class RepostConfigContractTests(unittest.TestCase):
    def test_desktop_rust_config_contract_contains_repost_round_trip_and_validation(self):
        source = (Path(__file__).resolve().parents[1] /
                  "desktop/src-tauri/src/commands/config.rs").read_text(encoding="utf-8")
        for token in [
            "following_repost_enabled: Option<bool>",
            "following_repost_probability: Option<f64>",
            "pub following_repost_enabled: bool",
            "pub following_repost_probability: f64",
            'Value::String("following_repost_enabled".to_string())',
            'Value::String("following_repost_probability".to_string())',
            'format!("{}.following_repost_probability", base_path)',
            "following_repost_enabled: target.following_repost_enabled.unwrap_or(false)",
            "following_repost_probability: target.following_repost_probability.unwrap_or(0.0)",
        ]:
            self.assertIn(token, source)

    def test_desktop_types_and_ui_expose_repost_controls(self):
        root = Path(__file__).resolve().parents[1] / "desktop/src"
        types = (root / "services/types.ts").read_text(encoding="utf-8")
        page = (root / "platforms/tiktok/pages/TargetEngagementPage.tsx").read_text(encoding="utf-8")
        self.assertIn("followingRepostEnabled: boolean", types)
        self.assertIn("followingRepostProbability: number", types)
        self.assertIn('name="followingRepostEnabled"', page)
        self.assertIn('name="followingRepostProbability"', page)
        self.assertIn("disabled={!followingFeedEnabled || !followingRepostEnabled}", page)

    def test_stats_reader_has_legacy_column_fallback(self):
        source = (Path(__file__).resolve().parents[1] /
                  "desktop/src-tauri/src/commands/stats.rs").read_text(encoding="utf-8")
        self.assertIn('table_column_exists(conn, "fyp_video_views", "reposted")', source)
        self.assertIn('"COALESCE(reposted, 0)"', source)


if __name__ == "__main__":
    unittest.main()
