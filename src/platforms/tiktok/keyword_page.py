"""TikTok search and single-video navigation for keyword warmup."""
import re
import time
from urllib.parse import parse_qs, urljoin, urlsplit

from platforms.tiktok.navigation import tiktok_page_path
from platforms.tiktok.target_page import target_url_matches, unique_visible

SEARCH_INPUT = (
    'input[data-e2e="search-user-input"], input[data-e2e="search-input"], '
    'input[name="q"], input[type="search"], input[placeholder*="Search" i], '
    'input[placeholder*="搜索"], input[placeholder*="搜尋"]'
)
VIDEO_TAB = re.compile(r"^(Videos?|视频|影片|視頻)$", re.I)
EMPTY = re.compile(r"^(No (?:videos|results|posts) found|No results|没有找到相关结果|暂无相关视频|无结果)[.!。]?$", re.I)
RESULT_LINKS = ', '.join(f'{scope} a[href*="/video/"], a{scope}[href*="/video/"]' for scope in (
    '[data-e2e="search_video-item"]', '[data-e2e="search-video-item"]',
    '[data-e2e="search_video-item-list"]', '[data-e2e="search-video-container"]',
    '[data-e2e="search-video-list"]', '[id="search-video-container"]',
    '[data-e2e="search-video-card"]', '[class*="DivItemContainerForSearch"]',
))
BLOCKED = (
    '[id*="captcha" i]:visible, iframe[src*="captcha" i]:visible, '
    '[data-e2e="top-login-button"]:visible, [data-e2e="login-modal"]:visible, '
    'input[type="password"]:visible'
)
LOGIN_BUTTON = re.compile(r"^(登录|登入|Log\s?in|Sign in)$", re.I)
SERVER_ERROR = re.compile(r"服务器出现问题|伺服器發生問題|server error|problem with the server|"
                          r"something went wrong|server is currently unavailable", re.I)
BLOCKED_TEXT = re.compile(r"^(Verify you are human|Security verification|Slide to verify|"
                          r"Log in to TikTok|请完成验证|拖动滑块|登录 TikTok)[.!。]?$", re.I)


class SessionInterrupted(RuntimeError):
    pass


class SearchServerError(RuntimeError):
    pass


class DeadlineReached(Exception):
    pass


def remaining(deadline, maximum=10000):
    ms = int((deadline - time.monotonic()) * 1000)
    if ms <= 0:
        raise DeadlineReached
    return min(ms, maximum)


def check_session(page, deadline):
    remaining(deadline)
    path = tiktok_page_path(page.url)
    if (path is None or path.startswith(("/login", "/verify", "/captcha", "/challenge"))
            or page.locator(BLOCKED).count() or page.get_by_text(BLOCKED_TEXT).first.is_visible()
            or page.get_by_role("button", name=LOGIN_BUTTON).first.is_visible()):
        raise SessionInterrupted("登录失效、验证页面或离开 TikTok，停止当前账号任务")
    remaining(deadline)


def search_path(url, word):
    path = tiktok_page_path(url)
    if path in ("/search", "/search/video", "/search/videos") and parse_qs(urlsplit(url).query).get("q") == [word]:
        return path
    return None


def parse_video(href):
    try:
        url = urljoin("https://www.tiktok.com/", href)
        match = re.fullmatch(r"/@([A-Za-z0-9._]+)/video/([0-9]+)/?", urlsplit(url).path)
        if match and target_url_matches(url, *match.groups()):
            return match.groups()
    except ValueError:
        pass
    return None


def search_videos(page, word, deadline, target, seen):
    check_session(page, deadline)
    box = unique_visible(page.locator(SEARCH_INPUT))
    if box is None:
        # The sidebar and its nested icon can both be visible. Prefer one entry point.
        for selector in ('[data-e2e="nav-search"]', '[data-e2e="search-box"]',
                         'button[aria-label="Search"], button[aria-label="搜索"]',
                         '[data-e2e="nav-search-icon"], [data-e2e="search-icon"]'):
            opener = unique_visible(page.locator(selector))
            if opener is not None:
                opener.click(timeout=remaining(deadline, 7000))
                break
        page.locator(SEARCH_INPUT).filter(visible=True).first.wait_for(timeout=remaining(deadline, 7000))
        box = unique_visible(page.locator(SEARCH_INPUT))
    if box is None:
        raise RuntimeError("search_input_unavailable")
    box.fill(word, timeout=remaining(deadline, 7000))
    check_session(page, deadline)
    box.press("Enter", timeout=remaining(deadline, 7000))
    clicked = False
    for _ in range(32):
        check_session(page, deadline)
        path = search_path(page.url, word)
        if path in ("/search/video", "/search/videos"):
            break
        if path and not clicked:
            tab = unique_visible(page.locator('[data-e2e="search-video-tab"], [data-e2e="search-tab-video"]'))
            if tab is None:
                tab = unique_visible(page.get_by_role("tab", name=VIDEO_TAB))
            if tab is None:
                tab = unique_visible(page.get_by_text(VIDEO_TAB))
            if tab is not None:
                tab.click(timeout=remaining(deadline, 8000))
                clicked = True
        page.wait_for_timeout(remaining(deadline, 250))
    else:
        raise RuntimeError("search_video_tab_unconfirmed")

    # A SPA can update q while still showing cards from the preceding query.
    # Require a fresh document at the confirmed Videos URL before reading cards.
    page.reload(wait_until="domcontentloaded", timeout=remaining(deadline, 15000))
    collected = {}
    idle = 0
    for _ in range(32):
        check_session(page, deadline)
        if search_path(page.url, word) not in ("/search/video", "/search/videos"):
            raise RuntimeError("search_query_changed")
        # A failed search can still show cards from an earlier render. Never use them.
        errors = page.locator('[data-e2e="search-error-title"]:visible, [data-e2e="search-error-desc"]:visible')
        messages = [text.strip() for text in errors.all_inner_texts()]
        if any(SERVER_ERROR.search(text) for text in messages):
            raise SearchServerError("search_server_error")
        if any(EMPTY.fullmatch(text) for text in messages):
            return []
        if messages:
            raise RuntimeError("search_error")
        size = len(collected)
        hrefs = page.locator(RESULT_LINKS).evaluate_all(
            """els => els.filter(e => e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden')
                         .map(e => e.href)""")
        for href in hrefs:
            item = parse_video(href)
            if item:
                collected.setdefault(item[1], item)
        if search_path(page.url, word) not in ("/search/video", "/search/videos"):
            raise RuntimeError("search_query_changed")
        if collected:
            idle = idle + 1 if size == len(collected) else 0
            if len(collected.keys() - seen) >= target or idle >= 4:
                break
            page.mouse.wheel(0, 800)
        elif page.get_by_text(EMPTY).first.is_visible():
            return []
        page.wait_for_timeout(remaining(deadline, 350))
    if not collected:
        raise RuntimeError("search_results_unconfirmed")
    return list(collected.values())


def player_state(page, handle, video_id, deadline, *, resume=None):
    check_session(page, deadline)
    if not target_url_matches(page.url, handle, video_id):
        return {"reason": "video_mismatch"}
    return page.evaluate(r"""({id, path, resume}) => {
        if (location.pathname.replace(/\/$/, "").toLowerCase() !== path)
            return {reason: "video_mismatch"};
        const videos = Array.from(document.querySelectorAll("video"));
        const visible = [];
        for (const [index, v] of videos.entries()) {
            const r = v.getBoundingClientRect();
            const w = Math.min(innerWidth, r.right) - Math.max(0, r.left);
            const h = Math.min(innerHeight, r.bottom) - Math.max(0, r.top);
            if (w <= 0 || h <= 0 || getComputedStyle(v).visibility !== "visible" ||
                v.closest('[hidden], [aria-hidden="true"]') ||
                (v.checkVisibility && !v.checkVisibility({opacityProperty: true}))) continue;
            const card = v.closest("[data-video-id], [data-item-id]");
            const link = v.closest('a[href*="/video/"]');
            const ids = [card?.dataset.videoId, card?.dataset.itemId,
                         link?.pathname.match(/\/video\/(\d+)/)?.[1]].filter(Boolean);
            visible.push({index, v, area: w*h, tagged: ids.length > 0,
                mismatch: ids.some(value => value !== id),
                detail: !!v.closest('[data-e2e="browse-video"], [data-e2e="video-detail"]'),
                preview: !!v.closest('aside, [data-e2e="recommend-list"], [data-e2e="search_video-item"]')});
        }
        const count = visible.length;
        if (!count) return {count, reason: "player_missing"};
        // Trust explicit identity first. Never choose a preview merely because it plays.
        const candidates = visible.filter(p => !p.preview && !p.mismatch);
        const matches = candidates.filter(p => p.tagged);
        const details = candidates.filter(p => p.detail);
        let selected;
        if (matches.length) {
            if (matches.length === 1) selected = matches[0];
        } else if (details.length === 1) {
            selected = details[0];
        } else if (!details.length && candidates.length) {
            const [first, second] = visible.sort((a,b) => b.area - a.area);
            if (candidates.includes(first) && (!second ||
                (first.area >= 2 * second.area && first.area >= innerWidth * innerHeight * 0.1)))
                selected = first;
        }
        if (!selected) return {count, reason: visible.some(p => p.mismatch && !p.preview) &&
            !candidates.length ? "video_mismatch" : "player_ambiguous"};

        const {v, index} = selected;
        // Keep the identity local to this document, without exposing media URLs in logs.
        const key = Symbol.for("account-matrix.keyword.player");
        if (!v[key] || v[key].src !== v.currentSrc || v[key].stream !== v.srcObject) {
            v[key] = {src: v.currentSrc, stream: v.srcObject, token: crypto.randomUUID()};
        }
        const media = v[key];
        if (resume === media.token && v.paused && !v.ended && !v.error && v.readyState >= 1) {
            v.play().catch(error => { media.playError = error.name; });
        }
        return {index, count, token: media.token, paused: v.paused, ended: v.ended,
            seeking: v.seeking, error: v.error?.code, readyState: v.readyState,
            position: v.currentTime, loop: v.loop, duration: Number.isFinite(v.duration) ? v.duration : null,
            playError: media.playError};
    }""", {"id": str(video_id), "path": f"/@{handle}/video/{video_id}".lower(), "resume": resume})


def _playback_issue(state):
    if state.get("reason"):
        return state["reason"]
    if state.get("error"):
        return "playback_error"
    if state.get("ended"):
        return "playback_ended"
    if state.get("paused") and state.get("playError") == "NotAllowedError":
        return "playback_blocked"
    if state["paused"] and state["readyState"] >= 1 and not state.get("seeking"):
        return "playback_paused"
    if state["readyState"] < 2 or state.get("seeking"):
        return "playback_buffering"
    return None


def _played_seconds(previous, current, elapsed):
    """Do not credit a seek, a different player, or time spent waiting for playback."""
    if not previous or previous["token"] != current["token"]:
        return 0
    delta = current["position"] - previous["position"]
    if delta < 0 and current.get("loop") and current.get("duration"):
        delta += current["duration"]
    if delta <= 0 or delta > elapsed * 2 + 0.25:
        return 0
    return min(delta, elapsed)


def watch_video(page, handle, video_id, deadline, seconds, *, diagnostics=None):
    url = f"https://www.tiktok.com/@{handle}/video/{video_id}"
    page.goto(url, wait_until="domcontentloaded", timeout=remaining(deadline, 15000))
    watched = 0.0
    previous = None
    started = last_sample = last_progress = time.monotonic()
    attempted = False
    token = None
    info = diagnostics if diagnostics is not None else {}
    reason = "player_missing"
    while time.monotonic() - started < seconds + 8:
        state = player_state(page, handle, video_id, deadline)
        now = time.monotonic()
        remaining(deadline)
        issue = _playback_issue(state)
        if not target_url_matches(page.url, handle, video_id):
            return "video_mismatch"
        if state.get("token") and state["token"] != token:
            token = state["token"]
            watched = 0.0
            last_progress = now
        if issue:
            previous = None
            reason = issue
            if issue == "playback_paused" and not attempted:
                attempted = True
                player_state(page, handle, video_id, deadline, resume=token)
        else:
            delta = _played_seconds(previous, state, now - last_sample)
            watched += delta
            if delta:
                last_progress = now
            reason = "playback_stalled" if now - last_progress >= 2 else "playback_insufficient"
            previous = state
        last_sample = now
        info.update(visible_players=state.get("count", 0), watched_seconds=round(watched, 2),
                    target_seconds=seconds, resume_attempted=attempted, ready_state=state.get("readyState"),
                    media_error=state.get("error"), play_error=state.get("playError"))
        if issue in {"video_mismatch", "playback_error", "playback_blocked", "playback_ended"}:
            return issue
        if watched >= seconds:
            info["token"] = token
            return "watched"
        page.wait_for_timeout(remaining(deadline, 350))
    return reason
