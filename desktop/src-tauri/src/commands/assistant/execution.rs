//! Fixed, read-only sources. Page size never changes the aggregate denominator.
use super::*;
use rusqlite::{params, types::ValueRef, Connection, OptionalExtension};

#[derive(Serialize, Deserialize)]
struct Cursor {
    snapshot: i64,
    position: i64,
    scope: String,
}

struct Dataset {
    name: &'static str,
    table: &'static str,
    account: &'static str,
    time: &'static str,
    status: &'static str,
}

fn dataset(args: &Args) -> Result<Dataset, String> {
    let (name, table, account, time, status) = match args.dataset.as_deref().unwrap_or("actions") {
        "actions" => ("actions", "action_log", "account_id", "ts", "status"),
        "videos" => (
            "videos",
            "fyp_video_views",
            "account_id",
            "collected_at",
            "capture_status",
        ),
        "target_engagements" => (
            "target_engagements",
            "target_engagements",
            "our_account",
            "ts",
            "NULL",
        ),
        "target_follows" => (
            "target_follows",
            "target_follows",
            "our_account",
            "ts",
            "NULL",
        ),
        _ => return Err("不支持的执行记录来源".into()),
    };
    if name != "actions" && args.action.is_some() {
        return Err("动作筛选仅用于动作记录".into());
    }
    if status == "NULL" && args.record_status.is_some() {
        return Err("此来源没有执行状态字段，请读取原始互动字段".into());
    }
    Ok(Dataset {
        name,
        table,
        account,
        time,
        status,
    })
}

pub(super) fn query(
    sources: &Sources,
    request: &QueryRequest,
    coverage: &mut Coverage,
) -> Result<(Value, Vec<Evidence>), String> {
    let source = dataset(&request.args)?;
    if !sources.db.is_file() {
        coverage.warn("本机执行数据库不存在，不能确认完整统计。");
        return Ok((json!({"records":[],"complete":false}), vec![]));
    }
    let db = open_query_db(&sources.db, Duration::from_secs(3))?;
    let _snapshot = db.unchecked_transaction().map_err(|e| e.to_string())?;
    if !table_exists(&db, source.table)? {
        return Ok((
            json!({"records":[],"total":0,"complete":true,"nextCursor":null}),
            vec![],
        ));
    }
    match request.name.as_str() {
        "get_execution_record" => detail(&db, &source, &request.args),
        "summarize_execution_records" => summarize(&db, &source, &request.args),
        _ => list(&db, &source, &request.args),
    }
}

fn table_exists(db: &Connection, table: &str) -> Result<bool, String> {
    db.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name=?1)",
        [table],
        |r| r.get(0),
    )
    .map_err(|e| e.to_string())
}

fn scope(args: &Args, source: &Dataset) -> String {
    json!([
        source.name,
        args.start_ts,
        args.end_ts,
        args.account_id,
        args.action,
        args.record_status,
        args.keyword,
        args.group_by
    ])
    .to_string()
}

fn cursor(db: &Connection, source: &Dataset, args: &Args) -> Result<Cursor, String> {
    let scope = scope(args, source);
    if let Some(value) = &args.cursor {
        let cursor: Cursor = serde_json::from_str(value).map_err(|_| "执行记录分页标识不合法")?;
        if cursor.scope != scope || cursor.snapshot < 0 || cursor.position < 0 {
            return Err("分页标识与查询范围不匹配".into());
        }
        return Ok(cursor);
    }
    let snapshot = db
        .query_row(
            &format!("SELECT COALESCE(MAX(rowid),0) FROM {}", source.table),
            [],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    Ok(Cursor {
        snapshot,
        position: 0,
        scope,
    })
}

fn columns(db: &Connection, source: &Dataset) -> Result<Vec<String>, String> {
    let mut stmt = db
        .prepare(&format!("PRAGMA table_info({})", source.table))
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| r.get(1))
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())
}

fn identifier(name: &str) -> String {
    format!("\"{}\"", name.replace('"', "\"\""))
}

fn condition(db: &Connection, source: &Dataset) -> Result<String, String> {
    let names = columns(db, source)?;
    let platform = if names.iter().any(|s| s == "platform") {
        "COALESCE(NULLIF(platform,''),'tiktok')"
    } else {
        "'tiktok'"
    };
    let keyword = names
        .iter()
        .map(|s| format!("COALESCE(CAST({} AS TEXT),'')", identifier(s)))
        .collect::<Vec<_>>()
        .join("||' '||");
    let action = if source.name == "actions" {
        "action"
    } else {
        "NULL"
    };
    Ok(format!("{platform}='tiktok' AND (?1 IS NULL OR julianday({time})>=julianday(?1))
        AND (?2 IS NULL OR julianday({time})<julianday(?2)) AND (?3 IS NULL OR {account}=?3)
        AND (?4 IS NULL OR {action}=?4) AND (?5 IS NULL OR {status}=?5 OR (?5='errors' AND {status} IN ('error','fail','failed')))
        AND (?6 IS NULL OR instr(lower({keyword}),lower(?6))>0) AND rowid<=?7", time=source.time,account=source.account,status=source.status))
}

fn reference(source: &Dataset, id: i64, account: Option<String>, args: &Args) -> Evidence {
    let mut evidence = base_evidence(
        "execution",
        format!("execution:{}:{id}", source.name),
        format!(
            "{} #{id}",
            match source.name {
                "actions" => "动作记录",
                "videos" => "视频明细",
                "target_engagements" => "目标互动",
                _ => "目标关注",
            }
        ),
        args,
    );
    evidence.dataset = Some(source.name.into());
    evidence.record_id = Some(id);
    evidence.account_id = account;
    evidence
}

fn row_value(row: &rusqlite::Row<'_>, names: &[String]) -> rusqlite::Result<Value> {
    let mut object = serde_json::Map::new();
    for (index, name) in names.iter().enumerate() {
        let value = match row.get_ref(index + 1)? {
            ValueRef::Null => Value::Null,
            ValueRef::Integer(n) => json!(n),
            ValueRef::Real(n) => json!(n),
            ValueRef::Text(s) => json!(crate::security::redact_text(
                &String::from_utf8_lossy(s),
                &[]
            )),
            ValueRef::Blob(_) => json!("[binary]"),
        };
        object.insert(name.clone(), value);
    }
    Ok(Value::Object(object))
}

fn list(db: &Connection, source: &Dataset, args: &Args) -> Result<(Value, Vec<Evidence>), String> {
    let mut cursor = cursor(db, source, args)?;
    let names = columns(db, source)?;
    let total: u64 = db
        .query_row(
            &format!(
                "SELECT COUNT(*) FROM {} WHERE {}",
                source.table,
                condition(db, source)?
            ),
            params![
                args.start_ts,
                args.end_ts,
                args.account_id,
                args.action,
                args.record_status,
                args.keyword,
                cursor.snapshot
            ],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    let sql = format!(
        "SELECT rowid,* FROM {} WHERE {} AND (?8=0 OR rowid<?8) ORDER BY rowid DESC LIMIT ?9",
        source.table,
        condition(db, source)?
    );
    let limit = args.limit.unwrap_or(20).min(100);
    let mut stmt = db.prepare(&sql).map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(
            params![
                args.start_ts,
                args.end_ts,
                args.account_id,
                args.action,
                args.record_status,
                args.keyword,
                cursor.snapshot,
                cursor.position,
                (limit + 1) as i64
            ],
            |r| Ok((r.get::<_, i64>(0)?, row_value(r, &names)?)),
        )
        .map_err(|e| e.to_string())?;
    let mut records = Vec::new();
    let mut evidence = Vec::new();
    let mut bytes = 0;
    let mut more = false;
    for row in rows {
        let (id, fields) = row.map_err(|e| e.to_string())?;
        let account = fields[source.account].as_str().map(String::from);
        let content = fields.to_string();
        let record = if content.len() <= 1600 {
            json!({"recordId":id,"fields":fields})
        } else {
            json!({"recordId":id,"preview":clip(&content,1200),"needsDetail":true})
        };
        let reference = reference(source, id, account, args);
        let size = serde_json::to_vec(&(&record, &reference)).unwrap().len();
        if records.len() == limit || (!records.is_empty() && bytes + size > 20_000) {
            more = true;
            break;
        }
        bytes += size;
        records.push(record);
        evidence.push(reference);
        cursor.position = id;
    }
    let next = more.then(|| serde_json::to_string(&cursor).unwrap());
    Ok((
        json!({"dataset":source.name,"total":total,"records":records,"hasMore":more,"nextCursor":next,"complete":!more,"snapshotMaxRowId":cursor.snapshot}),
        evidence,
    ))
}

fn summarize(
    db: &Connection,
    source: &Dataset,
    args: &Args,
) -> Result<(Value, Vec<Evidence>), String> {
    let mut cursor = cursor(db, source, args)?;
    let group = args.group_by.as_deref().unwrap_or("action");
    let field = match group {
        "action" if source.name == "actions" => "COALESCE(action,'')",
        "detail" if source.name == "actions" => "COALESCE(detail,'')",
        "status" if source.status != "NULL" => source.status,
        _ => return Err("此来源不支持所选分组字段".into()),
    };
    let condition = condition(db, source)?;
    let total: u64 = db
        .query_row(
            &format!("SELECT COUNT(*) FROM {} WHERE {}", source.table, condition),
            params![
                args.start_ts,
                args.end_ts,
                args.account_id,
                args.action,
                args.record_status,
                args.keyword,
                cursor.snapshot
            ],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    let sql = format!("SELECT {field},COUNT(*),MIN(rowid) FROM {} WHERE {condition} GROUP BY {field} ORDER BY COUNT(*) DESC,{field} LIMIT ?8 OFFSET ?9",source.table);
    let mut stmt = db.prepare(&sql).map_err(|e| e.to_string())?;
    let limit = args.limit.unwrap_or(30).min(100);
    let rows = stmt
        .query_map(
            params![
                args.start_ts,
                args.end_ts,
                args.account_id,
                args.action,
                args.record_status,
                args.keyword,
                cursor.snapshot,
                (limit + 1) as i64,
                cursor.position
            ],
            |r| {
                Ok((
                    r.get::<_, Option<String>>(0)?.unwrap_or_default(),
                    r.get::<_, u64>(1)?,
                    r.get::<_, i64>(2)?,
                ))
            },
        )
        .map_err(|e| e.to_string())?;
    let mut groups = Vec::new();
    let mut evidence = Vec::new();
    let mut more = false;
    let mut bytes = 0;
    for row in rows {
        let (value, count, id) = row.map_err(|e| e.to_string())?;
        let label = crate::security::redact_text(&value, &[]);
        let group = json!({"value":clip(&label,300),"valueTruncated":label.len()>300,"count":count,"percentage": if total==0 {0.0} else {count as f64*100.0/total as f64},"exampleRecordId":id});
        let reference = reference(source, id, args.account_id.clone(), args);
        let size = serde_json::to_vec(&(&group, &reference)).unwrap().len();
        if groups.len() == limit || (!groups.is_empty() && bytes + size > 20_000) {
            more = true;
            break;
        }
        bytes += size;
        groups.push(group);
        evidence.push(reference);
    }
    cursor.position += groups.len() as i64;
    let next = more.then(|| serde_json::to_string(&cursor).unwrap());
    Ok((
        json!({"dataset":source.name,"total":total,"denominator":total,"groupBy":group,"recordStatus":args.record_status,"groups":groups,
        "countsComplete":true,"hasMore":more,"nextCursor":next,"complete":!more,"note":"占比分母是筛选范围全部保留记录；detail按原始错误文本分组，action按动作类型分组，均不是根因分类。"}),
        evidence,
    ))
}

pub(super) fn chunk(content: &str, offset: usize) -> Result<Value, String> {
    let total = content.chars().count();
    if offset > total {
        return Err("明细续读位置超出范围".into());
    }
    let part: String = content.chars().skip(offset).take(4000).collect();
    let end = offset + part.chars().count();
    Ok(
        json!({"content":part,"contentOffset":offset,"totalCharacters":total,"nextOffset":(end<total).then_some(end),"complete":end==total}),
    )
}

fn detail(
    db: &Connection,
    source: &Dataset,
    args: &Args,
) -> Result<(Value, Vec<Evidence>), String> {
    let id = args
        .record_id
        .filter(|id| *id > 0)
        .ok_or("请提供执行记录标识")?;
    let names = columns(db, source)?;
    let sql = format!(
        "SELECT rowid,* FROM {} WHERE {} AND rowid=?8",
        source.table,
        condition(db, source)?
    );
    let value = db
        .query_row(
            &sql,
            params![
                args.start_ts,
                args.end_ts,
                args.account_id,
                args.action,
                args.record_status,
                args.keyword,
                i64::MAX,
                id
            ],
            |r| row_value(r, &names),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    match value {
        Some(value) => Ok((
            chunk(
                &serde_json::to_string_pretty(&value).unwrap(),
                args.content_offset.unwrap_or(0),
            )?,
            vec![reference(
                source,
                id,
                value[source.account].as_str().map(String::from),
                args,
            )],
        )),
        None => Ok((
            json!({"available":false,"complete":false,"warning":"记录已清理或不在查询范围"}),
            vec![],
        )),
    }
}

pub(super) fn read(sources: &Sources, evidence: &Evidence) -> Result<EvidenceContent, String> {
    let args = Args {
        dataset: evidence.dataset.clone(),
        record_id: evidence.record_id,
        start_ts: evidence.start_ts.clone(),
        end_ts: evidence.end_ts.clone(),
        account_id: evidence.account_id.clone(),
        ..Args::default()
    };
    let source = dataset(&args)?;
    if evidence.id != format!("execution:{}:{}", source.name, args.record_id.unwrap_or(0)) {
        return Err("执行证据标识不匹配".into());
    }
    let db = open_query_db(&sources.db, Duration::from_secs(3))?;
    let (value, _) = detail(&db, &source, &args)?;
    Ok(EvidenceContent {
        content: value["content"].as_str().unwrap_or_default().into(),
        available: value["content"].is_string(),
        warning: value["nextOffset"]
            .as_u64()
            .map(|_| "长明细仅展示首段；助手可通过contentOffset继续读取。".into()),
    })
}
