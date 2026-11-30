use super::*;
use rusqlite::{params, Connection, OptionalExtension};
use std::collections::HashSet;

fn exists(db: &Connection, table: &str) -> Result<bool, String> {
    db.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name=?1)",
        [table],
        |row| row.get(0),
    )
    .map_err(|e| e.to_string())
}

fn number(text: &str, key: &str) -> u64 {
    let prefix = format!("{key}=");
    text.split_whitespace()
        .find_map(|part| part.strip_prefix(&prefix).and_then(|n| n.parse().ok()))
        .unwrap_or(0)
}

fn add(actions: &mut Value, key: &str, value: u64) {
    actions[key] = json!(actions[key].as_u64().unwrap_or(0).saturating_add(value));
}

pub(super) fn action_totals(
    sources: &Sources,
    args: &Args,
    coverage: &mut Coverage,
) -> Result<(Value, HashSet<String>, Vec<Evidence>), String> {
    let mut actions = json!({"videos":0,"likes":0,"follows":0,"comments":0});
    let mut accounts = HashSet::new();
    let mut evidence = Vec::new();
    if !sources.db.is_file() {
        coverage.warn("动作数据库尚不存在；动作数量没有可用证据，不能据此判断没有执行。");
        return Ok((actions, accounts, evidence));
    }
    let db = open_query_db(&sources.db, Duration::from_millis(800))?;
    let _snapshot = db.unchecked_transaction().map_err(|e| e.to_string())?;
    if exists(&db, "action_log")? {
        let mut query = db.prepare("SELECT id,account_id,action,COALESCE(detail,''),ts FROM action_log
            WHERE platform='tiktok' AND status='ok' AND action IN ('fyp_browse','like','follow','comment')
            AND (?1 IS NULL OR julianday(ts)>=julianday(?1)) AND (?2 IS NULL OR julianday(ts)<julianday(?2))
            AND (?3 IS NULL OR account_id=?3) ORDER BY ts DESC,id DESC LIMIT 100001").map_err(|e|e.to_string())?;
        let mut rows = query
            .query(params![args.start_ts, args.end_ts, args.account_id])
            .map_err(|e| e.to_string())?;
        let mut seen = 0;
        while let Some(row) = rows
            .next()
            .map_err(|e| format!("助手动作查询未完成：{e}"))?
        {
            seen += 1;
            if seen > 100_000 {
                coverage.truncate("动作记录超过查询上限，动作统计仅包含已读取记录。");
                break;
            }
            let account: String = row
                .get::<_, Option<String>>(1)
                .map_err(|e| e.to_string())?
                .unwrap_or_default();
            let action: String = row.get(2).map_err(|e| e.to_string())?;
            let detail: String = row.get(3).map_err(|e| e.to_string())?;
            let key = match action.as_str() {
                "fyp_browse" => "videos",
                "like" => "likes",
                "follow" => "follows",
                _ => "comments",
            };
            add(
                &mut actions,
                key,
                number(&detail, if key == "videos" { "videos" } else { "count" }),
            );
            accounts.insert(account.clone());
            if evidence.len() < 4 {
                let id: i64 = row.get(0).map_err(|e| e.to_string())?;
                let mut reference = base_evidence(
                    "record",
                    format!("record:{id}"),
                    format!("{account} {action}动作记录"),
                    args,
                );
                reference.record_id = Some(id);
                reference.account_id = Some(account);
                evidence.push(reference);
            }
        }
    } else {
        coverage.warn("动作记录表尚不存在，无法确认动作总量。");
    }
    if exists(&db, "action_stats_archive")? {
        let mut query = db
            .prepare(
                "SELECT account_id,kind,SUM(value) FROM action_stats_archive
            WHERE platform='tiktok' AND kind IN (1,4,5,6)
            AND (?1 IS NULL OR julianday(ts)>=julianday(?1)) AND (?2 IS NULL OR julianday(ts)<julianday(?2))
            AND (?3 IS NULL OR account_id=?3) GROUP BY account_id,kind LIMIT 100001",
            )
            .map_err(|e| e.to_string())?;
        let mut rows = query
            .query(params![args.start_ts, args.end_ts, args.account_id])
            .map_err(|e| e.to_string())?;
        let mut seen = 0;
        while let Some(row) = rows
            .next()
            .map_err(|e| format!("助手归档查询未完成：{e}"))?
        {
            seen += 1;
            if seen > 100_000 {
                coverage.truncate("归档统计超过查询上限。");
                break;
            }
            accounts.insert(row.get::<_, String>(0).map_err(|e| e.to_string())?);
            let kind: i64 = row.get(1).map_err(|e| e.to_string())?;
            let value: i64 = row.get(2).map_err(|e| e.to_string())?;
            let key = match kind {
                1 => "videos",
                4 => "likes",
                5 => "follows",
                _ => "comments",
            };
            add(&mut actions, key, value.max(0) as u64);
            coverage.warn("动作统计包含历史归档；归档只保留数值，原始明细可能已清理。");
        }
    }
    Ok((actions, accounts, evidence))
}

pub(super) fn read(sources: &Sources, evidence: &Evidence) -> Result<EvidenceContent, String> {
    let id = evidence
        .record_id
        .filter(|id| *id > 0)
        .ok_or("动作记录标识不合法")?;
    if evidence.id != format!("record:{id}") {
        return Err("动作证据标识不匹配".into());
    }
    if !sources.db.is_file() {
        return Ok(missing());
    }
    let db = open_query_db(&sources.db, Duration::from_millis(300))?;
    if !exists(&db, "action_log")? {
        return Ok(missing());
    }
    let content = db.query_row("SELECT account_id,action,status,detail,ts FROM action_log WHERE id=?1 AND platform='tiktok'
        AND (?2 IS NULL OR julianday(ts)>=julianday(?2)) AND (?3 IS NULL OR julianday(ts)<julianday(?3)) AND (?4 IS NULL OR account_id=?4)",
        params![id,evidence.start_ts,evidence.end_ts,evidence.account_id], |row| {
            Ok(format!("时间：{}\n账号：{}\n动作：{}\n状态：{}\n详情：{}", row.get::<_,String>(4)?,
                row.get::<_,Option<String>>(0)?.unwrap_or_default(),row.get::<_,String>(1)?,row.get::<_,String>(2)?,
                row.get::<_,Option<String>>(3)?.unwrap_or_default()))
        }).optional().map_err(|e|e.to_string())?;
    Ok(match content {
        Some(content) => EvidenceContent {
            content: clip(&crate::security::redact_text(&content, &[]), 6000),
            available: true,
            warning: None,
        },
        None => missing(),
    })
}

fn missing() -> EvidenceContent {
    EvidenceContent {
        content: String::new(),
        available: false,
        warning: Some("此动作明细已清理或不在引用范围；归档汇总可能仍保留。".into()),
    }
}
