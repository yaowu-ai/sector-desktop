import json
import os
import shutil
import unittest
import uuid
from pathlib import Path
from unittest.mock import patch
from unittest.mock import MagicMock
from types import SimpleNamespace

import assistant_events as events
from core import runtime


class AssistantEventTests(unittest.TestCase):
    def setUp(self):
        parent = Path.cwd() / '.runtime-test' / 'assistant-events'
        parent.mkdir(parents=True, exist_ok=True)
        self.directory = parent / uuid.uuid4().hex
        self.directory.mkdir()
        self.patch = patch.object(runtime, 'DATA_DIR', self.directory)
        self.patch.start()
        self.environment = patch.dict(os.environ, {'AM_TASK_TYPE': 'full'})
        self.environment.start()

    def tearDown(self):
        self.environment.stop()
        self.patch.stop()
        shutil.rmtree(self.directory)

    def records(self):
        return [json.loads(line) for path in self.directory.glob('assistant-runs*.jsonl')
                for line in path.read_text(encoding='utf-8').splitlines()]

    def test_completed_fyp_remains_completed_when_later_target_fails(self):
        @events.observe_fyp
        def browse(page, account, plan, conn):
            return {'videos': 8, 'likes': 2, 'follows': 1, 'comments': 1}

        @events.observe_session
        def run(account, config, conn):
            browse(None, account, None, conn)
            return {'status': 'error', 'error': 'target timeout', 'task_type': 'full'}

        original = run({'id': 'account-a', 'platform': 'tiktok'}, {}, None)
        records = self.records()
        fyp = [row for row in records if row['phase'] == 'fyp']
        self.assertEqual([row['status'] for row in fyp], ['started', 'completed'])
        self.assertEqual(fyp[-1]['metrics']['videos'], 8)
        self.assertEqual(records[-1]['status'], 'failed')
        self.assertEqual(len({row['run_id'] for row in records}), 1)
        self.assertEqual(original['error'], 'target timeout')

    def test_real_runner_and_fyp_keep_phase_evidence_when_target_raises(self):
        from auth_adapters import AuthResult, LoginState
        from platforms.tiktok import runner, fyp
        account = {'id': 'account-a', 'platform': 'tiktok'}
        provider = MagicMock()
        provider.name = 'fake'
        provider.is_open.return_value = False
        provider.start_session.return_value = SimpleNamespace(cdp_endpoint='http://127.0.0.1:9222', profile_id='profile-a')
        browser = MagicMock()
        browser.contexts = [MagicMock()]
        playwright = MagicMock()
        playwright.chromium.connect_over_cdp.return_value = browser
        plan = {'duration': 1, 'like_prob': 0, 'follows_target': 0, 'comments_target': 1,
                'comments_pool': ['hello'], 'comment_prob': 0, 'comment_min_videos': 1}
        with (
            patch.object(runner, 'build_fyp_plan', return_value=plan),
            patch.object(runner, 'provider_for_account', return_value=provider),
            patch.object(runner, 'bitbrowser_profile_id', return_value='profile-a'),
            patch.object(runner, 'test_cdp_endpoint'),
            patch.object(runner.time, 'sleep'),
            patch.object(runner, 'start_sync_playwright', return_value=(MagicMock(), playwright)),
            patch.object(runner, 'choose_tiktok_page', return_value=MagicMock()),
            patch.object(runner, 'background_browser_enabled', return_value=False),
            patch.object(runner, 'auto_close_profile_enabled', return_value=True),
            patch.object(runner, 'ensure_tiktok_authenticated', return_value=AuthResult(
                platform='tiktok', state=LoginState.LOGGED_IN, detail='ok')),
            patch.object(fyp, 'fyp_browse', return_value={'videos': 8, 'likes': 2, 'follows': 1, 'comments': 1}),
            patch.object(fyp, 'log_action'),
            patch.object(runner, 'run_target_engagement', side_effect=RuntimeError('target timeout')),
            patch.object(runner, 'session_log'), patch.object(runner, 'log_action'),
            patch.object(runner, 'emit_browser_preview'),
        ):
            result = runner.run_session(account, {}, MagicMock())
        self.assertEqual(result['status'], 'error')
        provider.close_session.assert_called_once()
        phases = [row for row in self.records() if row['phase'] == 'fyp']
        self.assertEqual(phases[-1]['status'], 'completed')
        self.assertEqual(phases[-1]['metrics']['videos'], 8)
        self.assertEqual(self.records()[-1]['status'], 'failed')

    def test_recording_failure_preserves_original_return_and_cleanup(self):
        original = {'status': 'ok', 'task_type': 'fyp'}
        cleaned = []

        @events.observe_session
        def run(account, config, conn):
            try:
                return original
            finally:
                cleaned.append('closed')

        with patch.object(events, '_append_event', side_effect=OSError('disk full')):
            self.assertIs(run({'id': 'a'}, {}, None), original)
        self.assertEqual(cleaned, ['closed'])

    def test_recording_failure_preserves_original_exception(self):
        original = RuntimeError('browser unavailable')

        @events.observe_session
        def run(account, config, conn):
            raise original

        with patch.object(events, '_append_event', side_effect=OSError('unwritable')):
            with self.assertRaises(RuntimeError) as caught:
                run({'id': 'a'}, {}, None)
        self.assertIs(caught.exception, original)

    def test_non_warmup_tasks_do_not_write_auxiliary_records(self):
        @events.observe_session
        def run(account, config, conn):
            return {'status': 'ok'}

        with patch.dict(os.environ, {'AM_TASK_TYPE': 'publish'}):
            self.assertEqual(run({'id': 'a'}, {}, None), {'status': 'ok'})
        self.assertEqual(self.records(), [])

    def test_rotation_is_bounded_and_sensitive_details_are_redacted(self):
        @events.observe_session
        def run(account, config, conn):
            return {'status': 'error', 'error': 'password=private123 proxy=http://u:secret@host:80'}

        with patch.object(events, 'MAX_FILE_BYTES', 1024):
            for _ in range(30):
                run({'id': 'a'}, {}, None)
        files = list(self.directory.glob('assistant-runs*.jsonl'))
        self.assertLessEqual(len(files), events.MAX_ARCHIVES + 1)
        text = ''.join(path.read_text(encoding='utf-8') for path in files)
        self.assertNotIn('private123', text)
        self.assertNotIn('u:secret@', text)
        self.assertTrue(self.records())


if __name__ == '__main__':
    unittest.main()
