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


def player_state(page, handle, video_id, deadline):
    check_session(page, deadline)
    if not target_url_matches(page.url, handle, video_id):
        return None
    # Do not count a preview, a paused player or a second visible video.
    return page.evaluate("""id => {
        const players = [...document.querySelectorAll('video')].filter(v => {
            const r = v.getBoundingClientRect();
            return r.width && r.height && r.bottom > 0 && r.right > 0 &&
                r.left < innerWidth && r.top < innerHeight && getComputedStyle(v).visibility !== 'hidden';
        });
        if (players.length !== 1) return null;
        const v = players[0];
        const card = v.closest('[data-video-id], [data-item-id]');
        const marker = card?.dataset.videoId || card?.dataset.itemId;
        if (marker && marker !== id) return {mismatch: true};
        return {ready: !v.paused && !v.error && v.readyState >= 2, position: v.currentTime};
    }""", video_id)


def watch_video(page, handle, video_id, deadline, seconds):
    url = f"https://www.tiktok.com/@{handle}/video/{video_id}"
    page.goto(url, wait_until="domcontentloaded", timeout=remaining(deadline, 15000))
    watched = 0
    previous = None
    started = time.monotonic()
    while time.monotonic() - started < seconds + 8:
        state = player_state(page, handle, video_id, deadline)
        if not target_url_matches(page.url, handle, video_id) or (state and state.get("mismatch")):
            return "video_mismatch"
        if state and state["ready"]:
            position = state["position"]
            if previous is not None:
                watched += min(0.5, max(0, position - previous))
            if watched >= seconds:
                return "watched"
            previous = position
        else:
            previous = None
        page.wait_for_timeout(remaining(deadline, 350))
    return "playback_unconfirmed"
