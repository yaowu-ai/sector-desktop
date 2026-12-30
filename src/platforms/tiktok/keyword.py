"""Manual keyword warmup. Planning never consumes rotation progress."""
import json
import os
import random
import time

from core.runtime import log_action
from human_mouse import MouseState
from platform_config import keyword_warmup_config
from platforms.tiktok.actions import _parse_count, choose_comment_text, log_comment_source_event
from platforms.tiktok.engagement import _comment_on_video_page, _like_target_video
from platforms.tiktok.fyp import build_fyp_plan
from platforms.tiktok.keyword_page import (
    DeadlineReached, SearchServerError, SessionInterrupted, check_session, player_state, remaining,
    search_videos, watch_video,
)
from platforms.tiktok.target_page import target_like_button, toggle_state, unique_visible, video_control_scope
from platforms.tiktok.video_info import capture_active_video_info


def select_keywords(profile, last_by_account=None, *, rng=random):
    """Use the last processed word of this account/group, not the last planned word."""
    words = profile["keywords"]
    low, high = profile["keywords_per_session"]
    if not words or not 1 <= low <= high:
        raise ValueError("关键词或每次搜索词数无效")
    count = min(len(words), rng.randint(low, high))
    if profile["strategy"] == "random":
        return rng.sample(words, count)
    if profile["strategy"] != "round_robin":
        raise ValueError("选词策略无效")
    key = (profile["account_id"], profile["group_id"])
    previous = (last_by_account or {}).get(key)
    start = words.index(previous) + 1 if previous in words else 0
    return (words[start:] + words[:start])[:count]


def build_keyword_plan(account, config, conn, *, scheduled=False):
    profile = keyword_warmup_config(config, account)
    confirmed = None if scheduled else os.environ.get("AM_KEYWORD_PROFILE")
    if not account.get("enabled", True) or (confirmed and json.loads(confirmed) != profile):
        raise ValueError("账号或关键词配置已变更，请刷新后重新确认")
    key = (account["id"], profile["group_id"])
    conn.execute("""CREATE TABLE IF NOT EXISTS keyword_rotation (
        account_id TEXT NOT NULL, group_id TEXT NOT NULL, last_word TEXT NOT NULL,
        PRIMARY KEY (account_id, group_id))""")
    last = conn.execute("SELECT last_word FROM keyword_rotation WHERE account_id=? AND group_id=?", key).fetchone()
    words = select_keywords(profile, {key: last[0]} if last else {})
    plan = build_fyp_plan(account, config, warmup={**profile, "fyp_browse_minutes": profile["duration_minutes"]})
    return {**plan, "profile": profile, "words": words}


def _follow_author(page, handle, verify, deadline):
    root = video_control_scope(page, player=verify())
    if root is None:
        return False
    # Restrict follow to the matching author's header, excluding suggested users.
    link = unique_visible(root.locator(
        f'a[href="/@{handle}"], a[href="https://www.tiktok.com/@{handle}"]'
    ).filter(has=page.locator('[data-e2e="browse-username"], [data-e2e="video-author-uniqueid"]')))
    if link is None:
        link = unique_visible(root.locator(
            f'a[href="/@{handle}"], a[href="https://www.tiktok.com/@{handle}"]'))
    if link is None:
        return False
    row = link
    for _ in range(4):
        row = row.locator("xpath=..")
        if row.evaluate("el => ['BODY','HTML'].includes(el.tagName)"):
            return False
        buttons = row.locator('[data-e2e="follow-button"], [data-e2e="browse-follow"], '
                              '[data-e2e="following-button"], [data-e2e="feed-follow"]')
        button = unique_visible(buttons)
        if button is None:
            continue
        if row.locator('a[href*="/@"]').evaluate_all(
                "(links, path) => links.some(a => a.pathname.replace(/\\/$/, '') !== path)", "/@" + handle):
            return False
        pinned = button.element_handle(timeout=remaining(deadline, 800))
        if not pinned or not pinned.is_enabled() or toggle_state(pinned, "follow") is not False:
            return False
        verify()
        pinned.click(timeout=remaining(deadline, 1800))
        for _ in range(5):
            page.wait_for_timeout(remaining(deadline, 300))
            verify()
            current = unique_visible(buttons)
            if current is not None and toggle_state(current, "follow") is True:
                return True
        return False
    return False


def _interact(page, plan, conn, item, deadline, result, attempted_authors, actions, player_token):
    handle, video_id = item
    account_id = plan["profile"]["account_id"]

    def verify():
        state = player_state(page, handle, video_id, deadline)
        if not player_token or state.get("token") != player_token or state.get("error"):
            raise RuntimeError("video_changed")
        return page.locator("video").nth(state["index"])

    mouse = MouseState(0, 0)
    if random.random() < plan["like_prob"]:
        verify()
        liked, reason, attempted = _like_target_video(
            page, mouse, attempted_likes=plan["attempted_likes"], video_key=video_id,
            before_click=verify, resolve_like=lambda: target_like_button(page, player=verify()))
        result["likes"] += int(liked)
        actions["like"] = "ok" if liked else "failed" if attempted else reason
        result["like_failures"] += int(attempted and not liked)
        verify()
    if (result["follows"] < plan["follows_target"] and handle not in attempted_authors
            and random.random() < 0.05):
        verify()
        attempted_authors.add(handle)
        actions["follow"] = "unconfirmed"
        if _follow_author(page, handle, verify, deadline):
            actions["follow"] = "ok"
            result["follows"] += 1
    if result["comments"] >= plan["comments_target"] or random.random() >= plan["comment_prob"]:
        return
    verify()
    actions["comment"] = "threshold"
    if plan["comment_min_videos"]:
        root = video_control_scope(page, player=verify())
        count = unique_visible(root.locator('[data-e2e="comment-count"], [data-e2e="browse-comment-count"]')) if root else None
        if count is None or (_parse_count(count.inner_text(timeout=500)) or 0) < plan["comment_min_videos"]:
            return
    actions["comment"] = "unavailable"
    info = capture_active_video_info(page) if plan["ai_comment"].get("enabled") else {}
    if info.get("video_id") and str(info["video_id"]) != video_id:
        return
    text, event = choose_comment_text(plan["comments_pool"], info, plan["ai_comment"])
    log_comment_source_event(conn, "tiktok", account_id, event)
    if text:
        verify()
        actions["comment"] = "unconfirmed"
        if _comment_on_video_page(page, mouse, text, before_submit=verify):
            actions["comment"] = "ok"
            result["comments"] += 1


def _search(page, word, deadline, target, seen):
    for attempt in range(2):
        try:
            return search_videos(page, word, deadline, target, seen), None
        except (SessionInterrupted, DeadlineReached):
            raise
        except Exception as exc:
            check_session(page, deadline)
            if attempt:
                print(f"[keyword] 搜索失败 {word!r}: {type(exc).__name__}", flush=True)
                return [], "search_server_error" if isinstance(exc, SearchServerError) else "search_failed"


def run_keyword_warmup(page, plan, conn):
    if "history" in plan:
        return _browse(page, plan, conn, plan["history"])
    from platforms.tiktok.keyword_history import KeywordHistory
    history = KeywordHistory(conn, plan["profile"], "manual")
    result = {}
    try:
        result = _browse(page, plan, conn, history)
        return result
    finally:
        history.finish(result)


def _browse(page, plan, conn, history):
    profile = plan["profile"]
    account_id = profile["account_id"]
    result = dict(status="ok", videos=0, likes=0, follows=0, comments=0, like_failures=0,
                  end_reason="keywords_completed", search_failures=0)
    seen, attempted_authors = set(), set()
    deadline = time.monotonic() + plan["duration"] * 60
    plan.setdefault("attempted_likes", set())
    detail = None

    def record(status, word, reason, **values):
        data = dict(run_id=history.run_id, group_id=profile["group_id"], keyword=word, reason=reason, **values)
        log_action(conn, "tiktok", account_id, "keyword_browse", status, json.dumps(data, ensure_ascii=False))

    word = None
    try:
        for word in plan["words"]:
            remaining(deadline)
            history.begin_word(word)
            target = random.randint(*profile["videos_per_keyword"])
            print(f"[keyword] {account_id} 搜索 {word!r}，计划观看 {target} 条", flush=True)
            candidates, failure = _search(page, word, deadline, target, seen)
            if failure:
                result["search_failures"] += 1
                history.end_word(failure)
                record("fail", word, failure)
                continue
            if candidates and detail is None:
                detail = page.context.new_page()
            watched = 0
            for handle, video_id in candidates:
                remaining(deadline)
                if watched >= target:
                    break
                if video_id in seen:
                    history.video(video_id, "duplicate")
                    record("skip", word, "duplicate", video_id=video_id)
                    continue
                seen.add(video_id)
                actions = {}
                reason = "video_error"
                try:
                    seconds = random.choices([2, 4, 6, 8, 12, 20], weights=[3, 4, 4, 3, 2, 1])[0]
                    playback = {}
                    reason = watch_video(detail, handle, video_id, deadline, seconds, diagnostics=playback)
                    if reason != "watched":
                        record("skip", word, reason, video_id=video_id, **playback)
                        continue
                    watched += 1
                    result["videos"] += 1
                    record("ok", word, reason, video_id=video_id)
                    _interact(detail, plan, conn, (handle, video_id), deadline, result, attempted_authors,
                              actions, playback.get("token"))
                    check_session(detail, deadline)
                except (SessionInterrupted, DeadlineReached) as exc:
                    if reason != "watched":
                        reason = "duration_limit" if isinstance(exc, DeadlineReached) else "auth_interrupted"
                    raise
                except Exception as exc:
                    check_session(detail, deadline)
                    record("fail", word, "video_error", video_id=video_id, error=type(exc).__name__)
                finally:
                    history.video(video_id, reason, actions)
            if profile["strategy"] == "round_robin":
                conn.execute("""INSERT INTO keyword_rotation(account_id,group_id,last_word) VALUES(?,?,?)
                    ON CONFLICT(account_id,group_id) DO UPDATE SET last_word=excluded.last_word""",
                             (account_id, profile["group_id"], word))
            reason = "no_results" if not candidates else "target_reached" if watched >= target else "results_exhausted"
            history.end_word(reason)
            record("ok", word, reason, videos=watched)
            print(f"[keyword] {word!r} 有效观看 {watched} 条，{reason}", flush=True)
            if detail is not None:
                detail.close()
                detail = None
    except DeadlineReached:
        result["end_reason"] = "duration_limit"
    except SessionInterrupted as exc:
        result.update(status="error", end_reason="auth_interrupted", error=str(exc))
    finally:
        if detail is not None and not detail.is_closed():
            detail.close()
    if result["end_reason"] == "keywords_completed":
        if result["search_failures"] == len(plan["words"]):
            result.update(status="error", end_reason="search_failed", error="全部关键词搜索失败")
        elif result["search_failures"]:
            result["end_reason"] = "partial_search_failure"
            if not result["videos"]:
                result.update(status="error", error="部分关键词搜索失败，未完成观看")
        elif not result["videos"]:
            result["end_reason"] = "no_eligible_videos"
    record(result["status"], word, result["end_reason"], videos=result["videos"])
    print(f"[keyword] {account_id} 结束 {result['end_reason']}，观看 {result['videos']} 条，"
          f"点赞 {result['likes']}，关注 {result['follows']}，评论 {result['comments']}", flush=True)
    return result
