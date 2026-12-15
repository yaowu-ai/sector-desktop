"""Bounded, best-effort facts for the read-only operating assistant.

This journal never participates in an account task's result or transaction.
"""
from contextvars import ContextVar
from datetime import datetime
from functools import wraps
import json
import os
from pathlib import Path
import threading
import uuid


MAX_FILE_BYTES = 512 * 1024
MAX_ARCHIVES = 4
_LOCK = threading.Lock()
_RUN = ContextVar('assistant_run', default=None)
_COUNTS = ('videos', 'likes', 'follows', 'comments', 'reposts')


def _append_event(event):
    from core import runtime
    path = Path(runtime.DATA_DIR) / 'assistant-runs.jsonl'
    encoded = (json.dumps(event, ensure_ascii=False, separators=(',', ':')) + '\n').encode('utf-8')
    if not _LOCK.acquire(blocking=False):
        return
    try:
        if path.exists() and path.stat().st_size + len(encoded) > MAX_FILE_BYTES:
            oldest = path.with_name(f'assistant-runs.{MAX_ARCHIVES}.jsonl')
            oldest.unlink(missing_ok=True)
            for index in range(MAX_ARCHIVES - 1, 0, -1):
                source = path.with_name(f'assistant-runs.{index}.jsonl')
                if source.exists():
                    source.replace(path.with_name(f'assistant-runs.{index + 1}.jsonl'))
            path.replace(path.with_name('assistant-runs.1.jsonl'))
        with path.open('ab') as stream:
            stream.write(encoded)
    finally:
        _LOCK.release()


def _emit(context, phase, status, result=None, detail=''):
    try:
        from core.runtime import redact_runtime_text
        row = {**context, 'version': 1, 'phase': phase, 'status': status,
               'ts': datetime.now().isoformat(timespec='milliseconds')}
        if isinstance(result, dict) and phase == 'fyp':
            row['metrics'] = {key: max(0, int(result.get(key, 0))) for key in _COUNTS}
        if detail:
            row['detail'] = redact_runtime_text(str(detail))[:600]
        _append_event(row)
    except Exception:
        pass  # Auxiliary evidence must never fail, retry, or delay an account task.


def _context(account, task_type=None):
    task = os.environ.get('AM_TASK_TYPE', '').strip().lower() if task_type is None else task_type
    task = {'warmup': 'fyp', '': 'full', 'scheduler_fyp': 'full',
            'scheduler_following_feed_engagement': 'full'}.get(task, task)
    if task not in {'fyp', 'full'} or account.get('platform', 'tiktok') != 'tiktok':
        return None
    return {'run_id': uuid.uuid4().hex, 'account_id': str(account['id'])[:128],
            'platform': 'tiktok', 'task_type': task}


def observe_session(function):
    @wraps(function)
    def wrapped(account, config, conn, **kwargs):
        try:
            context = _context(account, kwargs.get('task_type'))
        except Exception:
            context = None
        if context is None:
            return function(account, config, conn, **kwargs)
        token = _RUN.set(context)
        _emit(context, 'session', 'started')
        try:
            result = function(account, config, conn, **kwargs)
            status = {'ok': 'completed', 'error': 'failed', 'skip': 'skipped'}.get(
                result.get('status') if isinstance(result, dict) else None, 'unfinished')
            _emit(context, 'session', status, detail=result.get('error', '') if isinstance(result, dict) else '')
            return result
        except BaseException as error:
            _emit(context, 'session', 'failed', detail=error)
            raise
        finally:
            _RUN.reset(token)
    return wrapped


def observe_fyp(function):
    @wraps(function)
    def wrapped(page, account, plan, conn):
        context = _RUN.get()
        if context is None or (isinstance(plan, dict) and plan.get('feed') == 'following'):
            return function(page, account, plan, conn)
        _emit(context, 'fyp', 'started')
        try:
            result = function(page, account, plan, conn)
            _emit(context, 'fyp', 'completed', result=result)
            return result
        except BaseException as error:
            _emit(context, 'fyp', 'failed', detail=error)
            raise
    return wrapped
