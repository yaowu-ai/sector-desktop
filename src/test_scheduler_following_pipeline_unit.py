import asyncio
import os
import unittest
from contextlib import ExitStack
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import assistant_events
from auth_adapters import AuthResult, LoginState
from platforms.tiktok import runner


class ScheduledPipelineTests(unittest.TestCase):
    def setUp(self):
        self.stack = ExitStack()
        self.addCleanup(self.stack.close)
        self.account = {"id": "acc", "platform": "tiktok", "enabled": True}
        self.config = {"platforms": {"tiktok": {"target_engagement": {
            "following_feed_enabled": True, "follow_task_enabled": True, "participants": ["acc"],
        }}}}
        self.page, self.conn = MagicMock(), MagicMock()
        self.provider = MagicMock()
        self.provider.name = "fake"
        self.provider.is_open.return_value = False
        self.provider.start_session.return_value = SimpleNamespace(cdp_endpoint="http://localhost:9222", profile_id="p")
        self.browser = MagicMock()
        self.browser.contexts = [MagicMock()]
        playwright = MagicMock()
        playwright.chromium.connect_over_cdp.return_value = self.browser
        replacements = {
            "build_fyp_plan": {"duration": 1, "like_prob": 0, "follows_target": 0, "comments_target": 0}, "provider_for_account": self.provider,
            "bitbrowser_profile_id": "p", "test_cdp_endpoint": None,
            "start_sync_playwright": (MagicMock(), playwright), "choose_tiktok_page": self.page,
            "background_browser_enabled": False, "auto_close_profile_enabled": True,
            "ensure_tiktok_authenticated": AuthResult(platform="tiktok", state=LoginState.LOGGED_IN, detail="ok"),
            "collect_profile_after_task": None, "emit_browser_preview": None,
            "log_action": None, "session_log": None,
        }
        self.mocks = {key: self.stack.enter_context(patch.object(runner, key, return_value=value))
                      for key, value in replacements.items()}
        self.stack.enter_context(patch.object(runner.time, "sleep"))
        self.stack.enter_context(patch.object(assistant_events, "_append_event"))
        self.fyp = self.stack.enter_context(patch.object(runner, "run_tiktok_fyp", return_value={
            "videos": 8, "likes": 2, "follows": 1, "comments": 1, "like_failures": 0,
        }))
        self.following = self.stack.enter_context(patch.object(runner, "run_following_feed_engagement", return_value={
            "status": "ok", "outcome": "completed", "videos": 3, "likes": 1, "comments": 2,
        }))
        self.target = self.stack.enter_context(patch.object(runner, "run_target_engagement"))
        self.follow = self.stack.enter_context(patch.object(runner, "run_target_follow"))

    def execute(self, task="scheduler_following_feed_engagement"):
        return runner.run_session(self.account, self.config, self.conn, task_type=task)

    def test_two_phases_share_browser_and_keep_independent_counts(self):
        order = MagicMock()
        order.attach_mock(self.fyp, "fyp")
        order.attach_mock(self.following, "following")
        result = self.execute()
        self.assertEqual([c[0] for c in order.mock_calls], ["fyp", "following"])
        self.assertIs(self.fyp.call_args.args[0], self.following.call_args.args[0])
        self.assertEqual(self.following.call_args.args, (self.page, self.account, self.config, self.conn))
        self.assertIs(self.following.call_args.kwargs["attempted_likes"], self.fyp.call_args.args[2]["attempted_likes"])
        self.assertEqual((result["videos"], result["likes"], result["comments"]), (8, 2, 1))
        self.assertEqual((result["following_videos"], result["following_likes"], result["following_comments"]), (3, 1, 2))
        self.provider.start_session.assert_called_once()
        self.provider.close_session.assert_called_once()
        self.target.assert_not_called()
        self.follow.assert_not_called()

    def test_fyp_failure_never_starts_following_and_still_closes_browser(self):
        self.fyp.side_effect = RuntimeError("fyp failed")
        result = self.execute()
        self.assertEqual(result["status"], "error")
        self.following.assert_not_called()
        self.provider.close_session.assert_called_once()

    def test_following_failure_preserves_completed_fyp_result(self):
        self.following.return_value = {"status": "error", "outcome": "failed", "videos": 0,
                                      "likes": 0, "comments": 0, "errors": ["feed entry missing"]}
        result = self.execute()
        self.assertEqual(result["status"], "error")
        self.assertEqual(result["videos"], 8)
        self.assertIn("following_feed: feed entry missing", result["error"])
        self.mocks["collect_profile_after_task"].assert_called_once()
        self.provider.close_session.assert_called_once()

    def test_scheduler_fyp_and_manual_fyp_never_append_following(self):
        for task in ["scheduler_fyp", "fyp"]:
            with self.subTest(task=task):
                self.assertEqual(self.execute(task)["status"], "ok")
        self.following.assert_not_called()
        self.target.assert_not_called()
        self.follow.assert_not_called()

    def test_explicit_task_ignores_inherited_manual_task_environment(self):
        with patch.dict(os.environ, {"AM_TASK_TYPE": "target_follow"}):
            self.assertEqual(self.execute()["status"], "ok")
        self.follow.assert_not_called()

    def test_journal_keeps_following_out_of_fyp_phase(self):
        rows = []
        @assistant_events.observe_fyp
        def browse(page, account, plan, conn):
            return {"videos": plan["videos"]}
        @assistant_events.observe_session
        def session(account, config, conn, **kwargs):
            browse(None, account, {"videos": 8}, conn)
            browse(None, account, {"videos": 3, "feed": "following"}, conn)
            return {"status": "error", "error": "following failed"}
        with patch.object(assistant_events, "_append_event", side_effect=rows.append):
            session(self.account, {}, None, task_type="scheduler_following_feed_engagement")
        completed = [r for r in rows if r["phase"] == "fyp" and r["status"] == "completed"]
        self.assertEqual(len(completed), 1)
        self.assertEqual(completed[0]["metrics"]["videos"], 8)
        self.assertEqual(rows[-1]["status"], "failed")


class SchedulerQuotaTests(unittest.TestCase):
    def setUp(self):
        # Scheduler import otherwise installs a real rotating application log.
        with patch("log_retention.install_scheduler_logging"):
            import scheduler
        self.scheduler = scheduler
        self.environment = patch.dict(os.environ, {
            "AM_DESKTOP_API_BASE_URL": "https://example.invalid/api/desktop",
            "AM_DESKTOP_ACCESS_TOKEN": "fixture", "AM_DEVICE_FINGERPRINT": "fixture",
        })
        self.environment.start()
        self.addCleanup(self.environment.stop)

    def response(self, success=True, code=0):
        return SimpleNamespace(ok=success, json=lambda: {"success": success, "code": code, "desc": "denied"})

    def test_combined_entitlement_reserves_once(self):
        with patch.object(self.scheduler.requests, "post", return_value=self.response()) as post:
            self.assertEqual(self.scheduler.reserve_scheduler_task_quota("acc", "tiktok", include_following=True), (None, True))
        post.assert_called_once()
        self.assertEqual(post.call_args.kwargs["json"]["taskType"], "tiktok_scheduler_following_feed_engagement")

    def test_only_explicit_feature_denial_falls_back_to_normal_fyp_reservation(self):
        with patch.object(self.scheduler.requests, "post", side_effect=[self.response(False, 4023), self.response()]) as post:
            self.assertEqual(self.scheduler.reserve_scheduler_task_quota("acc", "tiktok", include_following=True), (None, False))
        self.assertEqual([c.kwargs["json"]["taskType"] for c in post.call_args_list],
                         ["tiktok_scheduler_following_feed_engagement", "tiktok_scheduler"])

    def test_quota_exhaustion_or_network_uncertainty_never_reserves_again(self):
        for response in [self.response(False, 4291), self.response(False, 4022), TimeoutError("timeout")]:
            with self.subTest(response=response), patch.object(self.scheduler.requests, "post") as post:
                if isinstance(response, Exception):
                    post.side_effect = response
                else:
                    post.return_value = response
                error, following = self.scheduler.reserve_scheduler_task_quota("acc", "tiktok", include_following=True)
                self.assertIsNotNone(error)
                self.assertFalse(following)
                post.assert_called_once()


class SchedulerDispatchTests(unittest.TestCase):
    def run_job(self, *, enabled=True, participant=True, feed_enabled=True, manual_locked=False, fyp_only=False,
                keyword_settings=None):
        with patch("log_retention.install_scheduler_logging"):
            import scheduler
        account = {"id": "acc", "platform": "tiktok", "enabled": True, "scheduled": True}
        initial = {"accounts": [account]}
        current = {"accounts": [{**account, "scheduled": enabled}], "platforms": {"tiktok": {
            "target_engagement": {"following_feed_enabled": feed_enabled, "participants": ["acc"] if participant else []},
        }}}
        if keyword_settings is not None:
            current["platforms"]["tiktok"].update(scheduler={"warmup_type": "keyword"},
                                                   keyword_warmup=keyword_settings)
        stack = ExitStack()
        self.addCleanup(stack.close)
        stack.enter_context(patch.object(scheduler, "load_config", side_effect=[initial, current]))
        stack.enter_context(patch.object(scheduler, "account_provider_name", return_value="builtin_chromium"))
        stack.enter_context(patch.object(scheduler, "is_locked_externally", return_value=manual_locked))
        stack.enter_context(patch.object(scheduler.main_runtime, "record_scheduler_job_started"))
        finish = stack.enter_context(patch.object(scheduler.main_runtime, "record_scheduler_job_finished"))
        acquire = stack.enter_context(patch.object(scheduler, "acquire_lock"))
        release = stack.enter_context(patch.object(scheduler, "release_lock"))
        reserve = stack.enter_context(patch.object(scheduler, "reserve_scheduler_task_quota",
                                                  side_effect=lambda *a, **kw: (None, kw["include_following"] and not fyp_only)))
        run = stack.enter_context(patch.object(scheduler, "run", return_value=[{"status": "ok"}]))
        async def fire():
            with patch.object(scheduler, "session_lock", asyncio.Lock()):
                await scheduler.account_session_task("acc", "fixture-job")
        asyncio.run(fire())
        return current, reserve, run, acquire, release, finish

    def test_latest_snapshot_selects_following_without_reloading_in_runner(self):
        config, reserve, run, acquire, release, finish = self.run_job()
        reserve.assert_called_once_with("acc", "tiktok", include_following=True)
        self.assertIs(run.call_args.kwargs["config_snapshot"], config)
        self.assertEqual(run.call_args.kwargs["task_type"], "scheduler_following_feed_engagement")
        acquire.assert_called_once()
        release.assert_called_once()
        finish.assert_called_once_with("fixture-job", "success", "")

    def test_keyword_schedule_reserves_once_without_other_phases(self):
        settings = {"groups": [dict(id="g", name="Skin", enabled=True, keywords=["skin", "face wash"],
                                     strategy="round_robin", account_ids=["acc"])],
                    "keywords_per_session": [1, 2], "videos_per_keyword": [1, 2],
                    "duration_minutes": [1, 3], "like_probability": 0.3,
                    "follows_per_session": [0, 1], "comment": {"enabled": False}}
        config, reserve, run, _, release, finish = self.run_job(keyword_settings=settings)
        reserve.assert_called_once_with("acc", "tiktok", include_following=False)
        run.assert_called_once_with(account_id="acc", config_snapshot=config, task_type="scheduler_keyword")
        release.assert_called_once()
        self.assertEqual(finish.call_args.args[1], "success")

    def test_keyword_unbound_never_reserves_or_falls_back(self):
        for groups in ([], [dict(id="g", name="Skin", enabled=False, keywords=["one"], account_ids=["acc"])]):
            _, reserve, run, _, release, finish = self.run_job(keyword_settings={"groups": groups})
            reserve.assert_not_called()
            run.assert_not_called()
            release.assert_called_once()
            self.assertEqual(finish.call_args.args[1], "skipped")

    def test_nonparticipant_only_runs_normal_warmup(self):
        _, reserve, run, _, release, _ = self.run_job(participant=False)
        reserve.assert_called_once_with("acc", "tiktok", include_following=False)
        self.assertEqual(run.call_args.kwargs["task_type"], "scheduler_fyp")
        release.assert_called_once()

    def test_disabled_following_switch_keeps_normal_warmup(self):
        _, reserve, run, _, _, _ = self.run_job(feed_enabled=False)
        reserve.assert_called_once_with("acc", "tiktok", include_following=False)
        self.assertEqual(run.call_args.kwargs["task_type"], "scheduler_fyp")

    def test_feature_denial_downgrade_runs_fyp_without_following(self):
        _, reserve, run, _, _, finish = self.run_job(fyp_only=True)
        reserve.assert_called_once_with("acc", "tiktok", include_following=True)
        self.assertEqual(run.call_args.kwargs["task_type"], "scheduler_fyp")
        self.assertEqual(finish.call_args.args[1], "success")

    def test_account_removed_from_schedule_while_queued_does_not_consume_quota(self):
        _, reserve, run, acquire, release, finish = self.run_job(enabled=False)
        reserve.assert_not_called()
        run.assert_not_called()
        acquire.assert_called_once()
        release.assert_called_once()
        self.assertEqual(finish.call_args.args[1], "skipped")

    def test_manual_task_lock_prevents_quota_reservation_and_browser_run(self):
        _, reserve, run, acquire, release, finish = self.run_job(manual_locked=True)
        reserve.assert_not_called()
        run.assert_not_called()
        acquire.assert_not_called()
        release.assert_not_called()
        self.assertEqual(finish.call_args.args[1], "skipped")


class CoreTaskDispatchTests(unittest.TestCase):
    def test_explicit_snapshot_and_task_reach_platform_runner_without_reload(self):
        from core import runner as core_runner
        account = {"id": "acc", "platform": "tiktok", "enabled": True}
        config = {"accounts": [account]}
        platform_runner, conn = MagicMock(), MagicMock()
        summary = {"account_id": "acc", "status": "ok", "videos": 1, "likes": 0,
                   "follows": 0, "comments": 0, "duration_actual_min": 1}
        platform_runner.run_session.return_value = summary
        with patch.object(core_runner.runtime, "load_config") as load, \
                patch.object(core_runner.runtime, "init_db", return_value=conn), \
                patch.object(core_runner.runtime, "session_log"), \
                patch.object(core_runner, "get_runner", return_value=platform_runner), \
                patch.object(core_runner, "notify_send"):
            result = core_runner.run("acc", task_type="scheduler_fyp", config_snapshot=config)
        load.assert_not_called()
        platform_runner.run_session.assert_called_once_with(account, config, conn, task_type="scheduler_fyp")
        self.assertEqual(result, [summary])
        conn.close.assert_called_once()


if __name__ == "__main__":
    unittest.main()
