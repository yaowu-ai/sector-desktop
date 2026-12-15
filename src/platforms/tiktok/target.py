"""TikTok target-account engagement behavior."""
import json
import random

from core.runtime import (
    clear_target_progress,
    get_target_progress,
    get_target_retry_videos,
    get_target_watermark,
    has_followed_target,
    load_comment_file,
    log_action,
    record_target_engagement,
    record_target_follow,
    redact_runtime_text,
    session_log,
    save_target_progress,
)
from platform_config import ai_comment_config, comments_config, following_feed_enabled_for_account, target_engagement_config
from platforms.tiktok.actions import human_pause
from platforms.tiktok.fyp import build_following_feed_plan, run_following_feed
from platforms.tiktok.engagement import (
    SETTLED_ACTIONS,
    engage_target_video,
    fetch_recent_videos,
    follow_target_profile,
)
from platforms.tiktok.target_page import navigate_target_page


def _target_counts():
    return {"videos": 0, "likes": 0, "like_failures": 0, "comments": 0, "follows": 0,
            "comment_failures": 0, "follow_failures": 0, "status": "skip",
            "outcome": "skipped", "errors": [], "targets": []}


def run_target_follow(page, account, config, conn):
    """Follow configured target profiles only, serially per account/handle."""
    counts = _target_counts()
    account_id = account["id"]
    platform = account.get("platform", "tiktok")
    tcfg = target_engagement_config(config, platform)
    if not tcfg.get("follow_task_enabled", tcfg.get("follow", False)) or account_id not in (tcfg.get("participants") or []):
        return counts
    handles = tcfg.get("handles") or []
    follow_p = float(
        tcfg.get("follow_probability")
        if tcfg.get("follow_probability") is not None
        else 1.0
    )
    for handle in handles:
        item = {"handle": handle, "status": "skip", "reason": "not_started", "videos": 0, "likes": 0, "comments": 0, "follows": 0, "errors": []}
        counts["targets"].append(item)
        try:
            opened, reason = navigate_target_page(page, handle)
            if not opened:
                raise RuntimeError(f"target_profile_open_failed reason={reason}")
            if random.random() >= follow_p:
                item["reason"] = "skipped_by_probability"
                log_action(conn, platform, account_id, "target_follow", "skip", f"{handle} reason=probability")
                continue
            follow_diagnostics = {}
            status = follow_target_profile(page, handle, diagnostics=follow_diagnostics)
            if status in ("followed", "already"):
                record_target_follow(conn, platform, account_id, handle, True)
                if status == "followed":
                    counts["follows"] += 1
                    item["follows"] += 1
                    log_action(conn, platform, account_id, "target_follow", "ok", handle)
                else:
                    log_action(conn, platform, account_id, "target_follow", "skip", f"{handle} reason=already_following")
                item["status"] = "ok"
                item["reason"] = "already_following" if status == "already" else "completed"
            else:
                raise RuntimeError(
                    f"follow_state_{status} diagnostics={json.dumps(follow_diagnostics, ensure_ascii=False)}"
                )
        except Exception as exc:
            detail = redact_runtime_text(str(exc))
            item["status"] = "error"
            item["reason"] = "failed"
            item["errors"].append(detail)
            counts["errors"].append(f"{handle}: {detail}")
            counts["follow_failures"] += 1
            log_action(conn, platform, account_id, "target_follow", "fail", f"{handle}: {detail}")
    worked = any(item.get("status") == "ok" for item in counts["targets"])
    counts["status"] = "error" if counts["errors"] else ("ok" if worked else "skip")
    counts["outcome"] = "partial_failed" if counts["errors"] and worked else ("failed" if counts["errors"] else ("completed" if worked else "skipped"))
    return counts


def run_following_feed_engagement(
    page, account, config, conn, *, attempted_likes=None, attempted_reposts=None,
):
    """Run like/comment actions in the Following feed; never follow."""
    counts = _target_counts()
    account_id = account["id"]
    platform = account.get("platform", "tiktok")
    tcfg = target_engagement_config(config, platform)
    if not following_feed_enabled_for_account(account, config):
        return counts
    try:
        plan = build_following_feed_plan(account, config)
        plan["attempted_likes"] = attempted_likes
        plan["attempted_reposts"] = attempted_reposts
        result = run_following_feed(page, account, plan, conn)
        counts.update({"videos": result.get("videos", 0), "likes": result.get("likes", 0),
                       "like_failures": result.get("like_failures", 0), "comments": result.get("comments", 0),
                       "comment_failures": result.get("comment_failures", 0), "status": "ok", "outcome": "completed",
                       "reposts": result.get("reposts", 0), "repost_failures": result.get("repost_failures", 0),
                       "end_reason": result.get("end_reason", "duration_limit")})
    except Exception as exc:
        detail = redact_runtime_text(str(exc))
        counts["errors"].append(detail)
        counts["status"] = "error"
        counts["outcome"] = "failed"
        log_action(conn, platform, account_id, "following_feed_browse", "error", detail)
    return counts


def run_target_engagement(page, account, config, conn):
    counts = {"videos": 0, "likes": 0, "like_failures": 0, "comments": 0, "follows": 0,
              "comment_failures": 0, "follow_failures": 0, "status": "skip",
              "outcome": "skipped", "errors": [], "targets": []}
    account_id = account["id"]
    platform = account.get("platform", "tiktok")
    tcfg = target_engagement_config(config, platform)
    # Saved split-task configurations are explicit manual jobs. Legacy full /
    # scheduler runs must not resume the retired target-video action pipeline.
    if "follow_task_enabled" in tcfg or "following_feed_enabled" in tcfg:
        return counts
    if not tcfg.get("enabled") or account_id not in (tcfg.get("participants") or []):
        return counts

    handles = tcfg.get("handles") or []
    first_n = int(tcfg.get("first_run_latest_n", 1))
    max_per_run = int(tcfg.get("max_videos_per_run", 3))
    like_p = float(tcfg.get("like_probability", 0.9))
    comment_p = float(tcfg.get("comment_probability", 0.5))
    ai_comment_cfg = ai_comment_config(config)
    do_follow = bool(tcfg.get("follow", False))
    follow_p = float(tcfg.get("follow_probability", 0.5))
    comment_files = comments_config(config, platform)
    pool = load_comment_file(
        tcfg.get("comments_file") or comment_files.get("target_file", "comments_brand.txt")
    )
    attempted_likes = set()

    for handle in handles:
        current = {"handle": handle, "status": "skip", "reason": "not_started",
                   "videos": 0, "likes": 0, "comments": 0, "follows": 0, "errors": []}
        counts["targets"].append(current)
        follow_resolved = True
        try:
            opened, reason = navigate_target_page(page, handle)
            if not opened:
                raise RuntimeError(f"target_profile_open_failed reason={reason}")
        except Exception as exc:
            session_log(f"{account_id} | target {handle} | ERR fetch: {exc}", platform)
            log_action(conn, platform, account_id, "target_fetch", "error", f"{handle}: {exc}")
            _record_failure(counts, current, f"profile_open: {exc}")
            continue
        if (
            do_follow
            and not has_followed_target(conn, platform, account_id, handle)
            and random.random() < follow_p
        ):
            follow_errored = False
            follow_resolved = False
            follow_diagnostics = {}
            try:
                status = follow_target_profile(page, handle, diagnostics=follow_diagnostics)
            except Exception as exc:
                status = "fail"
                follow_errored = True
                log_action(conn, platform, account_id, "target_follow", "error", f"{handle}: {exc}")
                _record_failure(counts, current, f"follow: {exc}")
                counts["follow_failures"] += 1
            if status in ("followed", "already"):
                follow_resolved = True
                record_target_follow(conn, platform, account_id, handle, True)
                if status == "followed":
                    counts["follows"] += 1
                    current["follows"] += 1
                    log_action(conn, platform, account_id, "target_follow", "ok", handle)
                else:
                    log_action(conn, platform, account_id, "target_follow", "skip", f"{handle} reason=already_following")
            elif status == "unknown":
                counts["follow_failures"] += 1
                _record_failure(counts, current, "follow: state_unknown")
                log_action(conn, platform, account_id, "target_follow", "fail",
                           f"{handle} reason=state_unknown diagnostics={json.dumps(follow_diagnostics, ensure_ascii=False)}")
            elif not follow_errored:
                counts["follow_failures"] += 1
                _record_failure(counts, current, "follow: state_unconfirmed")
                log_action(conn, platform, account_id, "target_follow", "fail",
                           f"{handle} diagnostics={json.dumps(follow_diagnostics, ensure_ascii=False)}")

        retry_ids = get_target_retry_videos(conn, platform, account_id, handle)
        try:
            recent = fetch_recent_videos(page, handle)
        except Exception as exc:
            log_action(conn, platform, account_id, "target_fetch", "error", f"{handle}: {exc}")
            _record_failure(counts, current, f"fetch: {exc}")
            continue
        log_action(conn, platform, account_id, "target_fetch", "ok", f"{handle}: videos={len(recent)}")
        if not recent and not retry_ids:
            current["reason"] = "empty_profile"
            log_action(conn, platform, account_id, "target_fetch", "empty", handle)
            continue

        watermark = get_target_watermark(conn, platform, account_id, handle)
        todo = (recent[:first_n] if watermark is None
                else sorted((v for v in recent if int(v) > watermark), key=int))
        todo = list(dict.fromkeys(sorted(retry_ids, key=int) + todo))[:max_per_run]
        if not todo:
            current["reason"] = "no_new_videos"
            log_action(
                conn,
                platform,
                account_id,
                "target_skip",
                "no_new_videos",
                f"{handle}: watermark={watermark}",
            )
            continue

        for video_id in sorted(todo, key=lambda value: int(value)):
            progress = get_target_progress(conn, platform, account_id, handle, video_id)

            def checkpoint(state):
                for key in ("like_status", "comment_status"):
                    if key in state:
                        progress[key] = state[key]
                if progress.get("like_status") == "failed" and state.get("liked") is False:
                    progress["liked"] = False
                else:
                    progress["liked"] = bool(progress.get("liked") or state.get("liked")
                                             or progress.get("like_status") in {"success", "already_done"})
                progress["commented"] = bool(progress.get("commented") or state.get("commented")
                                             or progress.get("comment_status") in {"success", "already_done"})
                save_target_progress(conn, platform, account_id, handle, video_id, progress)

            checkpoint(progress)
            try:
                result = engage_target_video(
                    page, handle, video_id, pool, like_p, comment_p,
                    ai_comment_config=ai_comment_cfg, conn=conn, platform=platform,
                    account_id=account_id, attempted_likes=attempted_likes,
                    progress=dict(progress), checkpoint=checkpoint,
                )
            except Exception as exc:
                _record_failure(counts, current, f"video {video_id}: {exc}")
                save_target_progress(conn, platform, account_id, handle, video_id, progress, str(exc))
                session_log(f"{account_id} | target {handle}/{video_id} | ERR: {exc}", platform)
                log_action(
                    conn,
                    platform,
                    account_id,
                    "target_engage",
                    "error",
                    f"{handle}/{video_id}: {exc}",
                )
                break
            if not result.get("opened", True):
                reason = result.get("open_reason", "unknown")
                _record_failure(counts, current, f"video {video_id}: video_open_failed reason={reason}")
                save_target_progress(conn, platform, account_id, handle, video_id, progress, reason)
                session_log(
                    f"{account_id} | target {handle}/{video_id} | OPEN FAIL: {reason}",
                    platform,
                )
                log_action(
                    conn,
                    platform,
                    account_id,
                    "target_engage",
                    "error",
                    f"{handle}/{video_id}: video_open_failed reason={reason} "
                    f"diagnostics={json.dumps(result.get('open_diagnostics') or {}, ensure_ascii=False)}",
                )
                # Stop this handle so a newer success cannot hide this failed video.
                break
            like_status = result.get("like_status") or (
                "success" if result["liked"] else "already_done" if result.get("like_reason") == "already_liked"
                else "failed" if result.get("like_attempted") or result.get("like_reason", "not_attempted") != "not_attempted"
                else "skipped_by_probability"
            )
            comment_status = result.get("comment_status") or (
                "success" if result["commented"] else "failed" if result.get("comment_attempted") else "not_configured"
            )
            checkpoint({**result, "like_status": like_status, "comment_status": comment_status})
            counts["videos"] += 1
            current["videos"] += 1
            current["reason"] = "completed"
            counts["likes"] += int(result["liked"])
            current["likes"] += int(result["liked"])
            already_liked = result.get("like_reason") == "already_liked"
            like_failed = like_status not in SETTLED_ACTIONS
            if like_failed:
                counts["like_failures"] += 1
                _record_failure(counts, current, f"video {video_id}: like {result.get('like_reason', 'unknown')}")
            counts["comments"] += int(result["commented"])
            current["comments"] += int(result["commented"])
            comment_failed = comment_status not in SETTLED_ACTIONS
            if comment_failed:
                counts["comment_failures"] += 1
                _record_failure(counts, current, f"video {video_id}: comment_unconfirmed")
            like_diagnostics = result.get("like_diagnostics") or {}
            like_detail = (
                f"{handle}/{video_id}"
                + ("" if result["liked"] else f" reason={result.get('like_reason', 'unknown')}")
            )
            if like_diagnostics:
                states = ",".join("liked" if value is True else "unliked" if value is False else "unknown"
                                  for value in like_diagnostics.get("states", []))
                observed = like_diagnostics.get("observed_clicks")
                like_detail += (
                    f" down_requests={like_diagnostics.get('down_requests', 0)}"
                    f" up_requests={like_diagnostics.get('up_requests', 0)}"
                    f" observed_clicks={observed if observed is not None else 'unknown'}"
                    f" states={states or 'none'}"
                )
                if like_diagnostics.get("control"):
                    like_detail += f" diagnostics={json.dumps(like_diagnostics, ensure_ascii=False)}"
            if (result.get("like_attempted") and not already_liked) or like_failed:
                log_action(
                    conn,
                    platform,
                    account_id,
                    "target_like",
                    "ok" if result["liked"] else "fail",
                    like_detail,
                )
            else:
                log_action(conn, platform, account_id, "target_like", "skip",
                           f"{handle}/{video_id} reason={result.get('like_reason', 'not_attempted')}")
            if like_failed:
                session_log(f"{account_id} | TARGET LIKE | {redact_runtime_text(like_detail)}", platform)
            if result.get("comment_attempted") or comment_failed:
                comment_detail = (
                    f"{handle}/{video_id} status={comment_status} "
                    f"diagnostics={json.dumps(result.get('comment_diagnostics') or {}, ensure_ascii=False)}"
                )
                log_action(
                    conn,
                    platform,
                    account_id,
                    "target_comment",
                    "ok" if result["commented"] else "fail",
                    comment_detail,
                )
            else:
                log_action(conn, platform, account_id, "target_comment", "skip", f"{handle}/{video_id}")
            if comment_failed:
                session_log(f"{account_id} | TARGET COMMENT | {redact_runtime_text(comment_detail)}", platform)
            log_action(
                conn,
                platform,
                account_id,
                "target_engage",
                "fail" if like_failed or comment_failed or not follow_resolved else "ok",
                f"{handle}/{video_id} like={result['liked']} comment={result['commented']}",
            )
            if like_failed or comment_failed or not follow_resolved:
                save_target_progress(conn, platform, account_id, handle, video_id, progress,
                                     "; ".join(current["errors"]))
                log_action(conn, platform, account_id, "target_pending", "error",
                           f"{handle}/{video_id} like_status={like_status} comment_status={comment_status} "
                           f"follow_resolved={follow_resolved}")
                # Do not let a newer completion jump over this unresolved video.
                break
            record_target_engagement(conn, platform, account_id, handle, video_id,
                                     progress["liked"], progress["commented"])
            clear_target_progress(conn, platform, account_id, handle, video_id)
            log_action(conn, platform, account_id, "target_watermark", "ok", f"{handle}/{video_id}")
            human_pause(3, 8)

    for item in counts["targets"]:
        worked = bool(item["videos"] or item["follows"])
        if item["errors"]:
            item["status"] = "error"
            item["reason"] = "partial_failed" if worked else "failed"
        elif worked:
            item["status"] = "ok"
            item["reason"] = "completed"
        if item["errors"]:
            detail = redact_runtime_text(json.dumps(item, ensure_ascii=False))
            session_log(f"{account_id} | TARGET ERROR | {detail}", platform)
        log_action(
            conn, platform, account_id, "target_result", item["status"],
            json.dumps(item, ensure_ascii=False),
        )
    worked = bool(counts["videos"] or counts["follows"])
    if counts["errors"]:
        counts["status"] = "error"
        counts["outcome"] = "partial_failed" if worked else "failed"
    elif worked:
        counts["status"] = "ok"
        counts["outcome"] = "completed"
    session_log(
        f"{account_id} | TARGET | {counts['outcome']} | {counts['videos']}v / "
        f"{counts['likes']}L / {counts['like_failures']}LF / "
        f"{counts['comments']}C / {counts['follows']}Fo errors={len(counts['errors'])}",
        platform,
    )
    return counts


def _record_failure(counts, current, detail):
    detail = redact_runtime_text(detail)
    current["errors"].append(detail)
    counts["errors"].append(f"{current['handle']}: {detail}")
