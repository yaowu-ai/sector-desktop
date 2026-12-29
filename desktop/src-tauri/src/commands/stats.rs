use chrono::{Duration, Local};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

use crate::commands::bitbrowser::{check_bitbrowser_api, ApiStatus};
use crate::commands::config::load_config;
use crate::paths::project_paths;
use crate::security::redact_line;

pub mod keyword;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HomeSummary {
    tiktok_enabled_accounts: usize,
    bitbrowser: ApiStatus,
    today_planned_tasks: usize,
    today_completed_accounts: usize,
    today_failed_accounts: usize,
    today_target_interactions: usize,
}

#[derive(Debug, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct StatsScopeRequest {
    scope: Option<String>,
    platform: Option<String>,
    account_id: Option<String>,
    days: Option<i64>,
    start_ts: Option<String>,
    end_ts: Option<String>,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct FypAccountStats {
    platform: String,
    account_id: String,
    ok: usize,
    err: usize,
    skip: usize,
    videos: usize,
    likes: usize,
    follows: usize,
    comments: usize,
    reposts: usize,
}

#[derive(Debug, Serialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct FypStatsTotal {
    accounts: usize,
    ok: usize,
    err: usize,
    skip: usize,
    videos: usize,
    likes: usize,
    follows: usize,
    comments: usize,
    reposts: usize,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FypStatsSummary {
    scope: String,
    label: String,
    by_account: Vec<FypAccountStats>,
    total: FypStatsTotal,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActionLogFilter {
    platform: Option<String>,
    account_id: Option<String>,
    action: Option<String>,
    status: Option<String>,
    start_ts: Option<String>,
    end_ts: Option<String>,
    limit: Option<usize>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActionLogRecord {
    id: i64,
    platform: String,
    account_id: String,
    action: String,
    status: String,
    detail: String,
    ts: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FypVideoViewFilter {
    platform: Option<String>,
    account_id: Option<String>,
    start_ts: Option<String>,
    end_ts: Option<String>,
    has_title: Option<bool>,
    liked: Option<bool>,
    commented: Option<bool>,
    limit: Option<usize>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FypVideoViewRecord {
    id: i64,
    platform: String,
    account_id: String,
    session_id: String,
    video_index: i64,
    video_id: String,
    video_url: String,
    author_handle: String,
    author_name: String,
    title: String,
    description: String,
    watch_seconds: Option<f64>,
    liked: bool,
    followed: bool,
    commented: bool,
    reposted: bool,
    capture_status: String,
    capture_error: String,
    raw_source: String,
    collected_at: String,
    updated_at: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SchedulerJobRunFilter {
    platform: Option<String>,
    account_id: Option<String>,
    start_ts: Option<String>,
    end_ts: Option<String>,
    include_pending: Option<bool>,
    limit: Option<usize>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SchedulerJobRunRecord {
    job_id: String,
    platform: String,
    account_id: String,
    scheduled_run: Option<String>,
    status: String,
    started_at: Option<String>,
    ended_at: Option<String>,
    detail: String,
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct TargetRecordFilter {
    platform: Option<String>,
    account_id: Option<String>,
    handle: Option<String>,
    start_ts: Option<String>,
    end_ts: Option<String>,
    limit: Option<usize>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TargetEngagementRecord {
    platform: String,
    our_account: String,
    handle: String,
    video_id: String,
    liked: bool,
    commented: bool,
    ts: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TargetFollowRecord {
    platform: String,
    our_account: String,
    handle: String,
    followed: bool,
    ts: String,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct TargetWatermark {
    platform: String,
    our_account: String,
    handle: String,
    max_video_id: Option<String>,
    latest_ts: Option<String>,
    videos: usize,
    likes: usize,
    comments: usize,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct TargetAccountStats {
    platform: String,
    account_id: String,
    videos: usize,
    likes: usize,
    comments: usize,
    follows: usize,
    handles: Vec<String>,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct TargetHandleStats {
    handle: String,
    videos: usize,
    likes: usize,
    comments: usize,
    follows: usize,
    accounts: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TargetStatsSummary {
    scope: String,
    label: String,
    by_account: Vec<TargetAccountStats>,
    by_handle: Vec<TargetHandleStats>,
}

#[derive(Debug, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct ProfileStatsFilter {
    platform: Option<String>,
    account_id: Option<String>,
    task_run_id: Option<String>,
    status: Option<String>,
    start_ts: Option<String>,
    end_ts: Option<String>,
    limit: Option<usize>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileStatsDetailRequest {
    id: Option<i64>,
    task_run_id: Option<String>,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ProfileStatsSnapshot {
    id: i64,
    platform: String,
    account_id: String,
    task_run_id: Option<String>,
    handle: Option<String>,
    following: Option<i64>,
    followers: Option<i64>,
    likes: Option<i64>,
    raw_following: Option<String>,
    raw_followers: Option<String>,
    raw_likes: Option<String>,
    approximate_fields_json: Option<String>,
    liked: Option<i64>,
    liked_loaded: Option<i64>,
    liked_complete: Option<bool>,
    liked_status: Option<String>,
    reposts: Option<i64>,
    reposts_loaded: Option<i64>,
    reposts_complete: Option<bool>,
    reposts_status: Option<String>,
    activity_has_liked_your_comment: Option<bool>,
    activity_comment_like_notifications_count: Option<i64>,
    activity_notifications_scanned: Option<i64>,
    activity_status: Option<String>,
    activity_scope: Option<String>,
    activity_complete: Option<bool>,
    comment_publish_evidence: Option<String>,
    activity_matches_json: Option<String>,
    status: String,
    error: Option<String>,
    result_json: Option<String>,
    collected_at: String,
    created_at: String,
}

#[derive(Debug, Serialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct ProfileStatsSummary {
    account_count: usize,
    collected_account_count: usize,
    recent24h_count: usize,
    success_count: usize,
    partial_success_count: usize,
    failed_count: usize,
    comment_evidence_account_count: usize,
    total_following: i64,
    total_followers: i64,
    total_likes: i64,
    total_liked: i64,
    total_reposts: i64,
    reposts_observed_account_count: usize,
    reposts_incomplete_account_count: usize,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResetTargetWatermarkRequest {
    account_id: Option<String>,
    handle: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResetTargetWatermarkResult {
    deleted_rows: usize,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SqliteStatus {
    path: String,
    exists: bool,
    action_log: bool,
    scheduler_job_runs: bool,
    target_engagements: bool,
    target_follows: bool,
    profile_stats_snapshots: bool,
}

#[tauri::command]
pub fn get_sqlite_status() -> Result<SqliteStatus, String> {
    let paths = project_paths()?;
    let db_path = std::path::PathBuf::from(&paths.actions_db_path);
    if !db_path.exists() {
        return Ok(SqliteStatus {
            path: paths.actions_db_path,
            exists: false,
            action_log: false,
            scheduler_job_runs: false,
            target_engagements: false,
            target_follows: false,
            profile_stats_snapshots: false,
        });
    }

    let conn = crate::sqlite::open_readonly(&db_path)?;
    Ok(SqliteStatus {
        path: paths.actions_db_path,
        exists: true,
        action_log: table_exists(&conn, "action_log")?,
        scheduler_job_runs: table_exists(&conn, "scheduler_job_runs")?,
        target_engagements: table_exists(&conn, "target_engagements")?,
        target_follows: table_exists(&conn, "target_follows")?,
        profile_stats_snapshots: table_exists(&conn, "profile_stats_snapshots")?,
    })
}

#[tauri::command]
pub fn query_profile_stats_latest(
    filter: ProfileStatsFilter,
) -> Result<Vec<ProfileStatsSnapshot>, String> {
    let Some(conn) = open_actions_db_if_exists()? else {
        return Ok(vec![]);
    };
    if !table_exists(&conn, "profile_stats_snapshots")? {
        return Ok(vec![]);
    }

    query_profile_stats_latest_rows(&conn, &filter, filter.limit)
}

#[tauri::command]
pub fn query_profile_stats_history(
    filter: ProfileStatsFilter,
) -> Result<Vec<ProfileStatsSnapshot>, String> {
    let Some(conn) = open_actions_db_if_exists()? else {
        return Ok(vec![]);
    };
    if !table_exists(&conn, "profile_stats_snapshots")? {
        return Ok(vec![]);
    }

    query_profile_stats_history_rows(&conn, &filter)
}

#[tauri::command]
pub fn query_profile_stats_detail(
    request: ProfileStatsDetailRequest,
) -> Result<Option<ProfileStatsSnapshot>, String> {
    let Some(conn) = open_actions_db_if_exists()? else {
        return Ok(None);
    };
    if !table_exists(&conn, "profile_stats_snapshots")? {
        return Ok(None);
    }

    query_profile_stats_detail_row(&conn, &request)
}

#[tauri::command]
pub fn query_profile_stats_summary(
    filter: ProfileStatsFilter,
) -> Result<ProfileStatsSummary, String> {
    let configured_account_count = profile_stats_configured_account_count(&filter)?;
    let Some(conn) = open_actions_db_if_exists()? else {
        return Ok(ProfileStatsSummary {
            account_count: configured_account_count.unwrap_or(0),
            ..ProfileStatsSummary::default()
        });
    };
    if !table_exists(&conn, "profile_stats_snapshots")? {
        return Ok(ProfileStatsSummary {
            account_count: configured_account_count.unwrap_or(0),
            ..ProfileStatsSummary::default()
        });
    }

    query_profile_stats_summary_rows(&conn, &filter, configured_account_count)
}

#[tauri::command]
pub fn query_fyp_stats(filter: StatsScopeRequest) -> Result<FypStatsSummary, String> {
    let (start_ts, end_ts, scope, label) = resolve_scope(&filter);
    let platform = normalized_platform_filter(filter.platform.as_deref())?;
    let account_id = optional_trim(filter.account_id.as_deref());
    let paths = project_paths()?;
    let db_path = std::path::PathBuf::from(&paths.actions_db_path);
    if !db_path.exists() {
        return Ok(FypStatsSummary {
            scope,
            label,
            by_account: vec![],
            total: FypStatsTotal::default(),
        });
    }

    let conn = crate::sqlite::open_readonly(&db_path)?;
    if !table_exists(&conn, "action_log")? {
        return Ok(FypStatsSummary {
            scope,
            label,
            by_account: vec![],
            total: FypStatsTotal::default(),
        });
    }

    let account_rows = collect_fyp_stats(&conn, start_ts.as_deref(), end_ts.as_deref(),
        platform.as_deref(), account_id)?;
    let total = total_fyp_stats(&account_rows);
    Ok(FypStatsSummary { scope, label, by_account: account_rows, total })
}

fn collect_fyp_stats(conn: &Connection, start_ts: Option<&str>, end_ts: Option<&str>,
    platform: Option<&str>, account_id: Option<&str>) -> Result<Vec<FypAccountStats>, String> {
    // Both sources must use one snapshot while maintenance moves rows between them.
    let _snapshot = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    let platform_expr = platform_select_expr(conn, "action_log", "account_id")?;
    let query = format!(
        "SELECT {}, account_id, action, status, detail
             FROM action_log
             WHERE (?1 IS NULL OR ts >= ?1)
               AND (?2 IS NULL OR ts <= ?2)
               AND (?3 IS NULL OR {} = ?3)
               AND (?4 IS NULL OR account_id = ?4)",
        platform_expr, platform_expr,
    );
    let mut stmt = conn
        .prepare(&query)
        .map_err(|err| format!("failed to prepare fyp stats query: {}", err))?;
    let rows = stmt
        .query_map(params![start_ts, end_ts, platform, account_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, Option<String>>(4)?.unwrap_or_default(),
            ))
        })
        .map_err(|err| format!("failed to query fyp stats: {}", err))?;

    let mut by_account: HashMap<(String, String), ActionStatsAccumulator> = HashMap::new();
    for row in rows {
        let (platform, account_id, action, status, detail) =
            row.map_err(|err| format!("failed to read fyp stats row: {}", err))?;
        let entry = by_account.entry((platform, account_id)).or_default();
        match (action.as_str(), status.as_str()) {
            ("fyp_browse" | "following_feed_browse", "ok") => {
                entry.ok += 1;
                entry.videos += parse_detail_count(&detail, "videos");
            }
            ("session", "error") => entry.err += 1,
            ("session", "skip") => entry.skip += 1,
            ("like", "ok") => entry.likes += parse_detail_count(&detail, "count"),
            ("follow", "ok") => entry.follows += parse_detail_count(&detail, "count"),
            ("comment", "ok") => entry.comments += parse_detail_count(&detail, "count"),
            ("repost", "ok") => entry.reposts += parse_detail_count(&detail, "count"),
            _ => {}
        }
    }

    if table_exists(conn, "action_stats_archive")? {
        let mut stmt = conn.prepare("SELECT platform, account_id, kind, SUM(events), SUM(value)
            FROM action_stats_archive WHERE (?1 IS NULL OR ts >= ?1) AND (?2 IS NULL OR ts <= ?2)
            AND (?3 IS NULL OR platform=?3) AND (?4 IS NULL OR account_id=?4)
            GROUP BY platform, account_id, kind").map_err(|e| e.to_string())?;
        let rows = stmt.query_map(params![start_ts, end_ts, platform, account_id], |r| Ok((
            r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, i64>(2)?,
            r.get::<_, i64>(3)?.max(0) as usize, r.get::<_, i64>(4)?.max(0) as usize,
        ))).map_err(|e| e.to_string())?;
        for row in rows {
            let (platform, account, kind, events, value) = row.map_err(|e| e.to_string())?;
            let entry = by_account.entry((platform, account)).or_default();
            match kind {
                1 => { entry.ok += events; entry.videos += value; },
                2 => entry.err += events, 3 => entry.skip += events,
                4 => entry.likes += value, 5 => entry.follows += value,
                6 => entry.comments += value, 9 => entry.reposts += value, _ => {},
            }
        }
    }
    let mut account_rows = by_account
        .into_iter()
        .map(|((platform, account_id), stats)| FypAccountStats {
            platform,
            account_id,
            ok: stats.ok,
            err: stats.err,
            skip: stats.skip,
            videos: stats.videos,
            likes: stats.likes,
            follows: stats.follows,
            comments: stats.comments,
            reposts: stats.reposts,
        })
        .collect::<Vec<_>>();
    account_rows.sort_by(|left, right| left.account_id.cmp(&right.account_id));
    Ok(account_rows)
}

#[tauri::command]
pub fn get_home_summary(platform: Option<String>) -> Result<HomeSummary, String> {
    let config = load_config()?;
    let platform =
        normalized_platform_filter(platform.as_deref())?.unwrap_or_else(|| "tiktok".to_string());
    let tiktok_enabled_accounts = config
        .accounts()
        .iter()
        .filter(|account| account.platform() == platform && account.enabled())
        .count();
    let fires_per_day = config.scheduler_fires_per_day().unwrap_or(0).max(0) as usize;
    let today_planned_tasks = tiktok_enabled_accounts.saturating_mul(fires_per_day);
    let today = Local::now().format("%Y-%m-%d").to_string();
    let db_stats = read_today_db_stats(&today, &platform).unwrap_or_default();

    Ok(HomeSummary {
        tiktok_enabled_accounts,
        bitbrowser: check_bitbrowser_api(),
        today_planned_tasks,
        today_completed_accounts: db_stats.completed_accounts,
        today_failed_accounts: db_stats.failed_accounts,
        today_target_interactions: db_stats.target_interactions,
    })
}

#[tauri::command]
pub fn query_action_logs(filter: ActionLogFilter) -> Result<Vec<ActionLogRecord>, String> {
    let paths = project_paths()?;
    let db_path = std::path::PathBuf::from(&paths.actions_db_path);
    if !db_path.exists() {
        return Ok(vec![]);
    }

    let conn = crate::sqlite::open_readonly(&db_path)?;
    if !table_exists(&conn, "action_log")? {
        return Ok(vec![]);
    }

    let platform = normalized_platform_filter(filter.platform.as_deref())?;
    let account_id = optional_trim(filter.account_id.as_deref());
    let action = optional_trim(filter.action.as_deref());
    let status = optional_trim(filter.status.as_deref());
    let start_ts = optional_trim(filter.start_ts.as_deref());
    let end_ts = optional_trim(filter.end_ts.as_deref());
    let limit = normalized_limit(filter.limit) as i64;

    let platform_expr = platform_select_expr(&conn, "action_log", "account_id")?;
    let query = format!(
        "SELECT id, {}, account_id, action, status, detail, ts
             FROM action_log
             WHERE (?1 IS NULL OR {} = ?1)
               AND (?2 IS NULL OR account_id = ?2)
               AND (?3 IS NULL OR action = ?3)
               AND (?4 IS NULL OR status = ?4)
               AND (?5 IS NULL OR ts >= ?5)
               AND (?6 IS NULL OR ts <= ?6)
             ORDER BY ts DESC, id DESC
             LIMIT ?7",
        platform_expr, platform_expr,
    );
    let mut stmt = conn
        .prepare(&query)
        .map_err(|err| format!("failed to prepare action_log query: {}", err))?;
    let rows = stmt
        .query_map(
            params![platform, account_id, action, status, start_ts, end_ts, limit],
            |row| {
                Ok(ActionLogRecord {
                    id: row.get(0)?,
                    platform: row.get(1)?,
                    account_id: row.get(2)?,
                    action: row.get(3)?,
                    status: row.get(4)?,
                    detail: redact_line(&row.get::<_, Option<String>>(5)?.unwrap_or_default(), &[]),
                    ts: row.get(6)?,
                })
            },
        )
        .map_err(|err| format!("failed to query action_log: {}", err))?;

    let mut result = Vec::new();
    for row in rows {
        result.push(row.map_err(|err| format!("failed to read action_log row: {}", err))?);
    }
    Ok(result)
}

#[tauri::command]
pub fn query_fyp_video_views(
    filter: FypVideoViewFilter,
) -> Result<Vec<FypVideoViewRecord>, String> {
    let paths = project_paths()?;
    let db_path = std::path::PathBuf::from(&paths.actions_db_path);
    if !db_path.exists() {
        return Ok(vec![]);
    }

    let conn = crate::sqlite::open_readonly(&db_path)?;
    if !table_exists(&conn, "fyp_video_views")? {
        return Ok(vec![]);
    }

    query_fyp_video_view_rows(&conn, &filter)
}

fn query_fyp_video_view_rows(
    conn: &Connection,
    filter: &FypVideoViewFilter,
) -> Result<Vec<FypVideoViewRecord>, String> {
    let platform = normalized_platform_filter(filter.platform.as_deref())?;
    let account_id = optional_trim(filter.account_id.as_deref());
    let start_ts = optional_trim(filter.start_ts.as_deref());
    let end_ts = optional_trim(filter.end_ts.as_deref());
    let has_title = filter.has_title;
    let liked = filter.liked.map(|value| if value { 1_i64 } else { 0_i64 });
    let commented = filter
        .commented
        .map(|value| if value { 1_i64 } else { 0_i64 });
    let limit = normalized_limit(filter.limit);
    let query_limit = limit.saturating_mul(5).clamp(1, 5000) as i64;

    let platform_expr = platform_select_expr(&conn, "fyp_video_views", "account_id")?;
    let reposted_expr = if table_column_exists(conn, "fyp_video_views", "reposted")? {
        "COALESCE(reposted, 0)"
    } else {
        "0"
    };
    let query = format!(
        "SELECT id, {}, account_id, session_id, video_index, video_id, video_url,
                author_handle, author_name, title, description, watch_seconds,
                liked, followed, commented, {}, capture_status, capture_error, raw_source,
                collected_at, updated_at
             FROM fyp_video_views
             WHERE (?1 IS NULL OR {} = ?1)
               AND (?2 IS NULL OR account_id = ?2)
               AND (?3 IS NULL OR collected_at >= ?3)
               AND (?4 IS NULL OR collected_at <= ?4)
               AND (?5 IS NULL OR (?5 = 1 AND COALESCE(NULLIF(TRIM(title), ''), NULL) IS NOT NULL)
                    OR (?5 = 0 AND COALESCE(NULLIF(TRIM(title), ''), NULL) IS NULL))
               AND (?6 IS NULL OR liked = ?6)
               AND (?7 IS NULL OR commented = ?7)
             ORDER BY collected_at DESC, id DESC
             LIMIT ?8",
        platform_expr, reposted_expr, platform_expr,
    );
    let mut stmt = conn
        .prepare(&query)
        .map_err(|err| format!("failed to prepare fyp_video_views query: {}", err))?;
    let rows = stmt
        .query_map(
            params![
                platform,
                account_id,
                start_ts,
                end_ts,
                has_title.map(|value| if value { 1_i64 } else { 0_i64 }),
                liked,
                commented,
                query_limit
            ],
            |row| {
                Ok(FypVideoViewRecord {
                    id: row.get(0)?,
                    platform: row.get(1)?,
                    account_id: row.get(2)?,
                    session_id: row.get(3)?,
                    video_index: row.get(4)?,
                    video_id: row.get::<_, Option<String>>(5)?.unwrap_or_default(),
                    video_url: row.get::<_, Option<String>>(6)?.unwrap_or_default(),
                    author_handle: row.get::<_, Option<String>>(7)?.unwrap_or_default(),
                    author_name: row.get::<_, Option<String>>(8)?.unwrap_or_default(),
                    title: row.get::<_, Option<String>>(9)?.unwrap_or_default(),
                    description: row.get::<_, Option<String>>(10)?.unwrap_or_default(),
                    watch_seconds: row.get(11)?,
                    liked: row.get::<_, i64>(12)? != 0,
                    followed: row.get::<_, i64>(13)? != 0,
                    commented: row.get::<_, i64>(14)? != 0,
                    reposted: row.get::<_, i64>(15)? != 0,
                    capture_status: row.get(16)?,
                    capture_error: redact_line(
                        &row.get::<_, Option<String>>(17)?.unwrap_or_default(),
                        &[],
                    ),
                    raw_source: row.get::<_, Option<String>>(18)?.unwrap_or_default(),
                    collected_at: row.get(19)?,
                    updated_at: row.get(20)?,
                })
            },
        )
        .map_err(|err| format!("failed to query fyp_video_views: {}", err))?;

    let mut result = Vec::new();
    let mut seen = HashSet::new();
    for row in rows {
        let record = row.map_err(|err| format!("failed to read fyp_video_views row: {}", err))?;
        if seen.insert(fyp_video_view_dedupe_key(&record)) {
            result.push(record);
            if result.len() >= limit {
                break;
            }
        }
    }
    Ok(result)
}

fn fyp_video_view_dedupe_key(row: &FypVideoViewRecord) -> String {
    let scope = format!("{}|{}|{}", row.platform, row.account_id, row.session_id);
    let video_id = normalized_dedupe_text(&row.video_id);
    if !video_id.is_empty() {
        return format!("{}|video_id|{}", scope, video_id);
    }
    let video_url = normalized_dedupe_text(&row.video_url);
    if !video_url.is_empty() {
        return format!("{}|video_url|{}", scope, video_url);
    }
    let title = normalized_dedupe_text(&row.title);
    if !title.is_empty() {
        return format!(
            "{}|title|{}|{}",
            scope,
            normalized_dedupe_text(&row.author_handle),
            title
        );
    }
    format!("{}|row|{}", scope, row.id)
}

fn normalized_dedupe_text(value: &str) -> String {
    value.trim().to_lowercase()
}

#[tauri::command(async)]
pub fn query_scheduler_job_runs(
    filter: SchedulerJobRunFilter,
) -> Result<Vec<SchedulerJobRunRecord>, String> {
    let paths = project_paths()?;
    let db_path = std::path::PathBuf::from(&paths.actions_db_path);
    if !db_path.exists() {
        return Ok(vec![]);
    }

    let conn = crate::sqlite::open_readonly(&db_path)?;
    if !table_exists(&conn, "scheduler_job_runs")? {
        return Ok(vec![]);
    }

    let (query, values) = scheduler_run_query(&filter)?;
    let mut stmt = conn
        .prepare(&query)
        .map_err(|err| format!("failed to prepare scheduler_job_runs query: {}", err))?;
    let rows = stmt
        .query_map(rusqlite::params_from_iter(values), |row| {
            Ok(SchedulerJobRunRecord {
                job_id: row.get(0)?,
                platform: row.get(1)?,
                account_id: row.get(2)?,
                scheduled_run: row.get(3)?,
                status: row.get(4)?,
                started_at: row.get(5)?,
                ended_at: row.get(6)?,
                detail: redact_line(&row.get::<_, Option<String>>(7)?.unwrap_or_default(), &[]),
            })
        })
        .map_err(|err| format!("failed to query scheduler_job_runs: {}", err))?;

    let mut result = Vec::new();
    for row in rows {
        result.push(row.map_err(|err| format!("failed to read scheduler_job_runs row: {}", err))?);
    }
    Ok(result)
}

fn scheduler_run_query(
    filter: &SchedulerJobRunFilter,
) -> Result<(String, Vec<rusqlite::types::Value>), String> {
    let mut query = String::from("SELECT job_id, platform, account_id, scheduled_run, status, started_at, ended_at, detail FROM scheduler_job_runs WHERE 1=1");
    let mut values = Vec::new();
    let platform = normalized_platform_filter(filter.platform.as_deref())?;
    for (column, value) in [
        ("platform", platform.as_deref()),
        ("account_id", optional_trim(filter.account_id.as_deref())),
    ] {
        if let Some(value) = value {
            query.push_str(&format!(" AND {} = ?", column));
            values.push(rusqlite::types::Value::Text(value.to_string()));
        }
    }
    for (operator, value) in [
        (">=", optional_trim(filter.start_ts.as_deref())),
        ("<=", optional_trim(filter.end_ts.as_deref())),
    ] {
        if let Some(value) = value {
            query.push_str(&format!(
                " AND COALESCE(started_at, scheduled_run, created_at) {} ?",
                operator
            ));
            values.push(rusqlite::types::Value::Text(value.to_string()));
        }
    }
    if !filter.include_pending.unwrap_or(false) {
        query.push_str(" AND status <> 'pending'");
    }
    query.push_str(
        " ORDER BY COALESCE(started_at, scheduled_run, created_at) DESC, job_id DESC LIMIT ?",
    );
    values.push(rusqlite::types::Value::Integer(
        normalized_limit(filter.limit) as i64,
    ));
    Ok((query, values))
}

#[tauri::command]
pub fn query_target_engagements(
    filter: TargetRecordFilter,
) -> Result<Vec<TargetEngagementRecord>, String> {
    let paths = project_paths()?;
    let db_path = std::path::PathBuf::from(&paths.actions_db_path);
    if !db_path.exists() {
        return Ok(vec![]);
    }

    let conn = crate::sqlite::open_readonly(&db_path)?;
    if !table_exists(&conn, "target_engagements")? {
        return Ok(vec![]);
    }

    let platform = normalized_platform_filter(filter.platform.as_deref())?;
    let account_id = optional_trim(filter.account_id.as_deref());
    let handle = optional_trim(filter.handle.as_deref()).map(|value| value.trim_start_matches('@'));
    let start_ts = optional_trim(filter.start_ts.as_deref());
    let end_ts = optional_trim(filter.end_ts.as_deref());
    let limit = normalized_limit(filter.limit) as i64;

    let platform_expr = platform_select_expr(&conn, "target_engagements", "our_account")?;
    let query = format!(
        "SELECT {}, our_account, handle, video_id, liked, commented, ts
             FROM target_engagements
             WHERE (?1 IS NULL OR {} = ?1)
               AND (?2 IS NULL OR our_account = ?2)
               AND (?3 IS NULL OR handle = ?3)
               AND (?4 IS NULL OR ts >= ?4)
               AND (?5 IS NULL OR ts <= ?5)
             ORDER BY ts DESC
             LIMIT ?6",
        platform_expr, platform_expr,
    );
    let mut stmt = conn
        .prepare(&query)
        .map_err(|err| format!("failed to prepare target_engagements query: {}", err))?;
    let rows = stmt
        .query_map(
            params![platform, account_id, handle, start_ts, end_ts, limit],
            |row| {
                Ok(TargetEngagementRecord {
                    platform: row.get(0)?,
                    our_account: row.get(1)?,
                    handle: row.get(2)?,
                    video_id: row.get(3)?,
                    liked: row.get::<_, i64>(4)? != 0,
                    commented: row.get::<_, i64>(5)? != 0,
                    ts: row.get(6)?,
                })
            },
        )
        .map_err(|err| format!("failed to query target_engagements: {}", err))?;

    let mut result = Vec::new();
    for row in rows {
        result.push(row.map_err(|err| format!("failed to read target_engagements row: {}", err))?);
    }
    Ok(result)
}

#[tauri::command]
pub fn query_target_follows(filter: TargetRecordFilter) -> Result<Vec<TargetFollowRecord>, String> {
    let paths = project_paths()?;
    let db_path = std::path::PathBuf::from(&paths.actions_db_path);
    if !db_path.exists() {
        return Ok(vec![]);
    }

    let conn = crate::sqlite::open_readonly(&db_path)?;
    if !table_exists(&conn, "target_follows")? {
        return Ok(vec![]);
    }

    let platform = normalized_platform_filter(filter.platform.as_deref())?;
    let account_id = optional_trim(filter.account_id.as_deref());
    let handle = optional_trim(filter.handle.as_deref()).map(|value| value.trim_start_matches('@'));
    let start_ts = optional_trim(filter.start_ts.as_deref());
    let end_ts = optional_trim(filter.end_ts.as_deref());
    let limit = normalized_limit(filter.limit) as i64;

    let platform_expr = platform_select_expr(&conn, "target_follows", "our_account")?;
    let query = format!(
        "SELECT {}, our_account, handle, followed, ts
             FROM target_follows
             WHERE (?1 IS NULL OR {} = ?1)
               AND (?2 IS NULL OR our_account = ?2)
               AND (?3 IS NULL OR handle = ?3)
               AND (?4 IS NULL OR ts >= ?4)
               AND (?5 IS NULL OR ts <= ?5)
             ORDER BY ts DESC
             LIMIT ?6",
        platform_expr, platform_expr,
    );
    let mut stmt = conn
        .prepare(&query)
        .map_err(|err| format!("failed to prepare target_follows query: {}", err))?;
    let rows = stmt
        .query_map(
            params![platform, account_id, handle, start_ts, end_ts, limit],
            |row| {
                Ok(TargetFollowRecord {
                    platform: row.get(0)?,
                    our_account: row.get(1)?,
                    handle: row.get(2)?,
                    followed: row.get::<_, i64>(3)? != 0,
                    ts: row.get(4)?,
                })
            },
        )
        .map_err(|err| format!("failed to query target_follows: {}", err))?;

    let mut result = Vec::new();
    for row in rows {
        result.push(row.map_err(|err| format!("failed to read target_follows row: {}", err))?);
    }
    Ok(result)
}

#[tauri::command]
pub fn query_target_watermarks(
    filter: Option<TargetRecordFilter>,
) -> Result<Vec<TargetWatermark>, String> {
    let filter = filter.unwrap_or_default();
    let paths = project_paths()?;
    let db_path = std::path::PathBuf::from(&paths.actions_db_path);
    if !db_path.exists() {
        return Ok(vec![]);
    }

    let conn = crate::sqlite::open_readonly(&db_path)?;
    if !table_exists(&conn, "target_engagements")? {
        return Ok(vec![]);
    }

    let platform = normalized_platform_filter(filter.platform.as_deref())?;
    let account_id = optional_trim(filter.account_id.as_deref());
    let handle = optional_trim(filter.handle.as_deref()).map(|value| value.trim_start_matches('@'));
    let start_ts = optional_trim(filter.start_ts.as_deref());
    let end_ts = optional_trim(filter.end_ts.as_deref());
    let limit = normalized_limit(filter.limit) as i64;

    let platform_expr = platform_select_expr(&conn, "target_engagements", "our_account")?;
    let query = format!(
        "SELECT {}, our_account, handle, video_id, liked, commented, ts
             FROM target_engagements
             WHERE (?1 IS NULL OR {} = ?1)
               AND (?2 IS NULL OR our_account = ?2)
               AND (?3 IS NULL OR handle = ?3)
               AND (?4 IS NULL OR ts >= ?4)
               AND (?5 IS NULL OR ts <= ?5)
             ORDER BY ts DESC
             LIMIT ?6",
        platform_expr, platform_expr,
    );
    let mut stmt = conn
        .prepare(&query)
        .map_err(|err| format!("failed to prepare target watermark query: {}", err))?;
    let rows = stmt
        .query_map(
            params![platform, account_id, handle, start_ts, end_ts, limit],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, i64>(4)?,
                    row.get::<_, i64>(5)?,
                    row.get::<_, String>(6)?,
                ))
            },
        )
        .map_err(|err| format!("failed to query target watermarks: {}", err))?;

    let mut watermarks: HashMap<(String, String, String), TargetWatermark> = HashMap::new();
    for row in rows {
        let (platform, our_account, handle, video_id, liked, commented, ts) =
            row.map_err(|err| format!("failed to read target watermark row: {}", err))?;
        let key = (platform.clone(), our_account.clone(), handle.clone());
        let entry = watermarks.entry(key).or_insert_with(|| TargetWatermark {
            platform,
            our_account,
            handle,
            max_video_id: None,
            latest_ts: None,
            videos: 0,
            likes: 0,
            comments: 0,
        });
        entry.videos += 1;
        entry.likes += liked.max(0) as usize;
        entry.comments += commented.max(0) as usize;
        if entry
            .latest_ts
            .as_deref()
            .map(|current| ts.as_str() > current)
            .unwrap_or(true)
        {
            entry.latest_ts = Some(ts);
        }
        if !video_id.trim().is_empty()
            && entry
                .max_video_id
                .as_deref()
                .map(|current| video_id_is_greater(&video_id, current))
                .unwrap_or(true)
        {
            entry.max_video_id = Some(video_id);
        }
    }

    let mut result = watermarks.into_values().collect::<Vec<_>>();
    result.sort_by(|left, right| {
        right
            .latest_ts
            .cmp(&left.latest_ts)
            .then_with(|| left.our_account.cmp(&right.our_account))
            .then_with(|| left.handle.cmp(&right.handle))
    });
    Ok(result)
}

#[tauri::command]
pub fn query_target_stats(filter: StatsScopeRequest) -> Result<TargetStatsSummary, String> {
    let (start_ts, end_ts, scope, label) = resolve_scope(&filter);
    let platform = normalized_platform_filter(filter.platform.as_deref())?;
    let account_id = optional_trim(filter.account_id.as_deref());
    let paths = project_paths()?;
    let db_path = std::path::PathBuf::from(&paths.actions_db_path);
    if !db_path.exists() {
        return Ok(TargetStatsSummary {
            scope,
            label,
            by_account: vec![],
            by_handle: vec![],
        });
    }

    let conn = crate::sqlite::open_readonly(&db_path)?;
    let watermarks = if table_exists(&conn, "target_engagements")? {
        query_target_engagement_rows(
            &conn,
            platform.as_deref(),
            account_id,
            start_ts.as_deref(),
            end_ts.as_deref(),
        )?
    } else {
        vec![]
    };
    let follows = if table_exists(&conn, "target_follows")? {
        query_target_follow_rows(
            &conn,
            platform.as_deref(),
            account_id,
            start_ts.as_deref(),
            end_ts.as_deref(),
        )?
    } else {
        vec![]
    };

    let mut by_account: HashMap<(String, String), AccountStatsAccumulator> = HashMap::new();
    let mut by_handle: HashMap<String, HandleStatsAccumulator> = HashMap::new();

    for row in watermarks {
        let account_entry = by_account
            .entry((row.platform.clone(), row.our_account.clone()))
            .or_default();
        account_entry.videos += 1;
        account_entry.likes += row.liked.max(0) as usize;
        account_entry.comments += row.commented.max(0) as usize;
        account_entry.handles.insert(row.handle.clone());

        let handle_entry = by_handle.entry(row.handle.clone()).or_default();
        handle_entry.videos += 1;
        handle_entry.likes += row.liked.max(0) as usize;
        handle_entry.comments += row.commented.max(0) as usize;
        handle_entry.accounts.insert(row.our_account);
    }

    for (platform, our_account, handle) in follows {
        let account_entry = by_account
            .entry((platform.clone(), our_account.clone()))
            .or_default();
        account_entry.follows += 1;
        account_entry.handles.insert(handle.clone());

        let handle_entry = by_handle.entry(handle).or_default();
        handle_entry.follows += 1;
        handle_entry.accounts.insert(our_account);
    }

    let mut account_rows = by_account
        .into_iter()
        .map(|((platform, account_id), stats)| TargetAccountStats {
            platform,
            account_id,
            videos: stats.videos,
            likes: stats.likes,
            comments: stats.comments,
            follows: stats.follows,
            handles: sorted_set(stats.handles),
        })
        .collect::<Vec<_>>();
    account_rows.sort_by(|left, right| left.account_id.cmp(&right.account_id));

    let mut handle_rows = by_handle
        .into_iter()
        .map(|(handle, stats)| TargetHandleStats {
            handle,
            videos: stats.videos,
            likes: stats.likes,
            comments: stats.comments,
            follows: stats.follows,
            accounts: sorted_set(stats.accounts),
        })
        .collect::<Vec<_>>();
    handle_rows.sort_by(|left, right| left.handle.cmp(&right.handle));

    Ok(TargetStatsSummary {
        scope,
        label,
        by_account: account_rows,
        by_handle: handle_rows,
    })
}

#[tauri::command]
pub fn reset_target_watermark(
    request: ResetTargetWatermarkRequest,
) -> Result<ResetTargetWatermarkResult, String> {
    let account_id = request
        .account_id
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty());
    let handle = request
        .handle
        .as_deref()
        .map(str::trim)
        .map(|value| value.trim_start_matches('@'))
        .filter(|value| !value.is_empty());

    if account_id.is_none() && handle.is_none() {
        return Err("reset requires accountId or handle".to_string());
    }

    let paths = project_paths()?;
    let db_path = std::path::PathBuf::from(&paths.actions_db_path);
    if !db_path.exists() {
        return Ok(ResetTargetWatermarkResult { deleted_rows: 0 });
    }

    let conn = Connection::open(&db_path)
        .map_err(|err| format!("failed to open {}: {}", paths.actions_db_path, err))?;
    if !table_exists(&conn, "target_engagements")? {
        return Ok(ResetTargetWatermarkResult { deleted_rows: 0 });
    }

    let deleted_rows = match (account_id, handle) {
        (Some(account_id), Some(handle)) => conn.execute(
            "DELETE FROM target_engagements WHERE our_account = ?1 AND handle = ?2",
            params![account_id, handle],
        ),
        (Some(account_id), None) => conn.execute(
            "DELETE FROM target_engagements WHERE our_account = ?1",
            params![account_id],
        ),
        (None, Some(handle)) => conn.execute(
            "DELETE FROM target_engagements WHERE handle = ?1",
            params![handle],
        ),
        (None, None) => unreachable!(),
    }
    .map_err(|err| format!("failed to reset target watermark: {}", err))?;

    Ok(ResetTargetWatermarkResult { deleted_rows })
}

#[derive(Default)]
struct TodayDbStats {
    completed_accounts: usize,
    failed_accounts: usize,
    target_interactions: usize,
}

#[derive(Default)]
struct AccountStatsAccumulator {
    videos: usize,
    likes: usize,
    comments: usize,
    follows: usize,
    handles: HashSet<String>,
}

#[derive(Default)]
struct ActionStatsAccumulator {
    ok: usize,
    err: usize,
    skip: usize,
    videos: usize,
    likes: usize,
    follows: usize,
    comments: usize,
    reposts: usize,
}

#[derive(Default)]
struct HandleStatsAccumulator {
    videos: usize,
    likes: usize,
    comments: usize,
    follows: usize,
    accounts: HashSet<String>,
}

struct TargetEngagementRow {
    platform: String,
    our_account: String,
    handle: String,
    liked: i64,
    commented: i64,
}

fn read_today_db_stats(today: &str, platform: &str) -> Result<TodayDbStats, String> {
    let paths = project_paths()?;
    let db_path = std::path::PathBuf::from(&paths.actions_db_path);
    if !db_path.exists() {
        return Ok(TodayDbStats::default());
    }

    let conn = crate::sqlite::open_readonly(&db_path)?;
    let day_prefix = format!("{}%", today);
    let action_log_platform_expr = platform_select_expr(&conn, "action_log", "account_id")?;
    let target_platform_expr = platform_select_expr(&conn, "target_engagements", "our_account")?;

    let completed_accounts: usize = conn
        .query_row(
            &format!(
                "SELECT COUNT(DISTINCT account_id) FROM action_log
                 WHERE {} = ?1 AND action IN ('fyp_browse','following_feed_browse') AND status='ok' AND ts LIKE ?2",
                action_log_platform_expr
            ),
            params![platform, day_prefix.as_str()],
            |row| row.get::<_, i64>(0),
        )
        .unwrap_or(0)
        .max(0) as usize;
    let failed_accounts: usize = conn
        .query_row(
            &format!(
                "SELECT COUNT(DISTINCT account_id) FROM action_log
                 WHERE {} = ?1 AND status='error' AND ts LIKE ?2",
                action_log_platform_expr
            ),
            params![platform, day_prefix.as_str()],
            |row| row.get::<_, i64>(0),
        )
        .unwrap_or(0)
        .max(0) as usize;
    let target_interactions: usize = conn
        .query_row(
            &format!(
                "SELECT COUNT(*) FROM target_engagements
                 WHERE {} = ?1 AND ts LIKE ?2 AND (liked=1 OR commented=1)",
                target_platform_expr
            ),
            params![platform, day_prefix.as_str()],
            |row| row.get::<_, i64>(0),
        )
        .unwrap_or(0)
        .max(0) as usize;

    Ok(TodayDbStats {
        completed_accounts,
        failed_accounts,
        target_interactions,
    })
}

fn query_target_engagement_rows(
    conn: &Connection,
    platform: Option<&str>,
    account_id: Option<&str>,
    start_ts: Option<&str>,
    end_ts: Option<&str>,
) -> Result<Vec<TargetEngagementRow>, String> {
    let platform_expr = platform_select_expr(conn, "target_engagements", "our_account")?;
    let query = format!(
        "SELECT {}, our_account, handle, liked, commented
             FROM target_engagements
             WHERE (?1 IS NULL OR {} = ?1)
               AND (?2 IS NULL OR our_account = ?2)
               AND (?3 IS NULL OR ts >= ?3)
               AND (?4 IS NULL OR ts <= ?4)",
        platform_expr, platform_expr,
    );
    let mut stmt = conn
        .prepare(&query)
        .map_err(|err| format!("failed to prepare target engagement stats query: {}", err))?;
    let rows = stmt
        .query_map(params![platform, account_id, start_ts, end_ts], |row| {
            Ok(TargetEngagementRow {
                platform: row.get(0)?,
                our_account: row.get(1)?,
                handle: row.get(2)?,
                liked: row.get(3)?,
                commented: row.get(4)?,
            })
        })
        .map_err(|err| format!("failed to query target engagement stats: {}", err))?;

    let mut result = Vec::new();
    for row in rows {
        result.push(row.map_err(|err| format!("failed to read target engagement row: {}", err))?);
    }
    Ok(result)
}

fn query_target_follow_rows(
    conn: &Connection,
    platform: Option<&str>,
    account_id: Option<&str>,
    start_ts: Option<&str>,
    end_ts: Option<&str>,
) -> Result<Vec<(String, String, String)>, String> {
    let platform_expr = platform_select_expr(conn, "target_follows", "our_account")?;
    let query = format!(
        "SELECT {}, our_account, handle
             FROM target_follows
             WHERE followed = 1
               AND (?1 IS NULL OR {} = ?1)
               AND (?2 IS NULL OR our_account = ?2)
               AND (?3 IS NULL OR ts >= ?3)
               AND (?4 IS NULL OR ts <= ?4)",
        platform_expr, platform_expr,
    );
    let mut stmt = conn
        .prepare(&query)
        .map_err(|err| format!("failed to prepare target follow stats query: {}", err))?;
    let rows = stmt
        .query_map(params![platform, account_id, start_ts, end_ts], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
            ))
        })
        .map_err(|err| format!("failed to query target follow stats: {}", err))?;

    let mut result = Vec::new();
    for row in rows {
        result.push(row.map_err(|err| format!("failed to read target follow row: {}", err))?);
    }
    Ok(result)
}

const PROFILE_STATS_COLUMNS: &str = "id, platform, account_id, task_run_id, handle,
    following, followers, likes,
    raw_following, raw_followers, raw_likes,
    approximate_fields_json,
    liked, liked_loaded, liked_complete, liked_status,
    activity_has_liked_your_comment,
    activity_comment_like_notifications_count,
    activity_notifications_scanned,
    activity_status, activity_scope, activity_complete,
    comment_publish_evidence, activity_matches_json,
    status, error, result_json, collected_at, created_at";

fn open_actions_db_if_exists() -> Result<Option<Connection>, String> {
    let paths = project_paths()?;
    let db_path = std::path::PathBuf::from(&paths.actions_db_path);
    if !db_path.exists() {
        return Ok(None);
    }
    crate::sqlite::open_readonly(&db_path).map(Some)
}

fn query_profile_stats_latest_rows(
    conn: &Connection,
    filter: &ProfileStatsFilter,
    limit: Option<usize>,
) -> Result<Vec<ProfileStatsSnapshot>, String> {
    let platform = normalized_platform_filter(filter.platform.as_deref())?;
    let account_id = optional_trim(filter.account_id.as_deref());
    let task_run_id = optional_trim(filter.task_run_id.as_deref());
    let status = optional_trim(filter.status.as_deref());
    let start_ts = optional_trim(filter.start_ts.as_deref());
    let end_ts = optional_trim(filter.end_ts.as_deref());
    let limit = limit.unwrap_or(300).clamp(1, 10_000) as i64;
    let query = format!(
        "SELECT {}, {}
             FROM profile_stats_snapshots AS s
             JOIN (
                 SELECT platform, account_id, MAX(id) AS id
                 FROM profile_stats_snapshots
                 WHERE (?1 IS NULL OR platform = ?1)
                   AND (?2 IS NULL OR account_id = ?2)
                   AND (?3 IS NULL OR task_run_id = ?3)
                   AND (?4 IS NULL OR status = ?4)
                   AND (?5 IS NULL OR collected_at >= ?5)
                   AND (?6 IS NULL OR collected_at <= ?6)
                 GROUP BY platform, account_id
             ) AS latest ON latest.id = s.id
             ORDER BY s.collected_at DESC, s.id DESC
             LIMIT ?7",
        prefixed_profile_stats_columns("s"), profile_repost_columns(conn, "s.")?
    );
    query_profile_stats_rows(
        conn,
        &query,
        params![
            platform,
            account_id,
            task_run_id,
            status,
            start_ts,
            end_ts,
            limit
        ],
        "latest profile stats",
    )
}

fn query_profile_stats_history_rows(
    conn: &Connection,
    filter: &ProfileStatsFilter,
) -> Result<Vec<ProfileStatsSnapshot>, String> {
    let platform = normalized_platform_filter(filter.platform.as_deref())?;
    let account_id = optional_trim(filter.account_id.as_deref());
    let task_run_id = optional_trim(filter.task_run_id.as_deref());
    let status = optional_trim(filter.status.as_deref());
    let start_ts = optional_trim(filter.start_ts.as_deref());
    let end_ts = optional_trim(filter.end_ts.as_deref());
    let limit = normalized_limit(filter.limit) as i64;
    let query = format!(
        "SELECT {}, {}
             FROM profile_stats_snapshots
             WHERE (?1 IS NULL OR platform = ?1)
               AND (?2 IS NULL OR account_id = ?2)
               AND (?3 IS NULL OR task_run_id = ?3)
               AND (?4 IS NULL OR status = ?4)
               AND (?5 IS NULL OR collected_at >= ?5)
               AND (?6 IS NULL OR collected_at <= ?6)
             ORDER BY collected_at DESC, id DESC
             LIMIT ?7",
        PROFILE_STATS_COLUMNS, profile_repost_columns(conn, "")?
    );
    query_profile_stats_rows(
        conn,
        &query,
        params![
            platform,
            account_id,
            task_run_id,
            status,
            start_ts,
            end_ts,
            limit
        ],
        "profile stats history",
    )
}

fn query_profile_stats_detail_row(
    conn: &Connection,
    request: &ProfileStatsDetailRequest,
) -> Result<Option<ProfileStatsSnapshot>, String> {
    if let Some(id) = request.id {
        let query = format!(
            "SELECT {}, {} FROM profile_stats_snapshots WHERE id = ?1 LIMIT 1",
            PROFILE_STATS_COLUMNS, profile_repost_columns(conn, "")?
        );
        return conn
            .query_row(&query, params![id], map_profile_stats_snapshot)
            .optional()
            .map_err(|err| format!("failed to query profile stats detail: {}", err));
    }

    let task_run_id = optional_trim(request.task_run_id.as_deref())
        .ok_or_else(|| "profile stats detail requires id or taskRunId".to_string())?;
    let query = format!(
        "SELECT {}, {}
             FROM profile_stats_snapshots
             WHERE task_run_id = ?1
             ORDER BY collected_at DESC, id DESC
             LIMIT 1",
        PROFILE_STATS_COLUMNS, profile_repost_columns(conn, "")?
    );
    conn.query_row(&query, params![task_run_id], map_profile_stats_snapshot)
        .optional()
        .map_err(|err| format!("failed to query profile stats detail: {}", err))
}

fn query_profile_stats_summary_rows(
    conn: &Connection,
    filter: &ProfileStatsFilter,
    configured_account_count: Option<usize>,
) -> Result<ProfileStatsSummary, String> {
    let latest_rows = query_profile_stats_latest_rows(conn, filter, Some(10_000))?;
    let platform = normalized_platform_filter(filter.platform.as_deref())?;
    let account_id = optional_trim(filter.account_id.as_deref());
    let task_run_id = optional_trim(filter.task_run_id.as_deref());
    let status = optional_trim(filter.status.as_deref());
    let start_ts = optional_trim(filter.start_ts.as_deref());
    let end_ts = optional_trim(filter.end_ts.as_deref());
    let recent24h_count = conn
        .query_row(
            "SELECT COUNT(*)
                 FROM profile_stats_snapshots
                 WHERE (?1 IS NULL OR platform = ?1)
                   AND (?2 IS NULL OR account_id = ?2)
                   AND (?3 IS NULL OR task_run_id = ?3)
                   AND (?4 IS NULL OR status = ?4)
                   AND (?5 IS NULL OR collected_at >= ?5)
                   AND (?6 IS NULL OR collected_at <= ?6)
                   AND datetime(collected_at) >= datetime('now', '-1 day')",
            params![platform, account_id, task_run_id, status, start_ts, end_ts],
            |row| row.get::<_, i64>(0),
        )
        .unwrap_or(0)
        .max(0) as usize;

    let mut summary = ProfileStatsSummary {
        account_count: configured_account_count.unwrap_or(latest_rows.len()),
        collected_account_count: latest_rows.len(),
        recent24h_count,
        ..ProfileStatsSummary::default()
    };
    for row in latest_rows {
        match row.status.as_str() {
            "success" => summary.success_count += 1,
            "partial_success" | "partial" => summary.partial_success_count += 1,
            "failed" | "error" => summary.failed_count += 1,
            _ => {}
        }
        if row
            .comment_publish_evidence
            .as_deref()
            .map(|value| value == "observed")
            .unwrap_or(false)
            || row.activity_has_liked_your_comment == Some(true)
        {
            summary.comment_evidence_account_count += 1;
        }
        summary.total_following += row.following.unwrap_or(0).max(0);
        summary.total_followers += row.followers.unwrap_or(0).max(0);
        summary.total_likes += row.likes.unwrap_or(0).max(0);
        summary.total_liked += row.liked.unwrap_or(0).max(0);
        let reposts_complete = row.reposts_complete == Some(true) && row.reposts.is_some();
        let reposts = if reposts_complete { row.reposts.unwrap_or(0) }
            else { row.reposts_loaded.unwrap_or(0) }.max(0);
        summary.total_reposts += reposts;
        if reposts_complete || reposts > 0 {
            summary.reposts_observed_account_count += 1;
        }
        if !reposts_complete {
            summary.reposts_incomplete_account_count += 1;
        }
    }
    Ok(summary)
}

fn query_profile_stats_rows<P>(
    conn: &Connection,
    query: &str,
    params: P,
    label: &str,
) -> Result<Vec<ProfileStatsSnapshot>, String>
where
    P: rusqlite::Params,
{
    let mut stmt = conn
        .prepare(query)
        .map_err(|err| format!("failed to prepare {} query: {}", label, err))?;
    let rows = stmt
        .query_map(params, map_profile_stats_snapshot)
        .map_err(|err| format!("failed to query {}: {}", label, err))?;
    let mut result = Vec::new();
    for row in rows {
        result.push(row.map_err(|err| format!("failed to read {} row: {}", label, err))?);
    }
    Ok(result)
}

fn map_profile_stats_snapshot(row: &rusqlite::Row<'_>) -> rusqlite::Result<ProfileStatsSnapshot> {
    Ok(ProfileStatsSnapshot {
        id: row.get(0)?,
        platform: row.get(1)?,
        account_id: row.get(2)?,
        task_run_id: row.get(3)?,
        handle: row.get(4)?,
        following: row.get(5)?,
        followers: row.get(6)?,
        likes: row.get(7)?,
        raw_following: row.get(8)?,
        raw_followers: row.get(9)?,
        raw_likes: row.get(10)?,
        approximate_fields_json: row.get(11)?,
        liked: row.get(12)?,
        liked_loaded: row.get(13)?,
        liked_complete: optional_sqlite_bool(row.get(14)?),
        liked_status: row.get(15)?,
        reposts: row.get(29)?,
        reposts_loaded: row.get(30)?,
        reposts_complete: optional_sqlite_bool(row.get(31)?),
        reposts_status: row.get(32)?,
        activity_has_liked_your_comment: optional_sqlite_bool(row.get(16)?),
        activity_comment_like_notifications_count: row.get(17)?,
        activity_notifications_scanned: row.get(18)?,
        activity_status: row.get(19)?,
        activity_scope: row.get(20)?,
        activity_complete: optional_sqlite_bool(row.get(21)?),
        comment_publish_evidence: row.get(22)?,
        activity_matches_json: row.get(23)?,
        status: row.get(24)?,
        error: row.get(25)?,
        result_json: row.get(26)?,
        collected_at: row.get(27)?,
        created_at: row.get(28)?,
    })
}

fn optional_sqlite_bool(value: Option<i64>) -> Option<bool> {
    value.map(|value| value != 0)
}

fn prefixed_profile_stats_columns(prefix: &str) -> String {
    PROFILE_STATS_COLUMNS
        .split(',')
        .map(str::trim)
        .map(|column| format!("{}.{}", prefix, column))
        .collect::<Vec<_>>()
        .join(", ")
}

pub(super) fn profile_repost_columns(conn: &Connection, prefix: &str) -> Result<String, String> {
    let mut columns = Vec::new();
    for name in ["reposts", "reposts_loaded", "reposts_complete", "reposts_status"] {
        columns.push(if table_column_exists(conn, "profile_stats_snapshots", name)? {
            format!("{}{}", prefix, name)
        } else {
            format!("NULL AS {}", name)
        });
    }
    Ok(columns.join(", "))
}

fn profile_stats_configured_account_count(
    filter: &ProfileStatsFilter,
) -> Result<Option<usize>, String> {
    let platform = normalized_platform_filter(filter.platform.as_deref())?;
    let account_id = optional_trim(filter.account_id.as_deref());
    let config = load_config()?;
    Ok(Some(
        config
            .accounts()
            .iter()
            .filter(|account| account.enabled())
            .filter(|account| {
                platform
                    .as_deref()
                    .map(|platform| account.platform() == platform)
                    .unwrap_or(account.platform() == "tiktok")
            })
            .filter(|account| {
                account_id
                    .map(|account_id| account.id() == account_id)
                    .unwrap_or(true)
            })
            .count(),
    ))
}

fn table_exists(conn: &Connection, table_name: &str) -> Result<bool, String> {
    conn.query_row(
        "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name=?1",
        params![table_name],
        |row| row.get::<_, i64>(0),
    )
    .map(|count| count > 0)
    .map_err(|err| format!("failed to inspect SQLite schema: {}", err))
}

fn table_column_exists(
    conn: &Connection,
    table_name: &str,
    column_name: &str,
) -> Result<bool, String> {
    let mut stmt = conn
        .prepare(&format!("PRAGMA table_info({})", table_name))
        .map_err(|err| format!("failed to inspect SQLite table {}: {}", table_name, err))?;
    let rows = stmt
        .query_map([], |row| row.get::<_, String>(1))
        .map_err(|err| {
            format!(
                "failed to inspect SQLite columns for {}: {}",
                table_name, err
            )
        })?;
    for row in rows {
        if row.map_err(|err| format!("failed to read SQLite column metadata: {}", err))?
            == column_name
        {
            return Ok(true);
        }
    }
    Ok(false)
}

fn platform_select_expr(
    conn: &Connection,
    table_name: &str,
    _account_column: &str,
) -> Result<String, String> {
    if table_column_exists(conn, table_name, "platform")? {
        Ok("COALESCE(NULLIF(TRIM(platform), ''), 'tiktok')".to_string())
    } else {
        Ok("'tiktok'".to_string())
    }
}

fn normalized_platform_filter(value: Option<&str>) -> Result<Option<String>, String> {
    let Some(value) = optional_trim(value) else {
        return Ok(None);
    };
    if value == "all" {
        return Ok(None);
    }
    if matches!(value, "tiktok" | "instagram" | "whatsapp" | "douyin") {
        Ok(Some(value.to_string()))
    } else {
        Err(format!("unsupported platform filter '{}'", value))
    }
}

fn optional_trim(value: Option<&str>) -> Option<&str> {
    value.map(str::trim).filter(|value| !value.is_empty())
}

fn normalized_limit(limit: Option<usize>) -> usize {
    limit.unwrap_or(300).clamp(1, 1000)
}

fn resolve_scope(filter: &StatsScopeRequest) -> (Option<String>, Option<String>, String, String) {
    let scope = filter
        .scope
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or("all");
    match scope {
        "today" => {
            let start = Local::now()
                .date_naive()
                .and_hms_opt(0, 0, 0)
                .unwrap()
                .format("%Y-%m-%dT%H:%M:%S")
                .to_string();
            (
                Some(start.clone()),
                None,
                "today".to_string(),
                format!("今日（{}）", &start[..10]),
            )
        }
        "recent_days" => {
            let days = filter.days.unwrap_or(7).clamp(1, 365);
            let start = (Local::now() - Duration::days(days))
                .format("%Y-%m-%dT%H:%M:%S")
                .to_string();
            (
                Some(start),
                None,
                "recent_days".to_string(),
                format!("最近 {} 天", days),
            )
        }
        "custom" => (
            optional_trim(filter.start_ts.as_deref()).map(|value| value.to_string()),
            optional_trim(filter.end_ts.as_deref()).map(|value| value.to_string()),
            "custom".to_string(),
            "自定义范围".to_string(),
        ),
        _ => (None, None, "all".to_string(), "全部".to_string()),
    }
}

fn parse_detail_count(detail: &str, key: &str) -> usize {
    let needle = format!("{}=", key);
    detail
        .split_whitespace()
        .find_map(|part| {
            part.strip_prefix(&needle)
                .and_then(|value| value.parse::<i64>().ok())
                .map(|value| value.max(0) as usize)
        })
        .unwrap_or(0)
}

fn total_fyp_stats(rows: &[FypAccountStats]) -> FypStatsTotal {
    rows.iter().fold(
        FypStatsTotal {
            accounts: rows.len(),
            ..FypStatsTotal::default()
        },
        |mut total, row| {
            total.ok += row.ok;
            total.err += row.err;
            total.skip += row.skip;
            total.videos += row.videos;
            total.likes += row.likes;
            total.follows += row.follows;
            total.comments += row.comments;
            total.reposts += row.reposts;
            total
        },
    )
}

fn video_id_is_greater(candidate: &str, current: &str) -> bool {
    let candidate = candidate.trim();
    let current = current.trim();
    let candidate_numeric = candidate.chars().all(|ch| ch.is_ascii_digit());
    let current_numeric = current.chars().all(|ch| ch.is_ascii_digit());
    if candidate_numeric && current_numeric {
        return candidate
            .len()
            .cmp(&current.len())
            .then_with(|| candidate.cmp(current))
            .is_gt();
    }
    candidate > current
}

fn sorted_set(values: HashSet<String>) -> Vec<String> {
    let mut result = values.into_iter().collect::<Vec<_>>();
    result.sort();
    result
}

#[cfg(test)]
mod tests {
    #[test]
    fn cleanup_preserves_all_time_and_exact_custom_range_statistics() {
        let dir = std::env::current_dir().unwrap().join(format!("stats-retention-test-{}",
            chrono::Utc::now().timestamp_nanos_opt().unwrap()));
        std::fs::create_dir(&dir).unwrap();
        let path = dir.join("actions.db");
        let conn = Connection::open(&path).unwrap();
        conn.execute_batch("CREATE TABLE action_log(id INTEGER PRIMARY KEY,platform TEXT,account_id TEXT,action TEXT,status TEXT,detail TEXT,ts TEXT);
            INSERT INTO action_log VALUES
            (1,'tiktok','a','fyp_browse','ok','videos=12','2026-10-01T12:00:00.001'),
            (2,'tiktok','a','like','ok','count=4','2026-10-01T12:00:01.001'),
            (3,'tiktok','a','session','error','long error text','2026-10-01T12:00:02.001'),
            (4,'tiktok','a','close','ok','','2026-11-25T12:00:03.001'),
            (5,'instagram','b','fyp_browse','ok','videos=2','2026-10-01T12:00:00.001');").unwrap();
        let ranges = [(None,None,None), (Some("2026-10-01T12:00:00.500"),Some("2026-10-01T12:00:01.500"),Some("tiktok")),
            (Some("2026-11-18"),None,Some("tiktok"))];
        let before: Vec<_> = ranges.iter().map(|(start,end,platform)|
            serde_json::to_value(collect_fyp_stats(&conn,*start,*end,*platform,None).unwrap()).unwrap()).collect();
        for _ in 0..2 { crate::retention::clean_database(&path,"2026-11-18",&dir.join("run.lock")).unwrap(); }
        for (index,(start,end,platform)) in ranges.iter().enumerate() {
            let after = serde_json::to_value(collect_fyp_stats(&conn,*start,*end,*platform,None).unwrap()).unwrap();
            assert_eq!(before[index], after);
        }
        drop(conn);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn scheduler_filters_match_legacy_query_for_every_optional_filter() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE scheduler_job_runs (job_id TEXT PRIMARY KEY, platform TEXT, account_id TEXT, scheduled_run TEXT, status TEXT, created_at TEXT, started_at TEXT, ended_at TEXT, detail TEXT);
            INSERT INTO scheduler_job_runs VALUES
            ('a','tiktok','one','2026-01-02','success','2026-01-01','2026-01-03',NULL,''),
            ('b','tiktok','two','2026-01-04','pending','2026-01-01',NULL,NULL,''),
            ('c','instagram','one',NULL,'failed','2026-01-02',NULL,NULL,''),
            ('d','tiktok','one',NULL,'skipped','2026-01-02',NULL,NULL,'');").unwrap();
        for platform in [None, Some("tiktok"), Some("all")] {
            for account in [None, Some("one"), Some("missing")] {
                for start in [None, Some("2026-01-02")] {
                    for end in [None, Some("2026-01-03")] {
                        for pending in [false, true] {
                            for limit in [1, 120] {
                                let filter = super::SchedulerJobRunFilter {
                                    platform: platform.map(String::from),
                                    account_id: account.map(String::from),
                                    start_ts: start.map(String::from),
                                    end_ts: end.map(String::from),
                                    include_pending: Some(pending),
                                    limit: Some(limit),
                                };
                                let (sql, values) = super::scheduler_run_query(&filter).unwrap();
                                let rows = conn
                                    .prepare(&sql)
                                    .unwrap()
                                    .query_map(rusqlite::params_from_iter(values), |r| {
                                        r.get::<_, String>(0)
                                    })
                                    .unwrap()
                                    .collect::<Result<Vec<_>, _>>()
                                    .unwrap();
                                let normalized =
                                    super::normalized_platform_filter(platform).unwrap();
                                let old = "SELECT job_id FROM scheduler_job_runs WHERE (?1 IS NULL OR platform=?1) AND (?2 IS NULL OR account_id=?2) AND (?3 IS NULL OR COALESCE(started_at,scheduled_run,created_at)>=?3) AND (?4 IS NULL OR COALESCE(started_at,scheduled_run,created_at)<=?4) AND (?5 OR status <> 'pending') ORDER BY COALESCE(started_at,scheduled_run,created_at) DESC, job_id DESC LIMIT ?6";
                                let expected = conn
                                    .prepare(old)
                                    .unwrap()
                                    .query_map(
                                        rusqlite::params![
                                            normalized,
                                            account,
                                            start,
                                            end,
                                            pending,
                                            limit as i64
                                        ],
                                        |r| r.get::<_, String>(0),
                                    )
                                    .unwrap()
                                    .collect::<Result<Vec<_>, _>>()
                                    .unwrap();
                                assert_eq!(rows, expected);
                            }
                        }
                    }
                }
            }
        }
        let filter = super::SchedulerJobRunFilter {
            platform: Some("tiktok' OR 1=1".into()),
            account_id: None,
            start_ts: None,
            end_ts: None,
            include_pending: None,
            limit: None,
        };
        assert!(super::scheduler_run_query(&filter).is_err());
    }

    use super::*;

    #[test]
    fn sqlite_helpers_query_target_tables() {
        let conn = Connection::open_in_memory().expect("in-memory sqlite should open");
        conn.execute_batch(
            "
            CREATE TABLE target_engagements (
                our_account TEXT,
                handle TEXT,
                video_id TEXT,
                liked INTEGER,
                commented INTEGER,
                ts TEXT
            );
            CREATE TABLE target_follows (
                our_account TEXT,
                handle TEXT,
                followed INTEGER,
                ts TEXT
            );
            INSERT INTO target_engagements VALUES ('acct_1', 'brand', '100', 1, 0, '2026-07-22T08:00:00');
            INSERT INTO target_engagements VALUES ('acct_2', 'brand', '101', 0, 1, '2026-07-21T08:00:00');
            INSERT INTO target_follows VALUES ('acct_1', 'brand', 1, '2026-07-22T09:00:00');
            INSERT INTO target_follows VALUES ('acct_2', 'brand', 0, '2026-07-22T09:00:00');
            ",
        )
        .expect("test schema should be created");

        assert!(table_exists(&conn, "target_engagements").expect("schema should be inspectable"));
        assert!(!table_exists(&conn, "missing_table").expect("schema should be inspectable"));

        let engagements = query_target_engagement_rows(
            &conn,
            Some("tiktok"),
            None,
            Some("2026-07-22T00:00:00"),
            Some("2026-07-22T23:59:59"),
        )
        .expect("target engagement rows should query");
        let follows = query_target_follow_rows(
            &conn,
            Some("tiktok"),
            None,
            Some("2026-07-22T00:00:00"),
            Some("2026-07-22T23:59:59"),
        )
        .expect("target follow rows should query");

        assert_eq!(engagements.len(), 1);
        assert_eq!(engagements[0].platform, "tiktok");
        assert_eq!(engagements[0].our_account, "acct_1");
        assert_eq!(engagements[0].liked, 1);
        assert_eq!(
            follows,
            vec![(
                "tiktok".to_string(),
                "acct_1".to_string(),
                "brand".to_string()
            )]
        );
    }

    #[test]
    fn sqlite_platform_filter_uses_explicit_platform_column() {
        let conn = Connection::open_in_memory().expect("in-memory sqlite should open");
        conn.execute_batch(
            "
            CREATE TABLE target_engagements (
                platform TEXT,
                our_account TEXT,
                handle TEXT,
                video_id TEXT,
                liked INTEGER,
                commented INTEGER,
                ts TEXT
            );
            CREATE TABLE target_follows (
                platform TEXT,
                our_account TEXT,
                handle TEXT,
                followed INTEGER,
                ts TEXT
            );
            INSERT INTO target_engagements VALUES ('tiktok', 'acct_1', 'brand', '100', 1, 0, '2026-07-22T08:00:00');
            INSERT INTO target_engagements VALUES ('instagram', 'ig_1', 'brand', '200', 1, 1, '2026-07-22T08:00:00');
            INSERT INTO target_engagements VALUES ('', 'legacy_1', 'brand', '300', 1, 0, '2026-07-22T08:00:00');
            INSERT INTO target_follows VALUES ('tiktok', 'acct_1', 'brand', 1, '2026-07-22T09:00:00');
            INSERT INTO target_follows VALUES ('instagram', 'ig_1', 'brand', 1, '2026-07-22T09:00:00');
            ",
        )
        .expect("test schema should be created");

        let instagram_rows =
            query_target_engagement_rows(&conn, Some("instagram"), None, None, None)
                .expect("instagram target engagement rows should query");
        let tiktok_rows = query_target_engagement_rows(&conn, Some("tiktok"), None, None, None)
            .expect("tiktok target engagement rows should query");
        let all_rows = query_target_engagement_rows(&conn, None, None, None, None)
            .expect("all target engagement rows should query");
        let instagram_follows =
            query_target_follow_rows(&conn, Some("instagram"), None, None, None)
                .expect("instagram target follow rows should query");

        assert_eq!(instagram_rows.len(), 1);
        assert_eq!(instagram_rows[0].platform, "instagram");
        assert_eq!(instagram_rows[0].our_account, "ig_1");
        assert_eq!(tiktok_rows.len(), 2);
        assert_eq!(all_rows.len(), 3);
        assert_eq!(
            instagram_follows,
            vec![(
                "instagram".to_string(),
                "ig_1".to_string(),
                "brand".to_string()
            )]
        );
    }

    #[test]
    fn detail_count_parser_matches_stats_cli_shape() {
        assert_eq!(parse_detail_count("videos=5 count=2", "videos"), 5);
        assert_eq!(parse_detail_count("videos=bad count=2", "videos"), 0);
        assert_eq!(parse_detail_count("", "videos"), 0);
    }

    #[test]
    fn sqlite_helpers_query_fyp_video_views_with_filters() {
        let conn = Connection::open_in_memory().expect("in-memory sqlite should open");
        conn.execute_batch(
            "
            CREATE TABLE fyp_video_views (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                platform TEXT NOT NULL,
                account_id TEXT NOT NULL,
                session_id TEXT NOT NULL,
                video_index INTEGER NOT NULL,
                video_id TEXT,
                video_url TEXT,
                author_handle TEXT,
                author_name TEXT,
                title TEXT,
                description TEXT,
                watch_seconds REAL,
                liked INTEGER DEFAULT 0,
                followed INTEGER DEFAULT 0,
                commented INTEGER DEFAULT 0,
                capture_status TEXT NOT NULL,
                capture_error TEXT,
                raw_source TEXT,
                collected_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
            INSERT INTO fyp_video_views (
                platform, account_id, session_id, video_index, video_id, video_url,
                author_handle, title, description, watch_seconds, liked, followed,
                commented, capture_status, raw_source, collected_at, updated_at
            ) VALUES
            ('tiktok', 'acct_1', 's1', 1, '100', 'https://www.tiktok.com/@a/video/100',
             'a', 'First title', 'First desc', 4.0, 1, 0, 0, 'ok', 'dom_caption',
             '2026-08-09T08:00:00', '2026-08-09T08:00:01'),
            ('tiktok', 'acct_1', 's1', 2, '101', 'https://www.tiktok.com/@a/video/101',
             'a', '', 'No title desc', 6.0, 0, 0, 1, 'partial', 'meta_title',
             '2026-08-09T08:01:00', '2026-08-09T08:01:01'),
            ('instagram', 'ig_1', 's2', 1, '200', '',
             'ig', 'Other platform', '', 3.0, 1, 0, 1, 'ok', 'dom_caption',
             '2026-08-09T08:02:00', '2026-08-09T08:02:01');
            ",
        )
        .expect("test schema should be created");

        let rows = query_fyp_video_view_rows(
            &conn,
            &FypVideoViewFilter {
                platform: Some("tiktok".to_string()),
                account_id: Some("acct_1".to_string()),
                start_ts: None,
                end_ts: None,
                has_title: Some(true),
                liked: Some(true),
                commented: None,
                limit: Some(50),
            },
        )
        .expect("fyp video rows should query");

        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].platform, "tiktok");
        assert_eq!(rows[0].account_id, "acct_1");
        assert_eq!(rows[0].video_id, "100");
        assert_eq!(rows[0].title, "First title");
        assert!(rows[0].liked);
        assert!(!rows[0].commented);
        assert!(!rows[0].reposted);

        conn.execute("ALTER TABLE fyp_video_views ADD COLUMN reposted INTEGER DEFAULT 0", [])
            .expect("repost column should be added");
        conn.execute("UPDATE fyp_video_views SET reposted=1 WHERE video_id='100'", [])
            .expect("repost flag should update");
        let reposted_rows = query_fyp_video_view_rows(
            &conn,
            &FypVideoViewFilter {
                platform: Some("tiktok".to_string()),
                account_id: Some("acct_1".to_string()),
                start_ts: None, end_ts: None, has_title: Some(true),
                liked: Some(true), commented: None, limit: Some(50),
            },
        ).expect("reposted fyp video rows should query");
        assert!(reposted_rows[0].reposted);

        let no_title_rows = query_fyp_video_view_rows(
            &conn,
            &FypVideoViewFilter {
                platform: Some("tiktok".to_string()),
                account_id: Some("acct_1".to_string()),
                start_ts: None,
                end_ts: None,
                has_title: Some(false),
                liked: None,
                commented: Some(true),
                limit: Some(50),
            },
        )
        .expect("fyp video rows should query");

        assert_eq!(no_title_rows.len(), 1);
        assert_eq!(no_title_rows[0].video_id, "101");
        assert!(no_title_rows[0].commented);
    }

    #[test]
    fn sqlite_helpers_dedupe_fyp_video_views_by_video_identity() {
        let conn = Connection::open_in_memory().expect("in-memory sqlite should open");
        conn.execute_batch(
            "
            CREATE TABLE fyp_video_views (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                platform TEXT NOT NULL,
                account_id TEXT NOT NULL,
                session_id TEXT NOT NULL,
                video_index INTEGER NOT NULL,
                video_id TEXT,
                video_url TEXT,
                author_handle TEXT,
                author_name TEXT,
                title TEXT,
                description TEXT,
                watch_seconds REAL,
                liked INTEGER DEFAULT 0,
                followed INTEGER DEFAULT 0,
                commented INTEGER DEFAULT 0,
                capture_status TEXT NOT NULL,
                capture_error TEXT,
                raw_source TEXT,
                collected_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
            INSERT INTO fyp_video_views (
                platform, account_id, session_id, video_index, video_id, video_url,
                author_handle, title, watch_seconds, liked, followed, commented,
                capture_status, raw_source, collected_at, updated_at
            ) VALUES
            ('tiktok', 'acct_1', 's1', 1, '', '', '', '(2)Watch trending videos for you | TikTok',
             4.0, 0, 0, 0, 'partial', 'meta_title', '2026-08-09T08:00:00', '2026-08-09T08:00:01'),
            ('tiktok', 'acct_1', 's1', 2, '', '', '', '(2)Watch trending videos for you | TikTok',
             6.0, 0, 0, 0, 'partial', 'meta_title', '2026-08-09T08:01:00', '2026-08-09T08:01:01'),
            ('tiktok', 'acct_1', 's1', 3, '100', 'https://www.tiktok.com/@a/video/100',
             'a', 'Stable id', 8.0, 0, 0, 0, 'ok', 'dom_caption',
             '2026-08-09T08:02:00', '2026-08-09T08:02:01'),
            ('tiktok', 'acct_1', 's1', 4, '100', 'https://www.tiktok.com/@a/video/100',
             'a', 'Stable id', 8.0, 1, 0, 0, 'ok', 'dom_caption',
             '2026-08-09T08:03:00', '2026-08-09T08:03:01');
            ",
        )
        .expect("test schema should be created");

        let rows = query_fyp_video_view_rows(
            &conn,
            &FypVideoViewFilter {
                platform: Some("tiktok".to_string()),
                account_id: Some("acct_1".to_string()),
                start_ts: None,
                end_ts: None,
                has_title: Some(true),
                liked: None,
                commented: None,
                limit: Some(50),
            },
        )
        .expect("fyp video rows should query");

        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].video_id, "100");
        assert_eq!(rows[1].title, "(2)Watch trending videos for you | TikTok");
    }

    #[test]
    fn sqlite_helpers_query_profile_stats_snapshots() {
        let conn = Connection::open_in_memory().expect("in-memory sqlite should open");
        create_profile_stats_test_table(&conn);

        let latest = query_profile_stats_latest_rows(
            &conn,
            &ProfileStatsFilter {
                platform: Some("tiktok".to_string()),
                ..ProfileStatsFilter::default()
            },
            Some(50),
        )
        .expect("latest profile stats should query");
        assert_eq!(latest.len(), 2);
        assert_eq!(latest[0].account_id, "acct_2");
        assert_eq!(latest[0].status, "success");
        assert_eq!(latest[0].activity_has_liked_your_comment, Some(true));
        assert_eq!(latest[1].account_id, "acct_1");
        assert_eq!(latest[1].status, "failed");
        assert_eq!(latest[0].reposts, None);
        assert_eq!(latest[0].reposts_loaded, None);
        conn.execute_batch("ALTER TABLE profile_stats_snapshots ADD COLUMN reposts INTEGER;
            ALTER TABLE profile_stats_snapshots ADD COLUMN reposts_loaded INTEGER;
            ALTER TABLE profile_stats_snapshots ADD COLUMN reposts_complete INTEGER;
            ALTER TABLE profile_stats_snapshots ADD COLUMN reposts_status TEXT;
            UPDATE profile_stats_snapshots SET reposts_loaded=20, reposts_complete=0,
                reposts_status='loaded_list_stable' WHERE account_id='acct_2';").unwrap();
        let repost_detail = query_profile_stats_detail_row(&conn, &ProfileStatsDetailRequest {
            id: Some(latest[0].id), task_run_id: None,
        }).unwrap().unwrap();
        assert_eq!(repost_detail.reposts, None);
        assert_eq!(repost_detail.reposts_loaded, Some(20));
        assert_eq!(repost_detail.reposts_complete, Some(false));

        let history = query_profile_stats_history_rows(
            &conn,
            &ProfileStatsFilter {
                platform: Some("tiktok".to_string()),
                account_id: Some("acct_1".to_string()),
                start_ts: Some("2099-01-01T00:00:00+00:00".to_string()),
                end_ts: Some("2099-01-02T00:00:00+00:00".to_string()),
                ..ProfileStatsFilter::default()
            },
        )
        .expect("profile stats history should query");
        assert_eq!(history.len(), 2);
        assert_eq!(history[0].task_run_id.as_deref(), Some("task-2"));
        assert_eq!(history[1].task_run_id.as_deref(), Some("task-1"));

        let detail = query_profile_stats_detail_row(
            &conn,
            &ProfileStatsDetailRequest {
                id: None,
                task_run_id: Some("task-2".to_string()),
            },
        )
        .expect("profile stats detail should query")
        .expect("profile stats detail should exist");
        assert_eq!(detail.id, 2);
        assert_eq!(detail.error.as_deref(), Some("profile_unavailable"));
    }

    #[test]
    fn sqlite_helpers_summarize_profile_stats_latest_rows() {
        let conn = Connection::open_in_memory().expect("in-memory sqlite should open");
        create_profile_stats_test_table(&conn);

        let summary = query_profile_stats_summary_rows(
            &conn,
            &ProfileStatsFilter {
                platform: Some("tiktok".to_string()),
                ..ProfileStatsFilter::default()
            },
            Some(3),
        )
        .expect("profile stats summary should query");

        assert_eq!(summary.account_count, 3);
        assert_eq!(summary.collected_account_count, 2);
        assert_eq!(summary.success_count, 1);
        assert_eq!(summary.failed_count, 1);
        assert_eq!(summary.comment_evidence_account_count, 1);
        assert_eq!(summary.total_following, 5);
        assert_eq!(summary.total_followers, 29);
        assert_eq!(summary.total_likes, 38);
        assert_eq!(summary.total_liked, 41);
        assert_eq!(summary.reposts_observed_account_count, 0);
        assert_eq!(summary.reposts_incomplete_account_count, 2);
        conn.execute_batch("ALTER TABLE profile_stats_snapshots ADD COLUMN reposts INTEGER;
            ALTER TABLE profile_stats_snapshots ADD COLUMN reposts_loaded INTEGER;
            ALTER TABLE profile_stats_snapshots ADD COLUMN reposts_complete INTEGER;
            ALTER TABLE profile_stats_snapshots ADD COLUMN reposts_status TEXT;
            UPDATE profile_stats_snapshots SET reposts=42, reposts_complete=1
                WHERE account_id='acct_1' AND id=(SELECT MIN(id) FROM profile_stats_snapshots WHERE account_id='acct_1');
            UPDATE profile_stats_snapshots SET reposts_loaded=20, reposts_complete=0
                WHERE account_id='acct_2';").unwrap();
        let filter = ProfileStatsFilter { platform: Some("tiktok".to_string()), ..ProfileStatsFilter::default() };
        let partial = query_profile_stats_summary_rows(&conn, &filter, Some(3)).unwrap();
        assert_eq!(partial.total_reposts, 20); // older snapshots must not be summed
        assert_eq!(partial.reposts_observed_account_count, 1);
        assert_eq!(partial.reposts_incomplete_account_count, 2);
        conn.execute_batch("UPDATE profile_stats_snapshots SET reposts=20, reposts_complete=1
                WHERE account_id='acct_2';
            UPDATE profile_stats_snapshots SET reposts=0, reposts_loaded=0, reposts_complete=1, status='success'
                WHERE account_id='acct_1' AND id=(SELECT MAX(id) FROM profile_stats_snapshots WHERE account_id='acct_1');").unwrap();
        let complete = query_profile_stats_summary_rows(&conn, &filter, Some(3)).unwrap();
        assert_eq!(complete.total_reposts, 20);
        assert_eq!(complete.reposts_observed_account_count, 2);
        assert_eq!(complete.reposts_incomplete_account_count, 0);
    }

    fn create_profile_stats_test_table(conn: &Connection) {
        conn.execute_batch(
            r#"
            CREATE TABLE profile_stats_snapshots (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                platform TEXT NOT NULL,
                account_id TEXT NOT NULL,
                task_run_id TEXT,
                handle TEXT,
                following INTEGER,
                followers INTEGER,
                likes INTEGER,
                raw_following TEXT,
                raw_followers TEXT,
                raw_likes TEXT,
                approximate_fields_json TEXT,
                liked INTEGER,
                liked_loaded INTEGER,
                liked_complete INTEGER,
                liked_status TEXT,
                activity_has_liked_your_comment INTEGER,
                activity_comment_like_notifications_count INTEGER,
                activity_notifications_scanned INTEGER,
                activity_status TEXT,
                activity_scope TEXT,
                activity_complete INTEGER,
                comment_publish_evidence TEXT,
                activity_matches_json TEXT,
                status TEXT NOT NULL,
                error TEXT,
                result_json TEXT,
                collected_at TEXT NOT NULL,
                created_at TEXT NOT NULL
            );
            INSERT INTO profile_stats_snapshots (
                platform, account_id, task_run_id, handle,
                following, followers, likes,
                raw_following, raw_followers, raw_likes,
                approximate_fields_json,
                liked, liked_loaded, liked_complete, liked_status,
                activity_has_liked_your_comment,
                activity_comment_like_notifications_count,
                activity_notifications_scanned,
                activity_status, activity_scope, activity_complete,
                comment_publish_evidence, activity_matches_json,
                status, error, result_json, collected_at, created_at
            ) VALUES
            (
                'tiktok', 'acct_1', 'task-1', 'alpha',
                1, 5, 7,
                '1', '5', '7',
                '[]',
                1, 1, 1, 'complete',
                0, 0, 3,
                'loaded_list_stable', 'loaded_notifications', 0,
                NULL, '[]',
                'success', NULL, '{}',
                '2099-01-01T00:00:00+00:00', '2099-01-01T00:00:01+00:00'
            ),
            (
                'tiktok', 'acct_1', 'task-2', 'alpha',
                2, 9, 8,
                '2', '9', '8',
                '[]',
                1, 1, 0, 'partial',
                0, 0, 2,
                'failed', 'loaded_notifications', 0,
                NULL, '[]',
                'failed', 'profile_unavailable', '{}',
                '2099-01-01T01:00:00+00:00', '2099-01-01T01:00:01+00:00'
            ),
            (
                'tiktok', 'acct_2', 'task-3', 'beta',
                3, 20, 30,
                '3', '20', '30',
                '[]',
                40, 40, 1, 'complete',
                1, 2, 5,
                'loaded_list_stable', 'loaded_notifications', 0,
                'observed', '[{"action":"liked your comment"}]',
                'success', NULL, '{}',
                '2099-01-01T02:00:00+00:00', '2099-01-01T02:00:01+00:00'
            ),
            (
                'instagram', 'ig_1', 'task-4', 'gamma',
                3, 100, 100,
                '3', '100', '100',
                '[]',
                100, 100, 1, 'complete',
                1, 2, 5,
                'loaded_list_stable', 'loaded_notifications', 0,
                'observed', '[]',
                'success', NULL, '{}',
                '2099-01-01T03:00:00+00:00', '2099-01-01T03:00:01+00:00'
            );
            "#,
        )
        .expect("test profile stats schema should be created");
    }
}
