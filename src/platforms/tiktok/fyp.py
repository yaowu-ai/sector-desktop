"""TikTok FYP warmup behavior."""
import random

from assistant_events import observe_fyp

from core.runtime import load_comments, log_action
from platform_config import ai_comment_config, target_engagement_config, warmup_config
from platforms.tiktok.actions import fyp_browse


def build_fyp_plan(account, config, *, following=False, warmup=None):
    platform = account.get("platform", "tiktok")
    da = warmup_config(config, platform) if warmup is None else warmup
    if following:
        target = target_engagement_config(config, platform)
        da = {**da,
              "fyp_browse_minutes": target.get("following_browse_minutes") or da.get("fyp_browse_minutes", [5, 10]),
              "like_probability": target.get("following_like_probability", da.get("like_probability", 0.35)),
              "repost_enabled": bool(target.get("following_repost_enabled", False)),
              "repost_probability": float(target.get("following_repost_probability", 0.0))}
    cmt_cfg = da.get("comment", {}) or {}
    video_capture_cfg = normalize_video_capture_config(da.get("video_capture"))
    ai_comment_cfg = ai_comment_config(config)
    comment_enabled = bool(cmt_cfg.get("enabled"))
    comment_range = cmt_cfg.get("comments_per_session", [1, 2])
    comments_pool = load_comments(config, platform) if comment_enabled else []
    ai_comment_enabled = bool(ai_comment_cfg.get("enabled"))
    comments_target = (
        random.randint(*comment_range)
        if comment_enabled and (comments_pool or ai_comment_enabled)
        else 0
    )
    comment_skip_detail = ""
    if not comment_enabled:
        comment_skip_detail = "评论开关关闭（comment.enabled=false）"
    elif not comments_pool and not ai_comment_enabled:
        comment_skip_detail = "评论池为空（comments.txt 无可用评论）"
    elif comments_target <= 0:
        comment_skip_detail = f"本次评论目标数为 0（comments_per_session={comment_range}）"
    return {
        "duration": random.uniform(*da["fyp_browse_minutes"]),
        "like_prob": float(da.get("like_probability", 0.35)),
        "follows_target": 0 if following else random.randint(*da.get("follows_per_session", [0, 1])),
        "comments_pool": comments_pool,
        "comments_target": comments_target,
        "comment_skip_detail": comment_skip_detail,
        "comment_prob": float(cmt_cfg.get("probability", 0.25)),
        "comment_min_videos": int(cmt_cfg.get("min_video_comments", 1000)),
        "video_capture": video_capture_cfg,
        "ai_comment": ai_comment_cfg,
        "repost_enabled": bool(da.get("repost_enabled", False)),
        "repost_prob": float(da.get("repost_probability", 0.0)),
    }


def normalize_video_capture_config(config):
    config = config or {}
    return {
        "enabled": bool(config.get("enabled", True)),
        "max_title_length": int(config.get("max_title_length", 300)),
        "max_description_length": int(config.get("max_description_length", 600)),
        "capture_timeout_ms": int(config.get("capture_timeout_ms", 800)),
    }


def build_following_feed_plan(account, config):
    """Build the non-follow actions for the Following feed.

    This intentionally uses the ordinary warmup comment pool and AI settings;
    target/brand comments are not appropriate for arbitrary followed videos.
    """
    return {**build_fyp_plan(account, config, following=True), "feed": "following"}


def run_following_feed(page, account, plan, conn):
    """Run ordinary like/comment actions from TikTok's Following feed."""
    return run_tiktok_fyp(page, account, {**plan, "feed": "following", "follows_target": 0}, conn)


@observe_fyp
def run_tiktok_fyp(page, account, plan, conn):
    account_id = account["id"]
    platform = account.get("platform", "tiktok")
    feed = plan.get("feed", "foryou")
    browse_action = "following_feed_browse" if feed == "following" else "fyp_browse"
    log_action(
        conn,
        platform,
        account_id,
        browse_action,
        "start",
        f"duration={plan['duration']:.1f}min",
    )
    result = fyp_browse(
        page,
        duration_minutes=plan["duration"],
        like_prob=plan["like_prob"],
        follows_target=plan["follows_target"],
        comments_target=plan["comments_target"],
        comments_pool=plan["comments_pool"],
        comment_prob=plan["comment_prob"],
        comment_min_videos=plan["comment_min_videos"],
        conn=conn,
        platform=platform,
        account_id=account_id,
        capture_video_info=bool((plan.get("video_capture") or {}).get("enabled", True)),
        video_capture_config=plan.get("video_capture") or {},
        ai_comment_config=plan.get("ai_comment") or {},
        attempted_likes=plan.get("attempted_likes"),
        repost_enabled=bool(plan.get("repost_enabled", False)),
        repost_prob=float(plan.get("repost_prob", 0.0)),
        attempted_reposts=plan.get("attempted_reposts"),
        **({"feed": "following", "allow_follows": False} if feed == "following" else {}),
    )
    videos = result["videos"]
    likes = result["likes"]
    like_failures = result.get("like_failures", 0)
    like_failure_reasons = result.get("like_failure_reasons") or {}
    follows = result["follows"]
    follow_failures = result.get("follow_failures", 0)
    comments = result["comments"]
    comment_failures = result.get("comment_failures", 0)
    reposts = result.get("reposts", 0)
    repost_failures = result.get("repost_failures", 0)

    completion = f"videos={videos}"
    if feed == "following":
        completion += f" end_reason={result.get('end_reason', 'duration_limit')}"
    log_action(conn, platform, account_id, browse_action, "ok", completion)
    if likes > 0:
        log_action(conn, platform, account_id, "like", "ok", f"count={likes}")
    if like_failure_reasons:
        for reason, count in sorted(like_failure_reasons.items()):
            if count > 0:
                log_action(conn, platform, account_id, "like", "fail", f"reason={reason} count={count}")
    elif like_failures > 0:
        log_action(conn, platform, account_id, "like", "fail", f"count={like_failures}")
    if follows > 0:
        log_action(conn, platform, account_id, "follow", "ok", f"count={follows}")
    if follow_failures > 0:
        log_action(conn, platform, account_id, "follow", "fail", f"count={follow_failures}")
    if plan["comments_target"] <= 0:
        log_action(
            conn,
            platform,
            account_id,
            "comment",
            "skip",
            plan.get("comment_skip_detail") or "评论目标数为 0，未执行评论",
        )
    elif not plan["comments_pool"] and not bool((plan.get("ai_comment") or {}).get("enabled")):
        log_action(conn, platform, account_id, "comment", "skip", "评论池为空（comments.txt 无可用评论）")
    if comments > 0:
        log_action(conn, platform, account_id, "comment", "ok", f"count={comments}")
    if comment_failures > 0:
        log_action(conn, platform, account_id, "comment", "fail", f"count={comment_failures}")
    if reposts > 0:
        log_action(conn, platform, account_id, "repost", "ok", f"count={reposts}")
    if repost_failures > 0:
        for reason, count in sorted((result.get("repost_failure_reasons") or {}).items()):
            if count > 0:
                log_action(conn, platform, account_id, "repost", "fail", f"reason={reason} count={count}")
    for reason, count in sorted((result.get("repost_skip_reasons") or {}).items()):
        if count > 0:
            log_action(conn, platform, account_id, "repost", "skip", f"reason={reason} count={count}")

    return {
        "videos": videos,
        "likes": likes,
        "like_failures": like_failures,
        "follows": follows,
        "comments": comments,
        "reposts": reposts,
        "repost_failures": repost_failures,
        **({"end_reason": result.get("end_reason", "duration_limit")} if feed == "following" else {}),
    }
