"""TikTok actions library."""
import random
import re
import time
import uuid
from urllib.parse import urlsplit

from ai_comment import generate_ai_comment, has_video_context, read_api_key_from_env
from core.runtime import log_action, record_fyp_video_view, update_fyp_video_interactions
from human_mouse import MouseState, human_click_locator
from platforms.tiktok.navigation import TIKTOK_FORYOU_URL, tiktok_page_path
from platforms.tiktok.video_info import capture_active_video_info
from platforms.tiktok.target_page import toggle_state

LIKE_BUTTON_SELECTORS = (
    'button[aria-label*="Like" i]',
    'button[aria-label*="\u559c\u6b22"]',
    'button[aria-label*="\u8d5e"]',
    'button[aria-label*="\u8b9a"]',
    'button:has([data-e2e="like-icon"])',
    '[data-e2e="like-icon"]',
)
SHARE_BUTTON_SELECTORS = (
    '[data-e2e="share-icon"]',
    '[data-e2e="share-button"]',
    'button[aria-label*="Share" i]',
    'button[aria-label*="分享"]',
)
SHARE_DIALOG_NAME = re.compile(r"^(Share to|分享至|分享到|分享给|分享給)$", re.I)
REPOST_NAME = re.compile(r"^(Repost|转发|轉發)$", re.I)
REMOVE_REPOST_NAME = re.compile(
    r"^(Remove repost|Undo repost|取消转发|移除转发|取消轉發|移除轉發)$",
    re.I,
)
REPOST_SUCCESS_NAME = re.compile(r"^(Reposted|已转发|已轉發)$", re.I)
FOLLOWING_NO_NEW_RETRIES = 3


def human_pause(min_s=1.0, max_s=3.0):
    time.sleep(random.uniform(min_s, max_s))


def _find_active_button(page, selector):
    """Pick the visible button closest to the viewport centre."""
    candidates = page.locator(selector)
    n = candidates.count()
    if n == 0:
        return None

    viewport = page.viewport_size or {"width": 1280, "height": 800}
    vp_center_y = viewport["height"] / 2

    best_idx = None
    best_dist = float("inf")
    for i in range(n):
        btn = candidates.nth(i)
        try:
            box = btn.bounding_box(timeout=500)
        except Exception:
            continue
        if not box:
            continue
        if box["y"] + box["height"] < 0 or box["y"] > viewport["height"]:
            continue
        center_y = box["y"] + box["height"] / 2
        dist = abs(center_y - vp_center_y)
        if dist < best_dist:
            best_dist = dist
            best_idx = i

    if best_idx is None:
        return None
    return candidates.nth(best_idx)


def _nearest_button(locator):
    try:
        button = locator.locator("xpath=ancestor-or-self::button[1]").first
        if button.count():
            return button
    except Exception:
        pass
    return locator


def _find_active_like_button(page):
    """Find the active video's like control across TikTok DOM variants."""
    for selector in LIKE_BUTTON_SELECTORS:
        btn = _find_active_button(page, selector)
        if btn is not None:
            return _nearest_button(btn)
    return None


def _scroll_to_next_video(page, viewport, mouse_state):
    """Advance to the next video."""
    if random.random() < 0.75:
        x = random.randint(int(viewport["width"] * 0.3), int(viewport["width"] * 0.7))
        y = random.randint(int(viewport["height"] * 0.3), int(viewport["height"] * 0.7))
        page.mouse.move(x, y, steps=random.randint(8, 20))
        mouse_state.update(x, y)
        human_pause(0.2, 0.7)
        page.mouse.wheel(0, viewport["height"] + random.randint(50, 250))
    else:
        page.keyboard.press("ArrowDown")


def try_like_with_detail(page, mouse_state, *, attempted_likes=None):
    """Like the visible video. Returns (success, reason)."""
    btn = _find_active_like_button(page)
    if btn is None:
        return False, "button_not_found"

    try:
        # Pin this node so a changing feed locator cannot click the next video.
        btn = btn.element_handle(timeout=500)
        if btn is None:
            return False, "button_not_found"
        state = toggle_state(btn, "like")
        if state is True:
            if attempted_likes is not None:
                video_id = _feed_like_video_id(btn)
                if video_id is not None:
                    attempted_likes.add(video_id)
            return False, "already_liked"
        if state is not False:
            return False, "state_unknown"
        video_id = _feed_like_video_id(btn)
        if video_id is None:
            return False, "video_identity_unknown"
        if attempted_likes is not None and video_id in attempted_likes:
            return False, "already_attempted"
        # Mark before dispatch: a timeout may occur after a successful click.
        if attempted_likes is not None:
            attempted_likes.add(video_id)
        try:
            btn.click(timeout=2000)
        except Exception:
            pass  # Observe the outcome; never click again to confirm it.
        confirmed = 0
        for _ in range(4):
            time.sleep(0.3)
            current = _find_active_like_button(page)
            if current is None:
                return False, "button_not_found"
            if _feed_like_video_id(current) != video_id:
                return False, "video_changed"
            confirmed = confirmed + 1 if toggle_state(current, "like") is True else 0
            if confirmed >= 2:
                return True, "liked"
        return False, "state_unchanged"
    except Exception:
        return False, "state_unknown"


def _feed_like_video_id(control):
    """Read an unambiguous video id from the same card as the like button."""
    value = control.evaluate("""el => {
      // feedVideoIdentity: avoid document-wide links to unrelated videos.
      if (!el.isConnected) return null;
      for (let root = el, depth = 0; root && depth < 12; root = root.parentElement, depth++) {
        if (['BODY', 'HTML'].includes(root.tagName)) break;
        if (!root.querySelector('video')) continue;
        const ids = new Set();
        for (const attr of ['data-video-id', 'data-item-id']) {
          const id = root.getAttribute(attr);
          if (id && /^\\d+$/.test(id)) ids.add(id);
        }
        for (const link of root.querySelectorAll('a[href*="/video/"]')) {
          try {
            const url = new URL(link.href, location.href);
            const match = url.pathname.match(/^\\/@[^/]+\\/video\\/(\\d+)\\/?$/);
            if (['www.tiktok.com', 'tiktok.com'].includes(url.hostname) && match) ids.add(match[1]);
          } catch (_) {}
        }
        if (ids.size === 1) return [...ids][0];
        if (ids.size > 1) return null;
      }
      return null;
    }""")
    return str(value) if value is not None and str(value).isdigit() else None


def _following_video_state(page):
    """Identify the active Following card independently of detail capture."""
    try:
        control = _find_active_like_button(page)
        if control is None:
            return None, None
        video_id = _feed_like_video_id(control)
        return video_id, toggle_state(control, "like")
    except Exception:
        return None, None


def _find_active_share_button(page, video_id):
    for selector in SHARE_BUTTON_SELECTORS:
        control = _find_active_button(page, selector)
        if control is None:
            continue
        control = _nearest_button(control)
        if _feed_like_video_id(control) == video_id:
            return control
    return None


def _unique_visible(locator, limit=12):
    try:
        visible = [locator.nth(index) for index in range(min(locator.count(), limit))
                   if locator.nth(index).is_visible()]
        return visible[0] if len(visible) == 1 else None
    except Exception:
        return None


def _share_dialog(page):
    dialog = _unique_visible(page.get_by_role("dialog"), limit=6)
    if dialog is not None:
        return dialog
    title = _unique_visible(page.get_by_text(SHARE_DIALOG_NAME), limit=6)
    if title is not None:
        try:
            root = title.locator(
                'xpath=ancestor-or-self::*[@role="dialog" or @aria-modal="true"][1]'
            ).first
            if root.count() and root.is_visible():
                return root
        except Exception:
            pass
    return _unique_visible(
        page.locator(
            '[aria-modal="true"], div[class*="ShareModal"], '
            'div[class*="DivShareContainer"], div[class*="share-modal"]'
        ),
        limit=12,
    )


def _dialog_action(dialog, name):
    control = _unique_visible(dialog.get_by_role("button", name=name), limit=8)
    if control is not None:
        return control
    text = _unique_visible(dialog.get_by_text(name), limit=8)
    if text is None:
        return None
    try:
        clickable = text.locator(
            'xpath=ancestor-or-self::*[self::button or @role="button"][1]'
        ).first
        return clickable if clickable.count() else text
    except Exception:
        return text


def _repost_dialog_state(dialog):
    if dialog is None:
        return "missing", None
    remove = _dialog_action(dialog, REMOVE_REPOST_NAME)
    repost = _dialog_action(dialog, REPOST_NAME)
    if remove is not None and repost is None:
        return "already_reposted", remove
    if repost is not None and remove is None:
        return "available", repost
    return "unknown", None


def _open_repost_dialog(page, share):
    click_failed = False
    try:
        share.click(timeout=2500)
    except Exception:
        click_failed = True
    for _ in range(8):
        state, control = _repost_dialog_state(_share_dialog(page))
        if state in {"available", "already_reposted"}:
            return state, control
        page.wait_for_timeout(250)
    return ("share_click_failed" if click_failed else "repost_not_available"), None


def _close_share_dialog(page):
    try:
        page.keyboard.press("Escape")
    except Exception:
        pass


def _repost_confirmed(page, video_id):
    for _ in range(6):
        toast = _unique_visible(page.get_by_text(REPOST_SUCCESS_NAME), limit=8)
        state, _ = _repost_dialog_state(_share_dialog(page))
        if toast is not None or state == "already_reposted":
            _close_share_dialog(page)
            return True
        page.wait_for_timeout(300)
    share = _find_active_share_button(page, video_id)
    if share is None:
        return False
    state, _ = _open_repost_dialog(page, share)
    _close_share_dialog(page)
    return state == "already_reposted"


def try_repost_with_detail(page, video_id, *, attempted_reposts=None):
    """Repost one Following video at most once and verify without retoggling."""
    if not video_id:
        return False, "video_identity_unknown"
    if attempted_reposts is not None and video_id in attempted_reposts:
        return False, "already_attempted"
    share = _find_active_share_button(page, video_id)
    if share is None:
        return False, "share_button_not_found"
    if attempted_reposts is not None:
        attempted_reposts.add(video_id)
    state, control = _open_repost_dialog(page, share)
    if state == "already_reposted":
        _close_share_dialog(page)
        return False, "already_reposted"
    if state != "available" or control is None:
        _close_share_dialog(page)
        return False, state
    try:
        control.click(timeout=2500)
    except Exception:
        pass  # The click may have landed. Confirm state without clicking again.
    if _repost_confirmed(page, video_id):
        return True, "reposted"
    return False, "state_unconfirmed"


def try_like(page, mouse_state):
    """Like the visible video. Returns True only on a verified state change."""
    success, _reason = try_like_with_detail(page, mouse_state)
    return success


def _follow_icon_d(button):
    """Read the SVG path 'd' attribute on a feed-follow button."""
    try:
        path = button.locator("svg path").first
        if path.count() == 0:
            return ""
        return path.get_attribute("d", timeout=500) or ""
    except Exception:
        return ""


def try_follow(page, mouse_state):
    """Follow the visible video's creator. Verified via SVG path change."""
    btn = _find_active_button(page, '[data-e2e="feed-follow"]')
    if btn is None:
        return False

    d_before = _follow_icon_d(btn)
    if not d_before:
        return False
    if len(d_before) > 200:
        return False

    if not human_click_locator(page, btn, mouse_state):
        return False

    time.sleep(random.uniform(0.5, 1.0))

    btn_after = _find_active_button(page, '[data-e2e="feed-follow"]')
    if btn_after is None:
        return True
    d_after = _follow_icon_d(btn_after)
    return bool(d_after) and d_after != d_before


def _parse_count(text):
    """Parse compact count strings such as '1,234', '12.3K', or '1.2M'."""
    if not text:
        return None
    t = text.strip().upper().replace(",", "")
    mult = 1
    if t.endswith("K"):
        mult, t = 1_000, t[:-1]
    elif t.endswith("M"):
        mult, t = 1_000_000, t[:-1]
    elif t.endswith("B"):
        mult, t = 1_000_000_000, t[:-1]
    try:
        return int(float(t) * mult)
    except ValueError:
        return None


def _active_comment_count(page):
    """Comment count of the active video, or None if unreadable."""
    el = _find_active_button(page, 'strong[data-e2e="comment-count"]')
    if el is None:
        return None
    try:
        return _parse_count(el.inner_text(timeout=500))
    except Exception:
        return None


def _human_type(page, text):
    """Type text char-by-char with human-ish delays."""
    for ch in text:
        page.keyboard.type(ch)
        time.sleep(random.uniform(0.04, 0.18))


def _close_comment_panel(page):
    """Best-effort close of the comment panel so the next video is clean."""
    for sel in ('[data-e2e="comment-close"]', 'button[aria-label*="close" i]'):
        try:
            btn = page.locator(sel).first
            if btn.count() and btn.is_visible():
                btn.click(timeout=1500)
                return
        except Exception:
            pass
    try:
        page.keyboard.press("Escape")
    except Exception:
        pass


def _focus_comment_box(page):
    """Focus the DraftJS comment editor."""
    box = page.locator('[data-e2e="comment-input"] div[contenteditable="true"]').first
    if box.count() == 0:
        box = page.locator('div[contenteditable="true"]').first
    if box.count() == 0:
        return None

    for sel in ('[data-e2e="comment-text"]', '[data-e2e="comment-input"]'):
        try:
            target = page.locator(sel).first
            if target.count():
                target.click(force=True, timeout=2000)
                break
        except Exception:
            pass
    try:
        box.evaluate("el => el.focus()")
    except Exception:
        pass
    return box


def try_comment(page, mouse_state, comment_text, min_comments=1000):
    """Post one comment on the active video if it has enough comments."""
    count = _active_comment_count(page)
    if count is None or count <= min_comments:
        return False

    btn = _find_active_button(page, '[data-e2e="comment-icon"]')
    if btn is None:
        return False
    if not human_click_locator(page, btn, mouse_state):
        return False
    human_pause(1.5, 3.0)

    box = _focus_comment_box(page)
    if box is None:
        _close_comment_panel(page)
        return False
    human_pause(0.4, 1.0)

    _human_type(page, comment_text)
    human_pause(0.6, 1.5)

    posted = False
    post = page.locator('[data-e2e="comment-post"]').first
    if post.count():
        disabled = (post.get_attribute("aria-disabled") in ("true", "")) or (
            post.get_attribute("disabled") is not None
        )
        if not disabled and human_click_locator(page, post, mouse_state):
            posted = True
    if not posted:
        try:
            page.keyboard.press("Enter")
            posted = True
        except Exception:
            posted = False

    human_pause(1.0, 2.0)

    if posted:
        try:
            remaining = (box.inner_text(timeout=500) or "").strip()
            posted = remaining == "" or remaining != comment_text
        except Exception:
            pass

    _close_comment_panel(page)
    return posted


def fyp_browse(
    page,
    duration_minutes=5,
    like_prob=0.35,
    follows_target=1,
    comments_target=0,
    comments_pool=None,
    comment_prob=0.25,
    comment_min_videos=1000,
    progress_every=5,
    conn=None,
    platform="tiktok",
    account_id=None,
    capture_video_info=True,
    video_capture_config=None,
    ai_comment_config=None,
    feed="foryou",
    allow_follows=True,
    attempted_likes=None,
    repost_enabled=False,
    repost_prob=0.0,
    attempted_reposts=None,
):
    """Browse a TikTok feed for approximately ``duration_minutes``.

    ``feed='following'`` uses the same action pipeline as ordinary warmup but
    enters the Following feed first.  Keeping the action loop shared is
    important: the feed task must use the same like/comment confirmation and
    general comment pool as ordinary warmup.
    """
    open_tiktok_feed(page, feed)
    human_pause(3, 6)

    viewport = page.viewport_size or {"width": 1280, "height": 800}
    mouse_state = MouseState(viewport["width"] // 2, viewport["height"] // 2)

    end_time = time.time() + duration_minutes * 60
    video_count = 0
    likes_done = 0
    like_attempts = 0
    like_failure_reasons = {}
    follows_done = 0
    follow_attempts = 0
    comments_done = 0
    comment_attempts = 0
    reposts_done = 0
    repost_attempts = 0
    repost_failure_reasons = {}
    repost_skip_reasons = {}
    comments_pool = comments_pool or []
    video_capture_config = video_capture_config or {}
    ai_comment_config = ai_comment_config or {}
    ai_comment_enabled = bool(ai_comment_config.get("enabled"))
    attempted_likes = set() if attempted_likes is None else attempted_likes
    attempted_reposts = set() if attempted_reposts is None else attempted_reposts
    capture_enabled = bool(capture_video_info and conn is not None and account_id)
    capture_session_id = uuid.uuid4().hex
    capture_records = 0
    capture_failures = 0
    seen_following_videos = set()
    following_no_new = 0
    following_end_reason = "duration_limit"

    while time.time() < end_time:
        if feed == "following":
            parsed = urlsplit(str(page.url))
            if parsed.netloc.lower() not in {"www.tiktok.com", "tiktok.com"} or parsed.path.rstrip("/") != "/following":
                raise RuntimeError("following_feed_left_during_browse")
            video_id, liked_state = _following_video_state(page)
            if (video_id is None or liked_state is not False
                    or video_id in seen_following_videos or video_id in attempted_likes):
                if video_id is not None and liked_state is True:
                    seen_following_videos.add(video_id)
                following_no_new += 1
                if following_no_new > FOLLOWING_NO_NEW_RETRIES:
                    following_end_reason = "no_new_eligible_videos"
                    break
                # Scrolling alone does not prove a transition. Wait for lazy
                # loading, then identify the card again before watching it.
                _scroll_to_next_video(page, viewport, mouse_state)
                human_pause(1, 3)
                continue
            following_no_new = 0
            # Even probability-skipped or failed actions must not cause the
            # same Following video to be watched/commented on again.
            seen_following_videos.add(video_id)
        video_index = video_count + 1
        stored_video_index = video_index
        current_video_info = {}
        watch_time = random.choices(
            [2, 4, 6, 8, 12, 20],
            weights=[3, 4, 4, 3, 2, 1],
        )[0]

        if capture_enabled:
            try:
                current_video_info = capture_active_video_info(
                    page,
                    max_title_length=int(video_capture_config.get("max_title_length", 300)),
                    max_description_length=int(video_capture_config.get("max_description_length", 600)),
                    capture_timeout_ms=int(video_capture_config.get("capture_timeout_ms", 800)),
                )
            except Exception as exc:
                current_video_info = {
                    "capture_status": "failed",
                    "capture_error": str(exc),
                    "raw_source": "failed",
                }
                capture_failures += 1
            info = dict(current_video_info)
            info.update(
                {
                    "session_id": capture_session_id,
                    "video_index": video_index,
                    "watch_seconds": watch_time,
                }
            )
            recorded_video_index = record_fyp_video_view(conn, platform, account_id, info)
            if recorded_video_index:
                stored_video_index = recorded_video_index
                capture_records += 1
            else:
                capture_failures += 1

        time.sleep(watch_time)

        liked_current = False
        followed_current = False
        commented_current = False
        reposted_current = False

        if random.random() < like_prob:
            like_attempts += 1
            liked, reason = try_like_with_detail(page, mouse_state, attempted_likes=attempted_likes)
            if liked:
                likes_done += 1
                liked_current = True
                human_pause(0.3, 1.0)
            elif reason not in {"already_liked", "already_attempted"}:
                like_failure_reasons[reason] = like_failure_reasons.get(reason, 0) + 1
            else:
                like_attempts -= 1  # Already-liked/attempted videos are skips.

        if allow_follows and follows_done < follows_target and random.random() < 0.05:
            follow_attempts += 1
            if try_follow(page, mouse_state):
                follows_done += 1
                followed_current = True
                human_pause(0.5, 1.5)

        if (
            comments_done < comments_target
            and (comments_pool or ai_comment_enabled)
            and random.random() < comment_prob
        ):
            comment_attempts += 1
            text, source_event = choose_comment_text(
                comments_pool,
                current_video_info,
                ai_comment_config,
                platform,
            )
            log_comment_source_event(conn, platform, account_id, source_event)
            if text and try_comment(page, mouse_state, text, min_comments=comment_min_videos):
                comments_done += 1
                commented_current = True
                human_pause(1.0, 2.5)

        if feed == "following" and repost_enabled and random.random() < repost_prob:
            repost_attempts += 1
            reposted, reason = try_repost_with_detail(
                page, video_id, attempted_reposts=attempted_reposts,
            )
            if reposted:
                reposts_done += 1
                reposted_current = True
                human_pause(0.8, 1.8)
            elif reason in {"already_reposted", "already_attempted", "repost_not_available"}:
                repost_attempts -= 1
                repost_skip_reasons[reason] = repost_skip_reasons.get(reason, 0) + 1
                reposted_current = reason == "already_reposted"
            else:
                repost_failure_reasons[reason] = repost_failure_reasons.get(reason, 0) + 1

        if capture_enabled and (liked_current or followed_current or commented_current or reposted_current):
            if not update_fyp_video_interactions(
                conn,
                platform,
                account_id,
                capture_session_id,
                stored_video_index,
                liked=liked_current if liked_current else None,
                followed=followed_current if followed_current else None,
                commented=commented_current if commented_current else None,
                reposted=reposted_current if reposted_current else None,
            ):
                capture_failures += 1

        _scroll_to_next_video(page, viewport, mouse_state)
        human_pause(1, 3)
        video_count += 1

        if progress_every and video_count % progress_every == 0:
            print(f"  ... {video_count}v / {likes_done}L / {follows_done}F / {comments_done}C")

    return {
        "videos": video_count,
        "likes": likes_done,
        "like_attempts": like_attempts,
        "like_failures": max(0, like_attempts - likes_done),
        "like_failure_reasons": like_failure_reasons,
        "follows": follows_done,
        "follow_attempts": follow_attempts,
        "follow_failures": max(0, follow_attempts - follows_done),
        "comments": comments_done,
        "comment_attempts": comment_attempts,
        "comment_failures": max(0, comment_attempts - comments_done),
        "reposts": reposts_done,
        "repost_attempts": repost_attempts,
        "repost_failures": max(0, repost_attempts - reposts_done),
        "repost_failure_reasons": repost_failure_reasons,
        "repost_skip_reasons": repost_skip_reasons,
        **({"end_reason": following_end_reason} if feed == "following" else {}),
        "video_capture": {
            "enabled": capture_enabled,
            "session_id": capture_session_id,
            "records": capture_records,
            "failures": capture_failures,
        },
    }


def open_tiktok_feed(page, feed="foryou"):
    """Open TikTok's For You or Following feed using visible UI labels."""
    page.goto(TIKTOK_FORYOU_URL, timeout=60000)
    human_pause(2, 4)
    if str(feed or "foryou").strip().lower() != "following":
        # Retry a homepage or Explore redirect once, without retrying login/challenge pages.
        if tiktok_page_path(page.url) in {"/", "/explore"}:
            page.goto(TIKTOK_FORYOU_URL, timeout=60000)
            human_pause(2, 4)
        if tiktok_page_path(page.url) != "/foryou":
            raise RuntimeError("foryou_feed_navigation_unconfirmed: 未进入 TikTok 推荐页，已停止浏览")
        return

    labels = re.compile(r"^(Following|关注|已关注|正在关注|關注|已關注|正在關注)$", re.I)
    navigation = page.get_by_role("navigation")
    candidates = [
        (page.locator('a[href="/following"], a[href="/following/"], a[href^="/following?"], a[href="https://www.tiktok.com/following"], a[href="https://www.tiktok.com/following/"]'), True),
        (page.get_by_role("link", name=labels), True),
        (navigation.get_by_role("tab", name=labels), False),
        (navigation.get_by_role("button", name=labels), False),
    ]
    for locator, require_href in candidates:
        try:
            visible = [locator.nth(i) for i in range(min(locator.count(), 8)) if locator.nth(i).is_visible()]
            # Global links must actually point to the Following feed. Author
            # follow/unfollow buttons and text elsewhere are never candidates.
            if require_href:
                visible = [item for item in visible if _following_entry_href(item.get_attribute("href"))]
        except Exception:
            visible = []
        # A page can also contain a follow button. Only one unambiguous
        # navigation control is safe; ambiguous matches try the next locator.
        if len(visible) != 1:
            continue
        visible[0].click(timeout=3000)
        for _ in range(12):
            parsed = urlsplit(str(page.url))
            if parsed.netloc.lower() in {"www.tiktok.com", "tiktok.com"} and parsed.path.rstrip("/") == "/following":
                return
            page.wait_for_timeout(500)
        raise RuntimeError(f"following_feed_navigation_unconfirmed actual_url={page.url}")
    raise RuntimeError("following_feed_entry_not_found")


def _following_entry_href(href):
    parsed = urlsplit(str(href or ""))
    return (parsed.scheme in {"", "http", "https"}
            and (not parsed.netloc or parsed.netloc.lower() in {"www.tiktok.com", "tiktok.com"})
            and parsed.path.rstrip("/") == "/following")


def choose_comment_text(comments_pool, video_info, ai_comment_config, platform="tiktok"):
    ai_comment_config = ai_comment_config or {}
    ai_enabled = bool(ai_comment_config.get("enabled"))
    if not ai_enabled:
        if comments_pool:
            return random.choice(comments_pool), None
        return "", None

    context = ai_comment_context(video_info, platform)
    if has_video_context(context):
        result = generate_ai_comment(context, ai_comment_config, read_api_key_from_env)
        if result.get("ok"):
            return result["comment"], {
                "status": "ok",
                "detail": f"comment_source=ai latency_ms={int(result.get('latency_ms') or 0)}",
            }
        reason = result.get("reason") or "failed"
        error = result.get("error") or ""
        if reason == "unsafe_context":
            return "", {
                "status": "fail",
                "detail": comment_source_detail("none", reason, error, fallback="none"),
            }
        if comments_pool:
            return random.choice(comments_pool), {
                "status": "fail",
                "detail": comment_source_detail("pool", reason, error, fallback="pool"),
            }
        return "", {
            "status": "fail",
            "detail": comment_source_detail("none", reason, error, fallback="none"),
        }

    if comments_pool:
        return random.choice(comments_pool), {
            "status": "fail",
            "detail": comment_source_detail("pool", "missing_context", fallback="pool"),
        }
    return "", {
        "status": "fail",
        "detail": comment_source_detail("none", "missing_context", fallback="none"),
    }


def ai_comment_context(video_info, platform):
    video_info = video_info or {}
    return {
        "platform": platform,
        "title": video_info.get("title") or "",
        "description": video_info.get("description") or "",
    }


def comment_source_detail(source, reason, error="", fallback="pool"):
    detail = f"comment_source={source} reason={safe_log_token(reason)} fallback={fallback}"
    if error:
        detail = f"{detail} error={safe_log_message(error)}"
    return detail


def safe_log_token(value):
    return "_".join(str(value or "unknown").strip().split())[:80] or "unknown"


def safe_log_message(value):
    return " ".join(str(value or "").split())[:300]


def log_comment_source_event(conn, platform, account_id, event):
    if not event or conn is None or not account_id:
        return
    log_action(
        conn,
        platform,
        account_id,
        "comment_ai",
        event.get("status") or "fail",
        event.get("detail") or "",
    )
