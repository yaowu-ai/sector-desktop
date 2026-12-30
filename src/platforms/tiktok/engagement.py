"""Daily engagement on target TikTok accounts' new videos."""
import random
import re
import time

from core.runtime import redact_runtime_text
from human_mouse import MouseState, human_click_locator
from platforms.tiktok.actions import (
    choose_comment_text,
    human_pause,
    log_comment_source_event,
)
from platforms.tiktok.video_info import capture_active_video_info
from platforms.tiktok.target_page import (
    MAX_PROFILE_SCROLLS, control_diagnostics, navigate_target_page, observe_target_like_events, profile_follow_button,
    recover_target_page, target_like_button, target_like_click_point, target_page_state,
    target_url_matches, toggle_state, unique_visible, video_link_id,
)

COMMENTS_NAME = re.compile(r"^(Comments|评论|評論)(?:\s*\(?\d+\)?)?$", re.I)
LIKE_CONFIRM_SAMPLES = 6
LIKE_CONFIRM_INTERVAL_MS = 500
PROFILE_CONTENT_POLLS = 16
PROFILE_CONTENT_TIMEOUT_S = 8
PROFILE_EMPTY_NAME = re.compile(r"^(No videos yet|No posts yet|暂无作品|暫無作品|暂无视频|暫無影片)[.!。]?$", re.I)
PROFILE_UNAVAILABLE_NAME = re.compile(r"^(This account is private|Account not found|Couldn't find this account|此账号为私密账号|找不到此账号)[.!。]?$", re.I)
PROFILE_VERIFICATION_NAME = re.compile(r"^(Verify you are human|Security verification|请完成验证)[.!。]?$", re.I)
SETTLED_ACTIONS = frozenset({"success", "already_done", "skipped_by_probability", "skipped_by_policy", "not_configured"})
FOLLOW_PREPARE_ATTEMPTS = 3


def _video_id_from_href(href):
    """Extract a TikTok video id from a profile href."""
    m = re.search(r"/video/(\d+)", href or "")
    return m.group(1) if m else None


def fetch_recent_videos(page, handle, max_items=12, scan_limit=60):
    """Recent video ids on @handle's profile, newest-first by snowflake id."""
    if not target_url_matches(page.url, handle):
        opened, reason = navigate_target_page(page, handle)
        if not opened:
            raise RuntimeError(f"target_profile_open_failed reason={reason}")

    # Following can insert a suggested-accounts row above the video grid.
    tab = unique_visible(page.get_by_role("tab", name=re.compile(r"^(Videos|视频|影片)$", re.I)))
    if tab is None:
        tab = unique_visible(page.get_by_text(re.compile(r"^(Videos|视频|影片)$", re.I)))
    # TikTok may keep the selected tab visible while its panel re-renders.
    # Avoid a redundant scroll/click that can time out before we scan videos.
    if tab is not None and tab.get_attribute("aria-selected") != "true":
        tab.scroll_into_view_if_needed(timeout=2000)
        tab.click(timeout=2000)

    deadline = time.monotonic() + PROFILE_CONTENT_TIMEOUT_S
    for attempt in range(PROFILE_CONTENT_POLLS):
        if time.monotonic() >= deadline:
            break
        if not target_url_matches(page.url, handle):
            raise RuntimeError("target_profile_url_changed")
        if unique_visible(page.get_by_text(PROFILE_VERIFICATION_NAME)) is not None:
            raise RuntimeError("target_profile_verification_required")
        if unique_visible(page.get_by_text(PROFILE_UNAVAILABLE_NAME)) is not None:
            raise RuntimeError("target_profile_unavailable")
        anchors = page.locator('a[href*="/video/"]')
        seen = set()
        for i in range(min(anchors.count(), scan_limit)):
            if time.monotonic() >= deadline:
                break
            try:
                vid = video_link_id(anchors.nth(i).get_attribute("href", timeout=500), handle)
                if vid:
                    seen.add(vid)
            except Exception:
                continue
        if seen:
            return sorted(seen, key=int, reverse=True)[:max_items]
        if unique_visible(page.get_by_text(PROFILE_EMPTY_NAME)) is not None:
            return []
        if attempt < MAX_PROFILE_SCROLLS:
            viewport = page.viewport_size or {"width": 1280, "height": 800}
            page.mouse.move(viewport["width"] // 2, viewport["height"] // 2)
            page.mouse.wheel(0, int(viewport["height"] * 0.75))
        if attempt < PROFILE_CONTENT_POLLS - 1:
            page.wait_for_timeout(500)
    raise RuntimeError("target_profile_content_timeout")


def follow_target_profile(page, handle, *, diagnostics=None):
    """Follow @handle from its profile page once."""
    if not target_url_matches(page.url, handle):
        opened, _ = navigate_target_page(page, handle)
        if not opened:
            return "unknown"
    btn, status = _prepare_follow_button(page, handle, diagnostics)
    if status != "ready":
        return status
    try:
        # Locator.click rechecks stability and hit testing immediately before
        # dispatch. Never retry a real toggle if its acknowledgement is lost.
        btn.click(timeout=3000)
    except Exception as exc:
        _control_failure(diagnostics, page, btn, "click_unconfirmed")
        if diagnostics is not None:
            diagnostics["click_error"] = redact_runtime_text(str(exc))[:300]
    human_pause(0.6, 1.5)
    seen_followed = False
    consecutive_followed = 0
    for sample in range(LIKE_CONFIRM_SAMPLES):
        if not target_url_matches(page.url, handle):
            return "fail"
        try:
            btn = profile_follow_button(page, handle)
            state = toggle_state(btn, "follow") if btn is not None else None
        except Exception:
            state = None
        if state is True:
            seen_followed = True
            consecutive_followed += 1
        elif state is False and seen_followed:
            _control_failure(diagnostics, page, btn, "state_reverted")
            return "fail"
        else:
            consecutive_followed = 0
        if sample < LIKE_CONFIRM_SAMPLES - 1:
            page.wait_for_timeout(LIKE_CONFIRM_INTERVAL_MS)
    if consecutive_followed >= 2:
        return "followed"
    _control_failure(diagnostics, page, btn, "state_unconfirmed")
    return "fail"


def _prepare_follow_button(page, handle, diagnostics):
    """Retry only pre-click readiness; resolve the target header afresh each time."""
    btn = None
    for attempt in range(FOLLOW_PREPARE_ATTEMPTS):
        if not target_url_matches(page.url, handle):
            break
        try:
            btn = profile_follow_button(page, handle)
            state = toggle_state(btn, "follow") if btn is not None else None
            if state is True:
                return btn, "already"
            if state is False and btn.is_enabled():
                # A trial performs actionability checks without clicking. It
                # scrolls only when needed and tolerates layout/DOM updates.
                btn.click(trial=True, timeout=2000)
                if not target_url_matches(page.url, handle):
                    break
                state = toggle_state(btn, "follow")
                if state is True:
                    return btn, "already"
                if state is False and btn.is_enabled():
                    return btn, "ready"
        except Exception as exc:
            if diagnostics is not None:
                diagnostics["prepare_error"] = redact_runtime_text(str(exc))[:300]
                diagnostics["prepare_attempts"] = attempt + 1
        if attempt < FOLLOW_PREPARE_ATTEMPTS - 1:
            page.wait_for_timeout(500)
    _control_failure(diagnostics, page, btn, "button_prepare")
    return None, "unknown"


def _target_video_open_state(page, handle, video_id):
    """Confirm navigation landed on the requested target video before actions."""
    return target_page_state(page, handle, video_id)


def _wait_for_control(page, resolve):
    """Allow controls to mount without issuing any interaction or navigation."""
    original_url = page.url
    for sample in range(4):
        if page.url != original_url:
            return None
        try:
            control = resolve()
        except Exception:
            # A re-render can invalidate a read; use the remaining lookup polls.
            control = None
        if page.url != original_url:
            return None
        if control is not None:
            return control
        if sample < 3:
            page.wait_for_timeout(LIKE_CONFIRM_INTERVAL_MS)
    return None


def _control_failure(diagnostics, page, control, phase):
    if diagnostics is not None:
        diagnostics.update(phase=phase, control=control_diagnostics(page, control))


def _confirm_target_like(page, expected_url, diagnostics, *, resolve_like=None):
    """Observe the same video for a short fixed window; never retry a toggle."""
    seen_liked = False
    consecutive_liked = 0
    for _ in range(LIKE_CONFIRM_SAMPLES):
        try:
            page.wait_for_timeout(LIKE_CONFIRM_INTERVAL_MS)
            if page.url != expected_url:
                return False, "video_changed_during_confirmation"
            btn = resolve_like() if resolve_like else target_like_button(page)
            state = toggle_state(btn, "like") if btn is not None else None
        except Exception:
            state = None
        diagnostics["states"].append(state)
        if state is True:
            seen_liked = True
            consecutive_liked += 1
        elif state is False and seen_liked:
            return False, "state_reverted"
        else:
            consecutive_liked = 0
    return (True, "liked") if consecutive_liked >= 2 else (False, "state_unconfirmed")


def _like_target_video(page, mouse_state, *, attempted_likes=None, video_key=None, diagnostics=None,
                       before_click=None, resolve_like=None):
    diagnostics = diagnostics if diagnostics is not None else {}
    diagnostics.update(down_requests=0, up_requests=0, states=[], observed_clicks=None)
    if attempted_likes is not None and video_key in attempted_likes:
        return False, "already_attempted", False
    btn = _wait_for_control(page, resolve_like or (lambda: target_like_button(page)))
    if btn is None:
        _control_failure(diagnostics, page, None, "button_lookup")
        return False, "button_not_found", False
    control = None
    event_probe = None
    attempted = False
    try:
        # Pin the original node: a re-render must not retarget a fresh locator.
        control = btn.element_handle(timeout=1000)
        if control is None:
            _control_failure(diagnostics, page, None, "element_binding")
            return False, "button_not_found", False
        state = toggle_state(control, "like")
        if state is True:
            return False, "already_liked", False
        if state is None or not control.is_enabled():
            _control_failure(diagnostics, page, control, "initial_state")
            return False, "state_unknown", False
        original_url = page.url
        control.scroll_into_view_if_needed(timeout=1000)
        point = target_like_click_point(control)
        if point is None:
            _control_failure(diagnostics, page, control, "hit_test")
            return False, "target_not_interactable", False
        page.mouse.move(point["x"], point["y"])
        mouse_state.update(point["x"], point["y"])
        state = toggle_state(control, "like")
        if state is True:
            return False, "already_liked", False
        if state is None or not control.is_enabled():
            _control_failure(diagnostics, page, control, "before_click")
            return False, "state_unknown", False
        if page.url != original_url or target_like_click_point(control, point) is None:
            return False, "target_changed", False
        try:
            event_probe = observe_target_like_events(control)
        except Exception:
            pass  # Missing diagnostics must not cause another click or block work.
        if before_click is not None:
            before_click()
            if page.url != original_url or target_like_click_point(control, point) is None:
                return False, "target_changed", False
        if attempted_likes is not None:
            attempted_likes.add(video_key)
        attempted = True
        # Mouse down/up each send one protocol command, without locator.click's
        # action retry loop. Always release once, even if down's acknowledgement
        # is lost; never send a second press to compensate for an uncertain result.
        try:
            diagnostics["down_requests"] += 1
            page.mouse.down(button="left")
        finally:
            diagnostics["up_requests"] += 1
            page.mouse.up(button="left")
        liked, reason = _confirm_target_like(page, original_url, diagnostics, resolve_like=resolve_like)
        if not liked:
            _control_failure(diagnostics, page, control, reason)
        return liked, reason, True
    except Exception as exc:
        _control_failure(diagnostics, page, control, "click" if attempted else "preparation")
        diagnostics["error_type"] = type(exc).__name__
        return False, "click_unconfirmed" if attempted else "preparation_failed", attempted
    finally:
        if event_probe is not None:
            try:
                events = event_probe.evaluate("probe => probe.stop()")
                diagnostics["observed_clicks"] = events.get("click")
            except Exception:
                pass
            finally:
                try:
                    event_probe.dispose()
                except Exception:
                    pass
        if control is not None:
            try:
                control.dispose()
            except Exception:
                pass


def _comment_on_video_page(page, mouse_state, text, *, diagnostics=None, before_submit=None):
    """Type and post a comment on an open /video/ page."""
    diagnostics = diagnostics if diagnostics is not None else {}
    diagnostics.update(submitted=False, submission_attempted=False,
                       reason="editor_unavailable", url=str(page.url)[:500])
    original_url = page.url
    tab = unique_visible(page.get_by_role("tab", name=COMMENTS_NAME))
    if tab is None:
        tab = unique_visible(page.get_by_text(COMMENTS_NAME))
    if tab is not None and tab.get_attribute("aria-selected") != "true":
        tab.click(timeout=2000)
    editors = page.locator(
        '[data-e2e="comment-input"] [contenteditable="true"], '
        '[data-e2e="comment-input"][contenteditable="true"], '
        'textarea[placeholder*="comment" i], textarea[placeholder*="评论"], '
        'textarea[placeholder*="評論"]'
    )
    try:
        editors.first.wait_for(state="visible", timeout=2500)
    except Exception:
        return False
    box = unique_visible(editors)
    if box is None:
        return False
    # Do not overwrite an existing draft or submit to an unrelated editor.
    if (box.input_value() if box.evaluate("el => el.tagName === 'TEXTAREA'")
            else box.inner_text(timeout=500)).strip():
        diagnostics["reason"] = "draft_present"
        return False
    human_pause(0.4, 1.0)
    try:
        # Element-bound input avoids page-level key events reaching video shortcuts
        # when the comment editor loses focus during typing.
        box.fill(text, timeout=2500)
        focused = box.evaluate("el => el === document.activeElement || el.contains(document.activeElement)")
        typed = box.input_value() if box.evaluate("el => el.tagName === 'TEXTAREA'") else box.inner_text(timeout=500)
        if not focused or typed.strip() != text.strip():
            diagnostics["reason"] = "input_unconfirmed"
            return False
    except Exception:
        diagnostics["reason"] = "input_failed"
        return False
    human_pause(0.6, 1.5)
    post = unique_visible(page.locator('[data-e2e="comment-post"]'))
    if page.url != original_url:
        diagnostics["reason"] = "page_changed_before_submit"
        return False
    if post is not None:
        if post.get_attribute("aria-disabled") == "true" or not post.is_enabled():
            diagnostics["reason"] = "submit_disabled"
            return False
    # Commit the uncertainty marker before dispatch, including a process crash.
    if before_submit is not None:
        before_submit()
    # `submitted` is retained for progress compatibility; it marks an attempted
    # call, not proof that a browser event or server submission happened.
    diagnostics.update(submitted=True, submission_attempted=True,
                       submit_method="click" if post is not None else "Enter",
                       reason="comment_unconfirmed")
    try:
        if post is not None:
            post.click(timeout=2000)
        else:
            box.press("Enter", timeout=2000)
    except Exception as exc:
        diagnostics.update(reason="submit_unconfirmed", error_type=type(exc).__name__,
                           error_message=redact_runtime_text(str(exc))[:2400],
                           submit_control=control_diagnostics(page, post if post is not None else box))
        return False
    human_pause(1.0, 2.0)
    if page.url != original_url:
        return False
    try:
        remaining = box.input_value() if box.evaluate("el => el.tagName === 'TEXTAREA'") else box.inner_text(timeout=500)
        confirmed = not remaining.strip()
        if confirmed:
            diagnostics["reason"] = "success"
        return confirmed
    except Exception:
        return False


def engage_target_video(
    page, handle, video_id, comment_pool, like_prob=0.9, comment_prob=0.5,
    *, ai_comment_config=None, conn=None, platform="tiktok", account_id=None,
    attempted_likes=None, progress=None, checkpoint=None,
):
    """Open one target video, watch a while, then maybe like/comment."""
    progress = dict(progress or {})
    open_diagnostics = {}
    opened, open_reason = _open_target_video(page, handle, video_id, diagnostics=open_diagnostics)
    if not opened:
        return {
            "opened": False,
            "open_reason": open_reason,
            "liked": False,
            "like_attempted": False,
            "like_reason": "not_attempted",
            "commented": False,
            "comment_attempted": False,
            "open_diagnostics": open_diagnostics,
        }

    viewport = page.viewport_size or {"width": 1280, "height": 800}
    mouse_state = MouseState(viewport["width"] // 2, viewport["height"] // 2)

    time.sleep(random.uniform(5, 15))

    if not target_url_matches(page.url, handle, video_id):
        return {"opened": False, "open_reason": "video_changed", "liked": False, "commented": False}

    liked = False
    like_attempted = False
    like_reason = "not_attempted"
    like_diagnostics = {}
    like_status = progress.get("like_status")
    if like_status in SETTLED_ACTIONS:
        if like_status in {"success", "already_done"}:
            like_reason = "already_liked"
    elif like_prob > 0 and (like_status in {"failed", "unknown"} or random.random() < like_prob):
        liked, like_reason, like_attempted = _like_target_video(
            page, mouse_state, attempted_likes=attempted_likes,
            video_key=(platform, account_id, str(video_id)),
            diagnostics=like_diagnostics,
        )
        like_status = ("success" if liked else "already_done" if like_reason == "already_liked"
                       else "unknown" if not like_attempted or like_reason == "click_unconfirmed" else "failed")
        human_pause(0.5, 1.5)
    else:
        like_status = "skipped_by_probability"

    progress.update(like_status=like_status,
                    liked=bool(progress.get("liked") or liked or like_status == "already_done"))
    if checkpoint is not None:
        checkpoint(progress)

    commented = False
    comment_attempted = False
    ai_comment_config = ai_comment_config or {}
    ai_enabled = bool(ai_comment_config.get("enabled"))
    comment_status = progress.get("comment_status")
    comment_diagnostics = {}
    if comment_status in SETTLED_ACTIONS:
        pass
    elif comment_prob <= 0:
        comment_status = "skipped_by_probability"
    elif not (comment_pool or ai_enabled):
        comment_status = "not_configured"
    # Retry unresolved comments even if a previous submission may have arrived.
    elif (comment_prob > 0 and (comment_status in {"failed", "unknown"} or random.random() < comment_prob)
            and target_url_matches(page.url, handle, video_id)):
        video_info = capture_active_video_info(page) if ai_enabled else {}
        text, source_event = choose_comment_text(comment_pool, video_info, ai_comment_config, platform)
        log_comment_source_event(conn, platform, account_id, source_event)
        # Generation may take a few seconds; never submit onto a different video.
        if text and target_url_matches(page.url, handle, video_id):
            comment_attempted = True
            def before_submit():
                progress["comment_status"] = "unknown"
                if checkpoint is not None:
                    checkpoint(progress)
            commented = _comment_on_video_page(
                page, mouse_state, text, diagnostics=comment_diagnostics, before_submit=before_submit,
            )
            comment_status = ("success" if commented else
                              "unknown" if comment_diagnostics.get("submitted") else "failed")
            human_pause(1.0, 2.5)
        else:
            # The AI/pool decision itself remains unchanged; no automatic posting.
            comment_status = "skipped_by_policy" if source_event.get("reason") == "unsafe_context" else "failed"
            comment_diagnostics["reason"] = "comment_text_or_page_unavailable"
    else:
        comment_status = "skipped_by_probability" if target_url_matches(page.url, handle, video_id) else "failed"

    if liked:
        try:
            btn = target_like_button(page) if target_url_matches(page.url, handle, video_id) else None
            final_state = toggle_state(btn, "like") if btn is not None else None
        except Exception:
            final_state = None
        if final_state is not True:
            liked = False
            phase = "comment" if comment_attempted else "confirmation"
            like_reason = (f"state_reverted_after_{phase}" if final_state is False
                           else f"state_unconfirmed_after_{phase}")
            like_status = "failed" if final_state is False else "unknown"
            if final_state is False:
                progress["liked"] = False

    progress.update(like_status=like_status, comment_status=comment_status,
                    commented=bool(progress.get("commented") or commented))
    if checkpoint is not None:
        checkpoint(progress)

    return {
        "opened": True,
        "liked": liked,
        "like_attempted": like_attempted,
        "like_reason": like_reason,
        "like_diagnostics": like_diagnostics,
        "commented": commented,
        "comment_attempted": comment_attempted,
        "like_status": like_status,
        "comment_status": comment_status,
        "comment_diagnostics": comment_diagnostics,
        "open_diagnostics": open_diagnostics,
    }


def _open_target_video(page, handle, video_id, *, diagnostics=None):
    if target_url_matches(page.url, handle):
        anchors = page.locator('a[href*="/video/"]')
        for i in range(min(anchors.count(), 60)):
            link = anchors.nth(i)
            if video_link_id(link.get_attribute("href", timeout=500), handle) != str(video_id):
                continue
            try:
                link.scroll_into_view_if_needed(timeout=2000)
                # Keep the session on its existing page even for target=_blank links.
                if link.get_attribute("target") == "_blank":
                    break
                link.click(timeout=3000)
                human_pause(3, 6)
                if target_url_matches(page.url, handle, video_id):
                    return recover_target_page(page, handle, video_id)
            except Exception as exc:
                if diagnostics is not None:
                    diagnostics.update(card_error_type=type(exc).__name__, card_error=str(exc)[:400])
                if target_url_matches(page.url, handle, video_id):
                    ready, reason = recover_target_page(page, handle, video_id)
                    if ready or reason == "verification_required":
                        return ready, reason
            break
    for attempt in range(2):
        observation = {}
        result = navigate_target_page(page, handle, video_id, diagnostics=observation)
        if diagnostics is not None:
            diagnostics.setdefault("navigation", []).append(observation)
        if result[0] or result[1] not in {"navigation_failed", "page_recovery_failed"}:
            return result
        if attempt == 0:
            # Recheck a late navigation before sending the one allowed retry.
            ready, reason = target_page_state(page, handle, video_id)
            if ready:
                return True, "ok"
            if reason == "verification_required":
                return False, reason
    return result
