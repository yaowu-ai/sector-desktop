"""TikTok platform runner."""
import os
import time

from assistant_events import observe_session

from auth_adapters import LoginState, auth_adapter_for_platform
from browser_providers import (
    background_browser_enabled,
    bitbrowser_profile_id,
    provider_for_account,
    set_browser_session_visibility,
    test_cdp_endpoint,
)
from core.runtime import (
    auto_close_profile_enabled,
    clear_auth_intervention_actions,
    emit_browser_preview,
    emit_auth_event,
    log_action,
    redact_runtime_text,
    save_profile_snapshot,
    session_log,
    wait_for_auth_intervention_action,
)
from patchright_runtime import start_sync_playwright
from profile_stats import collect_profile_snapshot
from platforms.base import PlatformRunner
from platforms.registration.base import RegistrationStatus
from platforms.registration.registry import adapter_for_platform
from platforms.tiktok.auth import TikTokAuthAdapter, auto_login_enabled
from platforms.tiktok.fyp import build_fyp_plan, run_tiktok_fyp
from platforms.tiktok.keyword import build_keyword_plan, run_keyword_warmup
from platforms.tiktok.keyword_history import KeywordHistory
from platforms.tiktok.navigation import TIKTOK_FORYOU_URL, navigate_tiktok_page, tiktok_page_path
from platforms.tiktok.register import ensure_tiktok_google_login
from platforms.tiktok.target import run_following_feed_engagement, run_target_engagement, run_target_follow


class TikTokRunner(PlatformRunner):
    platform = "tiktok"
    executable = True

    def run_session(self, account, config, conn, *, task_type=None):
        return run_session(account, config, conn, task_type=task_type)


def classify_tiktok_network_error(exc):
    text = f"{type(exc).__name__}: {exc}".lower()
    for category in ("proxy_failed", "connection_reset", "timeout", "dns", "network_error"):
        if f"category={category}" in text:
            return category
    if "err_proxy_connection_failed" in text or "proxy" in text or "tunnel" in text or "socks" in text:
        return "proxy_failed"
    if "err_connection_reset" in text or "connection reset" in text:
        return "connection_reset"
    if (
        "err_name_not_resolved" in text
        or "dns" in text
        or "name or service not known" in text
        or "nodename nor servname" in text
        or "getaddrinfo" in text
    ):
        return "dns"
    if "timeout" in text or "timed out" in text:
        return "timeout"
    if "net::err_" in text or "navigation failed" in text:
        return "network_error"
    return None


def tiktok_network_error_detail(exc, action="navigation"):
    detail = redact_runtime_text(f"{type(exc).__name__}: {exc}")
    category = classify_tiktok_network_error(exc)
    if category:
        return f"TikTok {action} failed: category={category}; detail={detail}"
    return f"TikTok {action} failed: detail={detail}"


def requested_tiktok_task():
    value = os.environ.get("AM_TASK_TYPE", "").strip().lower()
    aliases = {
        "tiktok_publish": "publish",
        "tiktok_publish_verify": "publish_verify",
        "warmup": "fyp",
        "target": "target_engagement",
        "follow": "target_follow",
        "target_follow": "target_follow",
        "following": "following_feed_engagement",
        "following_feed": "following_feed_engagement",
        "following_feed_engagement": "following_feed_engagement",
        "register": "tiktok_register",
        "registration": "tiktok_register",
    }
    value = aliases.get(value, value)
    if value in {"fyp", "keyword", "target_engagement", "target_follow", "following_feed_engagement", "tiktok_register", "full", "publish", "publish_verify"}:
        return value
    if value:
        raise ValueError(f"Unsupported TikTok task: {value}")
    return "full"


def choose_tiktok_page(context):
    fallback = None
    existing = None
    for page in context.pages:
        url = page.url or ""
        path = tiktok_page_path(url)
        if path == "/foryou":
            page.bring_to_front()
            return page
        if path is not None and existing is None:
            existing = page
        if fallback is None and "console.bitbrowser.net" not in url:
            fallback = page

    # Leave login and verification pages to the authentication flow.
    if existing and (tiktok_page_path(existing.url) or "").startswith(("/login", "/verify", "/captcha")):
        existing.bring_to_front()
        return existing
    page = existing or fallback or (context.pages[0] if context.pages else context.new_page())
    try:
        navigate_tiktok_page(page)
    except Exception as exc:
        raise RuntimeError(tiktok_network_error_detail(exc)) from exc
    page.bring_to_front()
    return page


def _legacy_visible_count(page, selector, timeout=800):
    try:
        locator = page.locator(selector)
        count = locator.count()
        visible = 0
        for index in range(min(count, 5)):
            if locator.nth(index).is_visible(timeout=timeout):
                visible += 1
        return visible
    except Exception:
        return 0


def _legacy_detect_login_state(page):
    """Return (is_logged_in, detail) for the current TikTok page."""
    try:
        page.goto(TIKTOK_FORYOU_URL, timeout=60000)
        page.wait_for_load_state("domcontentloaded", timeout=30000)
        time.sleep(3)
    except Exception as exc:
        return False, tiktok_network_error_detail(exc)

    url = page.url or ""
    if any(marker in url.lower() for marker in ("/login", "login?")):
        return False, f"redirected to login page: {url}"

    logged_in_markers = [
        '[data-e2e="profile-icon"]',
        '[data-e2e="nav-profile"]',
        'a[href*="/upload"]',
        'button[aria-label*="Like" i]',
        '[data-e2e="feed-follow"]',
        '[data-e2e="comment-icon"]',
    ]
    login_markers = [
        '[data-e2e="top-login-button"]',
        '[data-e2e="login-button"]',
        'button:has-text("Log in")',
        'button:has-text("登录")',
        'button:has-text("登入")',
        'text=/Log in to TikTok/i',
        'text=/Sign up for TikTok/i',
        'text=/登录 TikTok/i',
    ]

    logged_in_hits = sum(_legacy_visible_count(page, selector) for selector in logged_in_markers)
    login_hits = sum(_legacy_visible_count(page, selector) for selector in login_markers)

    if login_hits and not logged_in_hits:
        return False, "login prompt detected"
    if logged_in_hits:
        return True, f"interactive TikTok controls detected ({logged_in_hits})"

    try:
        title = page.title(timeout=1000)
    except Exception:
        title = ""
    return False, f"unable to confirm login state; url={url}; title={title}"


def detect_login_state(page):
    """Compatibility wrapper returning (is_logged_in, detail)."""
    result = TikTokAuthAdapter().ensure_logged_in(page, {}, {})
    return result.logged_in, result.summary()


def ensure_tiktok_authenticated(page, account, config, conn, session=None,
                                publish_store=None, publish_record_id=None):
    account_id = account["id"]
    platform = account.get("platform", "tiktok")
    adapter = auth_adapter_for_platform(platform)
    clear_auth_intervention_actions(account_id)

    while True:
        auth_result = adapter.ensure_logged_in(page, account, config)
        detail = auth_result.summary()
        emit_auth_event(
            account_id,
            platform,
            auth_result.state.value,
            auth_result.detail,
            url=auth_result.url,
            reason=auth_result.intervention.reason if auth_result.intervention else auth_result.state.value,
        )
        if auth_result.state == LoginState.LOGGED_IN:
            if publish_store is not None:
                row = publish_store.record(publish_record_id)
                if row['status'] == 'intervention_required':
                    publish_store.transition(publish_record_id,('intervention_required',),'running','authenticating')
            log_action(conn, platform, account_id, "login_check", "ok", detail)
            return auth_result

        log_action(conn, platform, account_id, "login_check", auth_result.state.value, detail)
        if (
            auth_result.state in {LoginState.LOGIN_PAGE, LoginState.LOGGED_OUT}
            and auto_login_enabled(account)
            and auth_result.error_code != "AUTH_TIKTOK_CREDENTIAL_MISSING"
        ):
            session_log(
                f"{account_id} | AUTH GOOGLE | login page detected; trying Google login recovery",
                platform,
            )
            auth_result = ensure_tiktok_google_login(page, account, config, conn, platform)
            detail = auth_result.summary()
            emit_auth_event(
                account_id,
                platform,
                auth_result.state.value,
                auth_result.detail,
                url=auth_result.url,
                reason=auth_result.intervention.reason if auth_result.intervention else auth_result.state.value,
            )
            log_action(conn, platform, account_id, "login_check", auth_result.state.value, detail)
            return auth_result
        if auth_result.state not in {
            LoginState.MFA,
            LoginState.CAPTCHA,
            LoginState.SECURITY_CHECK,
        }:
            return auth_result

        session_log(
            f"{account_id} | AUTH WAIT | state={auth_result.state.value}; manual intervention required",
            platform,
        )
        if publish_store is not None:
            publish_store.transition(publish_record_id,('running',),'intervention_required','authenticating')
        if session is not None and background_browser_enabled():
            set_browser_session_visibility(session, visible=True)
        action = wait_for_auth_intervention_action(account_id)
        if action == "continue":
            if session is not None and background_browser_enabled():
                set_browser_session_visibility(session, visible=False)
            session_log(f"{account_id} | AUTH CONTINUE | rechecking login state", platform)
            continue
        if action == "skip":
            session_log(f"{account_id} | AUTH SKIP | user skipped current account", platform)
            return auth_result
        raise RuntimeError("stopped by user during auth intervention")


@observe_session
def run_session(account, config, conn, *, task_type=None):
    task_type = requested_tiktok_task() if task_type is None else task_type
    if task_type not in {"keyword", "scheduler_keyword"}:
        return _run_session(account, config, conn, task_type)
    scheduled = task_type == "scheduler_keyword"
    plan = build_keyword_plan(account, config, conn, scheduled=scheduled)
    history = KeywordHistory(conn, plan["profile"], "scheduler" if scheduled else "manual")
    plan["history"] = history
    result = {}
    try:
        result = _run_session(account, config, conn, "keyword", plan)
        result["task_run_id"] = history.run_id
        return result
    finally:
        history.finish(result)


def _run_session(account, config, conn, task_type, plan=None):
    account_id = account["id"]
    platform = account.get("platform", "tiktok")
    scheduled = task_type in {"scheduler_fyp", "scheduler_following_feed_engagement"}
    if task_type == "tiktok_register":
        return run_tiktok_registration(account, config, conn)
    if task_type in {"publish", "publish_verify"}:
        return run_tiktok_publication_session(account, config, conn, task_type)

    if task_type in {"fyp", "full"} or scheduled:
        plan = build_fyp_plan(account, config)
    if plan is not None:
        plan["attempted_likes"] = set()
        plan["attempted_reposts"] = set()
    duration = plan["duration"] if plan else 0.0

    summary = {
        "account_id": account_id,
        "platform": platform,
        "task_type": task_type,
        "status": "unknown",
        "videos": 0,
        "likes": 0,
        "like_failures": 0,
        "follows": 0,
        "comments": 0,
        "reposts": 0,
        "repost_failures": 0,
        "target_videos": 0,
        "target_likes": 0,
        "target_comments": 0,
        "target_follows": 0,
        "following_outcome": "skipped",
        "following_videos": 0,
        "following_likes": 0,
        "following_comments": 0,
        "following_like_failures": 0,
        "following_reposts": 0,
        "following_repost_failures": 0,
        "duration_target_min": round(duration, 1),
        "duration_actual_min": 0.0,
        "error": None,
        "profile_collection_status": None,
        "profile_collection_error": None,
        "profile_snapshot": None,
        "profile_snapshot_id": None,
        "profile_snapshot_save_error": None,
    }

    provider = provider_for_account(account, config)
    provider.validate_account(account, config)
    profile_id = bitbrowser_profile_id(account)

    if provider.is_open(account, config):
        session_log(f"{account_id} | SKIP | profile already open", platform)
        log_action(conn, platform, account_id, "keyword_session" if task_type == "keyword" else "session",
                   "skip", "profile already open")
        summary["status"] = "skip"
        return summary

    session_log(
        start_session_detail(account_id, task_type, plan, provider.name),
        platform,
    )
    log_action(conn, platform, account_id, "open", "start", f"provider={provider.name}")

    started = time.time()
    session = None
    try:
        session = provider.start_session(account, config)
        cdp_url = session.cdp_endpoint
        emit_browser_preview("opened", account_id, session.profile_id, cdp_url)
        time.sleep(3)
        test_cdp_endpoint(cdp_url, timeout=5)

        playwright_manager, playwright = start_sync_playwright()
        try:
            browser = playwright.chromium.connect_over_cdp(cdp_url)
            ctx = browser.contexts[0]
            page = choose_tiktok_page(ctx)
            if background_browser_enabled():
                set_browser_session_visibility(session, visible=False)

            auth_result = ensure_tiktok_authenticated(page, account, config, conn, session=session)
            login_detail = auth_result.summary()
            if auth_result.state != LoginState.LOGGED_IN:
                summary["status"] = "skip"
                if task_type == "keyword":
                    summary["status"] = "error"
                    summary["end_reason"] = "auth_interrupted"
                    log_action(conn, platform, account_id, "keyword_browse", "error", login_detail)
                summary["error"] = login_detail
                session_log(
                    f"{account_id} | SKIP | TikTok auth state={auth_result.state.value}: {auth_result.detail}",
                    platform,
                )
                browser.close()
                return summary
            if background_browser_enabled():
                set_browser_session_visibility(session, visible=False)

            if task_type in {"fyp", "full"} or scheduled:
                fyp = run_tiktok_fyp(page, account, plan, conn)
                summary.update(fyp)

            if task_type in {"target_engagement", "full"}:
                target = run_target_engagement(page, account, config, conn)
                summary["target_videos"] = target["videos"]
                summary["target_likes"] = target["likes"]
                summary["like_failures"] += target.get("like_failures", 0)
                summary["target_comments"] = target["comments"]
                summary["target_follows"] = target["follows"]
                summary["target_outcome"] = target.get("outcome", "completed")
                summary["target_results"] = target.get("targets", [])
                summary["target_errors"] = target.get("errors", [])
                if target.get("status") == "error":
                    summary["error"] = "; ".join(summary["target_errors"]) or "target_engagement_failed"

            summary["status"] = "ok"
            if task_type == "keyword":
                summary.update(run_keyword_warmup(page, plan, conn))
            if task_type == "scheduler_following_feed_engagement":
                following = run_following_feed_engagement(
                    page, account, config, conn,
                    attempted_likes=plan["attempted_likes"],
                    attempted_reposts=plan["attempted_reposts"],
                )
                summary["following_outcome"] = following.get("outcome", "skipped")
                summary["following_videos"] = following["videos"]
                summary["following_likes"] = following["likes"]
                summary["following_comments"] = following["comments"]
                summary["following_like_failures"] = following.get("like_failures", 0)
                summary["following_reposts"] = following.get("reposts", 0)
                summary["following_repost_failures"] = following.get("repost_failures", 0)
                if following.get("status") == "error":
                    summary["status"] = "error"
                    summary["error"] = "following_feed: " + ("; ".join(following.get("errors", [])) or "failed")
            if task_type in {"target_engagement", "full"} and target.get("status") == "error":
                summary["status"] = "error"
            if task_type == "target_engagement" and target.get("status") == "skip":
                summary["status"] = "skip"
            if task_type == "target_follow":
                target = run_target_follow(page, account, config, conn)
                summary["target_follows"] = target["follows"]
                summary["target_outcome"] = target.get("outcome", "completed")
                summary["target_results"] = target.get("targets", [])
                summary["target_errors"] = target.get("errors", [])
                summary["error"] = "; ".join(summary["target_errors"]) or None
                summary["status"] = target.get("status", "skip")
            if task_type == "following_feed_engagement":
                following = run_following_feed_engagement(page, account, config, conn)
                summary["videos"] = following["videos"]
                summary["likes"] = following["likes"]
                summary["like_failures"] = following.get("like_failures", 0)
                summary["comments"] = following["comments"]
                summary["reposts"] = following.get("reposts", 0)
                summary["repost_failures"] = following.get("repost_failures", 0)
                summary["status"] = following.get("status", "skip")
                summary["target_outcome"] = following.get("outcome", "completed")
                summary["target_errors"] = following.get("errors", [])
                summary["error"] = "; ".join(summary["target_errors"]) or None
            if task_type != "keyword" or summary["status"] == "ok":
                collect_profile_after_task(browser, account, summary, conn)

            browser.close()
        finally:
            playwright_manager.__exit__()
        actual = (time.time() - started) / 60
        summary["duration_actual_min"] = round(actual, 1)
        session_log(
            f"{account_id} | {summary['status'].upper()} | {summary['videos']}v / {summary['likes']}L / "
            f"{summary['like_failures']}LF / {summary['follows']}F / {summary['comments']}C "
            f"(+target {summary['target_videos']}v/{summary['target_likes']}L/"
            f"{summary['target_comments']}C) "
            f"(+following {summary['following_videos']}v/{summary['following_likes']}L/"
            f"{summary['following_comments']}C/{summary['following_reposts']}R "
            f"{summary['following_outcome']}) in {actual:.1f}min",
            platform,
        )
    except Exception as exc:
        summary["status"] = "error"
        summary["error"] = tiktok_network_error_detail(exc, action="session")
        log_action(conn, platform, account_id, "keyword_session" if task_type == "keyword" else "session",
                   "error", summary["error"])
        session_log(f"{account_id} | ERROR | {summary['error']}", platform)
    finally:
        if auto_close_profile_enabled():
            if session is not None:
                close_result = provider.close_session(session, config)
                if close_result is not None:
                    detail = getattr(close_result, "detail", str(close_result))
                    status = getattr(close_result, "status", "ok")
                    session_log(f"{account_id} | CLOSE | {status}: {detail}", platform)
            emit_browser_preview("closed", account_id, profile_id)
            log_action(conn, platform, account_id, "close", "ok")
        else:
            session_log(f"{account_id} | CLOSE SKIP | AM_AUTO_CLOSE_PROFILE=0", platform)

    return summary


def run_tiktok_publication_session(account, config, conn, task_type):
    """Own one publication record before opening any provider session."""
    import json
    from pathlib import Path
    from browser_providers import builtin_user_data_dir, ixbrowser_profile_id
    from platforms.tiktok.publish import run_tiktok_publish
    from platforms.tiktok.publish_store import PublishStore

    store = PublishStore(conn)
    record = store.for_account(os.environ.get('AM_PUBLISH_BATCH_ID',''), account['id'])
    record_id = record['id']
    verify_only = task_type == 'publish_verify'
    if os.environ.get('AM_PUBLISH_RECORD_ID') not in (None, '', record_id):
        raise ValueError('发布记录与执行账号不一致')
    if verify_only:
        if record['status'] != 'pending_confirmation':
            raise ValueError('仅待确认记录可重新核验')
    elif not store.claim(record_id):
        return publication_summary(store.record(record_id), task_type)

    session = None
    provider = None
    manager = None
    browser = None
    try:
        provider = provider_for_account(account,config)
        binding = json.loads(record['profile_binding_json'])
        if provider.name != record['provider']:
            raise ValueError('binding_changed: 浏览器绑定已变化')
        if provider.name == 'builtin_chromium':
            matches = os.path.normcase(str(Path(binding.get('user_data_dir','')).resolve())) == os.path.normcase(str(builtin_user_data_dir(account).resolve()))
        else:
            current = ixbrowser_profile_id(account) if provider.name == 'ixbrowser' else bitbrowser_profile_id(account)
            matches = str(binding.get('profile_id','')) == str(current)
        if not matches:
            raise ValueError('binding_changed: 浏览器绑定已变化')
        provider.validate_account(account,config)
        if not verify_only:
            store.phase(record_id,'opening')
        session = provider.start_session(account,config)
        emit_browser_preview('opened',account['id'],session.profile_id,session.cdp_endpoint)
        test_cdp_endpoint(session.cdp_endpoint,timeout=5)
        manager, playwright = start_sync_playwright()
        # The endpoint check enforces loopback. Let Chrome read the file directly
        # so Patchright does not apply its 50 MiB remote transfer limit.
        browser = playwright.chromium.connect_over_cdp(session.cdp_endpoint, is_local=True)
        page = choose_tiktok_page(browser.contexts[0])
        if not verify_only:
            store.phase(record_id,'authenticating')
        # Existing auth owns continue/skip and browser visibility.
        auth = ensure_tiktok_authenticated(page,account,config,conn,session=session,
                                            publish_store=store if not verify_only else None,
                                            publish_record_id=record_id)
        if auth.state != LoginState.LOGGED_IN:
            current = store.record(record_id)
            unknown = auth.state == LoginState.UNKNOWN
            error_code = ('page_load_failed' if auth.error_code == 'AUTH_TIKTOK_LOAD_FAILED'
                          else 'auth_state_unknown') if unknown else 'auth_required'
            target = 'pending_confirmation' if verify_only else ('failed' if unknown else 'skipped')
            store.transition(record_id,(current['status'],),target,'finished',
                             error_code=error_code,error_detail=redact_runtime_text(auth.summary()))
        else:
            run_tiktok_publish(page,browser,store,record_id,verify_only=verify_only)
    except Exception as exc:
        current = store.record(record_id)
        status = current['status']
        target = 'pending_confirmation' if verify_only or status in {'committing','verifying'} else 'failed'
        if status in {'queued','running','intervention_required','committing','verifying','pending_confirmation'}:
            store.transition(record_id,(status,),target,'finished',
                             error_code='binding_changed' if 'binding_changed' in str(exc) else 'session_failed',
                             error_detail=redact_runtime_text(str(exc)))
    finally:
        if browser is not None:
            try:
                browser.close()
            except Exception:
                pass
        if manager is not None:
            manager.__exit__()
        if session is not None and auto_close_profile_enabled():
            provider.close_session(session,config)
            emit_browser_preview('closed',account['id'],session.profile_id)
    return publication_summary(store.record(record_id),task_type)


def publication_summary(record, task_type):
    return {'account_id':record['account_id'],'platform':'tiktok','task_type':task_type,
            'status':'ok' if record['status']=='verified' else 'error' if record['status']=='failed' else 'skip',
            'publish_status':record['status'],'publish_record_id':record['id'],
            'error':record.get('error_detail'),'videos':0,'duration_actual_min':0}


def collect_profile_after_task(browser, account, summary, conn=None):
    """Collect profile data after successful TikTok work without owning cleanup."""
    account_id = account["id"]
    platform = account.get("platform", "tiktok")
    session_log(f"{account_id} | PROFILE COLLECT | start", platform)
    try:
        snapshot = collect_profile_snapshot(browser, account)
    except Exception as exc:
        snapshot = {
            "account_id": account_id,
            "platform": platform,
            "status": "failed",
            "error": f"{type(exc).__name__}: {exc}",
        }

    status = snapshot.get("status") or "unknown"
    error = snapshot.get("error")
    summary["profile_snapshot"] = snapshot
    summary["profile_collection_status"] = status
    summary["profile_collection_error"] = error
    if conn is not None:
        try:
            summary["profile_snapshot_id"] = save_profile_snapshot(
                conn,
                snapshot,
                task_run_id=summary.get("task_run_id"),
            )
            summary["profile_snapshot_save_error"] = None
        except Exception as exc:
            summary["profile_snapshot_save_error"] = f"{type(exc).__name__}: {exc}"
            session_log(
                f"{account_id} | PROFILE COLLECT SAVE | failed: "
                f"{redact_runtime_text(summary['profile_snapshot_save_error'])}",
                platform,
            )

    if status == "success":
        session_log(profile_collection_success_detail(account_id, snapshot), platform)
    else:
        detail = redact_runtime_text(error or "unknown error")
        session_log(f"{account_id} | PROFILE COLLECT | {status}: {detail}", platform)
    return snapshot


def profile_collection_success_detail(account_id, snapshot):
    handle = snapshot.get("handle") or "unknown"
    following = snapshot.get("following")
    followers = snapshot.get("followers")
    likes = snapshot.get("likes")
    liked = snapshot.get("liked")
    activity = snapshot.get("activity") or {}
    evidence = activity.get("comment_publish_evidence", "unknown")
    return (
        f"{account_id} | PROFILE COLLECT | success handle=@{handle} "
        f"following={following} followers={followers} likes={likes} "
        f"liked={liked} comment_evidence={evidence} "
        f"reposts={snapshot.get('reposts')} reposts_loaded={snapshot.get('reposts_loaded')} "
        f"reposts_status={snapshot.get('reposts_status', 'unknown')}"
    )


def run_tiktok_registration(account, config, conn):
    account_id = account["id"]
    platform = account.get("platform", "tiktok")
    started = time.time()
    summary = {
        "account_id": account_id,
        "platform": platform,
        "task_type": "tiktok_register",
        "status": "unknown",
        "videos": 0,
        "likes": 0,
        "like_failures": 0,
        "follows": 0,
        "comments": 0,
        "target_videos": 0,
        "target_likes": 0,
        "target_comments": 0,
        "target_follows": 0,
        "duration_target_min": 0.0,
        "duration_actual_min": 0.0,
        "error": None,
        "registered_username": None,
    }
    adapter = adapter_for_platform(platform)
    log_action(conn, platform, account_id, "register_auto_start", "start", "task_type=tiktok_register")
    session_log(f"{account_id} | REGISTER AUTO START | task=tiktok_register", platform)
    result = adapter.register(account, config, conn)
    summary["duration_actual_min"] = round((time.time() - started) / 60, 1)
    summary["registered_username"] = result.username
    if result.status == RegistrationStatus.COMPLETE:
        summary["status"] = "ok"
        log_action(
            conn,
            platform,
            account_id,
            "login_check",
            LoginState.LOGGED_IN.value,
            "registration completed and browser session saved",
        )
        log_action(
            conn,
            platform,
            account_id,
            "register_auto_complete",
            "ok",
            result.summary(),
        )
    elif result.status == RegistrationStatus.MANUAL_REQUIRED:
        summary["status"] = "skip"
        summary["error"] = result.summary()
        log_action(
            conn,
            platform,
            account_id,
            "register_auto_manual_required",
            "skip",
            result.summary(),
        )
    else:
        summary["status"] = "error"
        summary["error"] = result.summary()
        log_action(
            conn,
            platform,
            account_id,
            "register_auto_failed",
            "error",
            result.summary(),
        )
    session_log(
        f"{account_id} | REGISTER RESULT | {result.summary()}",
        platform,
    )
    return summary


def start_session_detail(account_id, task_type, plan, provider):
    if plan:
        return (
            f"{account_id} | START | task={task_type} provider={provider} target={plan['duration']:.1f}min "
            f"like_p={plan['like_prob']} follows_max={plan['follows_target']} "
            f"comments_max={plan['comments_target']}"
        )
    return f"{account_id} | START | task={task_type} provider={provider}"
