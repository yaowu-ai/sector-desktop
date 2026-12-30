"""Offline integration check. Intercept every request, including detail tabs."""
import json
from pathlib import Path
import sqlite3
import sys
import time
from unittest.mock import patch
from urllib.parse import urlsplit

from patchright.sync_api import sync_playwright

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "src"))
from platforms.tiktok.keyword import build_keyword_plan, run_keyword_warmup
from platforms.tiktok.keyword_page import player_state, watch_video

FORM = '<form action="/search"><input name="q" type="search"></form>'
DETAIL = """
<main>
<video muted autoplay width="240" height="160"></video>
<script>
 const canvas = document.createElement('canvas');
 const paint = canvas.getContext('2d');
 setInterval(() => paint.fillRect(0,0,20,20), 50);
 document.querySelector('main video').srcObject = canvas.captureStream(20);
</script>
<button aria-pressed="false" onclick="this.setAttribute('aria-pressed','true')">
  <span data-e2e="browse-like-icon">Like</span>
</button>
<div><a href="/@maker">maker</a>
<button data-e2e="follow-button" onclick="this.textContent='Following'">Follow</button></div>
<strong data-e2e="browse-comment-count">1.5K</strong>
<textarea placeholder="comment"></textarea>
<button data-e2e="comment-post" onclick="document.querySelector('textarea').value=''">Post</button>
</main>
"""
PREVIEW = """
<aside><video muted width="120" height="80"></video>
<button aria-pressed="false" onclick="throw Error('wrong video')">
  <span data-e2e="browse-like-icon">Preview</span>
</button></aside>
"""


def main():
    config = {"platforms": {"tiktok": {"keyword_warmup": {
        "groups": [dict(id="g", account_ids=["acct"], name="group", enabled=True,
                        keywords=["skin care", "serum"], strategy="round_robin")],
        "keywords_per_session": [2, 2], "videos_per_keyword": [2, 2],
        "duration_minutes": [1, 1], "like_probability": 1, "follows_per_session": [1, 1],
        "comment": dict(enabled=True, comments_per_session=[1, 1], min_video_comments=100, probability=1),
    }}}}
    opened = []
    queries = []

    def serve(route):
        url = urlsplit(route.request.url)
        if url.path == "/foryou":
            html = ('<button data-e2e="nav-search" onclick="document.querySelector(\'form\').hidden=false">'
                    '<span data-e2e="search-box">Search</span></button>' + FORM.replace("<form ", "<form hidden "))
        elif url.path == "/search":
            queries.append(url.query)
            html = FORM + f'<a role="tab" href="/search/video?{url.query}">Videos</a>'
        elif url.path == "/search/video" and url.query == "q=broken":
            html = (FORM + '<div data-e2e="search-error-title">出错了</div>'
                    '<div data-e2e="search-error-desc">抱歉，服务器出现问题，请重试。</div>'
                    '<div data-e2e="search_video-item"><a href="/@stale/video/999">Old</a></div>')
        elif url.path == "/search/video" and url.query == "q=empty":
            html = FORM + '<div data-e2e="search-error-title">No results found</div>'
        elif url.path == "/search/video":
            ids = [9, 10] if "skin" in url.query else [10, 20]
            html = FORM + '<a href="/@other/video/888">Suggestion</a>' + "".join(
                f'<div data-e2e="search_video-item"><a href="/@maker/video/{vid}">Video</a></div>'
                for vid in ids)
        elif url.path.startswith("/@"):
            opened.append(url.path)
            html = DETAIL.replace("<main>", '<main data-video-id="808">') if url.path.endswith("/9") else DETAIL
            if url.path.endswith("/10"):
                html = PREVIEW + html.replace("<main>", '<main data-video-id="10">')
            if url.path.endswith("/20"):
                html = html.replace("muted autoplay", "muted")
            if url.path.endswith("/30"):
                html = '<main data-video-id="30"><video muted></video></main>'
        else:
            return route.abort()
        route.fulfill(status=200, content_type="text/html; charset=utf-8", body=html)

    conn = sqlite3.connect(":memory:")
    conn.execute("CREATE TABLE action_log(platform, account_id, action, status, detail, ts)")
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel="chrome", headless=True)
        context = browser.new_context(service_workers="block")
        context.route("**/*", serve)
        page = context.new_page()
        page.goto("https://www.tiktok.com/foryou")
        with patch("platforms.tiktok.fyp.load_comments", return_value=["test"]), \
                patch("platforms.tiktok.keyword.random.random", return_value=0), \
                patch("platforms.tiktok.keyword.random.choices", return_value=[2]):
            plan = build_keyword_plan({"id": "acct"}, config, conn)
            result = run_keyword_warmup(page, plan, conn)
        print(result)
        reasons = [json.loads(r[0])["reason"] for r in conn.execute(
            "SELECT detail FROM action_log WHERE action='keyword_browse'")]
        print(reasons)
        assert opened == ["/@maker/video/9", "/@maker/video/10", "/@maker/video/20"], opened
        assert "video_mismatch" in reasons
        assert "duplicate" in reasons
        assert [result[k] for k in ("videos", "likes", "follows", "comments")] == [2, 2, 1, 1]
        assert conn.execute("""SELECT COUNT(DISTINCT run_id), SUM(videos), SUM(duplicates),
            SUM(likes), SUM(follows), SUM(comments) FROM keyword_words""").fetchone() == (1, 2, 1, 2, 1, 1)
        assert conn.execute("""SELECT video_id,like_result,follow_result,comment_result
            FROM keyword_videos WHERE keyword='skin care' AND reason='watched'""").fetchone() == (
                "10", "ok", "ok", "ok")
        assert conn.execute("SELECT count(*) FROM keyword_videos WHERE reason='duplicate'").fetchone()[0] == 1
        assert context.pages == [page]
        failure = run_keyword_warmup(page, {**plan, "words": ["broken", "empty"]}, conn)
        assert queries.count("q=broken") == 2 and queries.count("q=empty") == 1
        assert failure["search_failures"] == 1 and failure["videos"] == 0
        assert conn.execute("""SELECT keyword, reason FROM keyword_words
            WHERE keyword IN ('broken', 'empty') ORDER BY keyword""").fetchall() == [
                ("broken", "search_server_error"), ("empty", "no_results")]
        assert len(opened) == 3
        queries_before_login = len(queries)
        page.set_content("<button><span>登录</span></button>" + FORM)
        logged_out = run_keyword_warmup(page, plan, conn)
        assert logged_out["end_reason"] == "auth_interrupted" and len(queries) == queries_before_login
        page.evaluate("document.body.innerHTML = '<div id=\\\"captcha\\\">Verify you are human</div>'")
        interrupted = run_keyword_warmup(page, plan, conn)
        assert interrupted["end_reason"] == "auth_interrupted"
        assert interrupted["videos"] == 0 and len(opened) == 3
        detail = context.new_page()
        diagnostics = {}
        deadline = time.monotonic() + 20
        navigate = detail.goto

        def load_blocked_player(*args, **kwargs):
            navigate(*args, **kwargs)
            # The test double needs to live in the same JS world as the player probe.
            detail.evaluate("""() => {
                const video = document.querySelector('video');
                Object.defineProperty(video, 'readyState', {get: () => 3});
                window.playRequests = 0;
                video.play = () => {
                    window.playRequests++;
                    return Promise.reject(new DOMException('', 'NotAllowedError'));
                };
            }""")

        with patch.object(detail, "goto", side_effect=load_blocked_player):
            reason = watch_video(detail, "maker", "30", deadline, 2, diagnostics=diagnostics)
        assert reason == "playback_blocked", (reason, diagnostics)
        assert detail.evaluate("window.playRequests") == 1
        assert diagnostics["resume_attempted"] and diagnostics["watched_seconds"] == 0
        detail.set_content('<video width="300" height="200"></video>' * 2)
        assert player_state(detail, "maker", "30", deadline)["reason"] == "player_ambiguous"
        detail.set_content('<video style="display:none"></video>')
        assert player_state(detail, "maker", "30", deadline)["reason"] == "player_missing"
        detail.set_content('<video width="120" height="80"></video><video width="700" height="450"></video>')
        assert player_state(detail, "maker", "30", deadline)["index"] == 1
        detail.close()
        browser.close()
    conn.close()


if __name__ == "__main__":
    main()
