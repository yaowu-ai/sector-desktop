import random
import unittest

from platform_config import keyword_warmup_config, warmup_config
from platforms.tiktok.keyword import select_keywords


class KeywordProfileTest(unittest.TestCase):
    def setUp(self):
        self.skin = dict(id="skin", name="护肤", enabled=True, strategy="round_robin",
                         account_ids=["a", "b"], keywords=[" skin ", "", "face wash", "skin", "serum"])
        self.pet = dict(id="pet", name="宠物", enabled=True, strategy="random",
                        account_ids=["c"], keywords=["dog", "cat", "puppy"])
        self.settings = dict(groups=[self.skin, self.pet], keywords_per_session=[2, 2])
        self.config = {"platforms": {"tiktok": {"keyword_warmup": self.settings}},
                       "defaults": {"daily_actions": {"like_probability": 0.3}}}

    def profile(self, account_id):
        return keyword_warmup_config(self.config, {"id": account_id})

    def test_round_robin_isolated_by_account_and_group(self):
        progress = {("a", "skin"): "face wash", ("b", "pet"): "skin"}
        self.assertEqual(select_keywords(self.profile("a"), progress), ["serum", "skin"])
        self.assertEqual(select_keywords(self.profile("b"), progress), ["skin", "face wash"])
        self.assertEqual(progress[("a", "skin")], "face wash")
        self.assertNotIn("groups", self.profile("a"))

    def test_random_without_replacement_caps_to_available_words(self):
        self.settings["keywords_per_session"] = [5, 8]
        picked = select_keywords(self.profile("c"), rng=random.Random(2))
        self.assertCountEqual(picked, ["dog", "cat", "puppy"])

    def test_invalid_bindings_have_no_fallback(self):
        with self.assertRaises(ValueError):
            self.profile("missing")
        with self.assertRaises(ValueError):
            keyword_warmup_config(self.config, {"id": "a", "platform": "instagram"})
        self.pet["account_ids"].append("a")
        with self.assertRaises(ValueError):
            self.profile("a")
        self.skin["enabled"] = False
        with self.assertRaises(ValueError):
            self.profile("b")
        self.pet["keywords"] = [" "]
        with self.assertRaises(ValueError):
            self.profile("c")

    def test_selection_preserves_legacy_warmup(self):
        self.profile("a")["keywords_per_session"][0] = 99
        self.assertEqual(self.settings["keywords_per_session"], [2, 2])
        self.assertEqual(warmup_config(self.config), {"like_probability": 0.3})
        with self.assertRaises(ValueError):
            keyword_warmup_config({"defaults": self.config["defaults"]}, {"id": "a"})


if __name__ == "__main__":
    unittest.main()
