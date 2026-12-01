//! Isolated, bounded local evidence for the operating assistant.
mod execution;
mod journal;
mod log_search;
mod records;
#[cfg(test)]
mod tests;

use chrono::{Local, NaiveDateTime};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant};

const MAX_RESULTS: usize = 30;
const MAX_OUTPUT: usize = 30_000;
static ACTIVE: AtomicUsize = AtomicUsize::new(0);

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct QueryRequest {
    pub name: String,
    pub args: Args,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Args {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub start_ts: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub end_ts: Option<String>,
    pub account_id: Option<String>,
    pub run_id: Option<String>,
    pub keyword: Option<String>,
    pub status: Option<String>,
    pub limit: Option<usize>,
    pub dataset: Option<String>,
    pub action: Option<String>,
    pub record_status: Option<String>,
    pub group_by: Option<String>,
    pub cursor: Option<String>,
    pub record_id: Option<i64>,
    pub content_offset: Option<usize>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Scope {
    #[serde(skip_serializing_if = "Option::is_none")]
    start_ts: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    end_ts: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    account_id: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Evidence {
    pub id: String,
    pub kind: String,
    pub label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub start_ts: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub end_ts: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub account_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub run_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub file: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub offset: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub generation: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub record_id: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dataset: Option<String>,
}

#[derive(Default, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Coverage {
    pub truncated: bool,
    pub warnings: Vec<String>,
}

impl Coverage {
    fn warn(&mut self, text: &str) {
        if self.warnings.len() < 12 && !self.warnings.iter().any(|item| item == text) {
            self.warnings.push(text.into());
        }
    }
    fn truncate(&mut self, text: &str) {
        self.truncated = true;
        self.warn(text);
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolResult {
    pub tool: String,
    pub scope: Scope,
    pub generated_at: String,
    pub data: Value,
    pub evidence: Vec<Evidence>,
    pub coverage: Coverage,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EvidenceContent {
    pub content: String,
    pub available: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub warning: Option<String>,
}

struct Sources {
    db: PathBuf,
    session_log: PathBuf,
    events_dir: PathBuf,
}

impl Sources {
    fn current() -> Result<Self, String> {
        let paths = crate::paths::project_paths()?;
        Ok(Self {
            db: paths.actions_db_path.into(),
            session_log: paths.sessions_log_path.into(),
            events_dir: paths.data_dir.into(),
        })
    }
}

struct Permit;
impl Permit {
    fn acquire() -> Result<Self, String> {
        ACTIVE
            .fetch_update(Ordering::AcqRel, Ordering::Relaxed, |n| {
                (n < 2).then_some(n + 1)
            })
            .map(|_| Self)
            .map_err(|_| "助手查询繁忙，请稍后重试".into())
    }
}
impl Drop for Permit {
    fn drop(&mut self) {
        ACTIVE.fetch_sub(1, Ordering::Release);
    }
}

#[tauri::command]
pub async fn query_assistant(request: QueryRequest) -> Result<ToolResult, String> {
    let permit = Permit::acquire()?;
    tauri::async_runtime::spawn_blocking(move || {
        let _permit = permit;
        query_local(request, &Sources::current()?)
    })
    .await
    .map_err(|_| "助手查询已中断".to_string())?
}

#[tauri::command]
pub async fn get_assistant_evidence(evidence: Evidence) -> Result<EvidenceContent, String> {
    let permit = Permit::acquire()?;
    tauri::async_runtime::spawn_blocking(move || {
        let _permit = permit;
        read_evidence(&Sources::current()?, &evidence)
    })
    .await
    .map_err(|_| "证据读取已中断".to_string())?
}

fn parse_time(value: &str) -> Result<NaiveDateTime, String> {
    if value.len() > 32 {
        return Err("时间格式不合法".into());
    }
    NaiveDateTime::parse_from_str(value, "%Y-%m-%dT%H:%M:%S%.f")
        .or_else(|_| NaiveDateTime::parse_from_str(value, "%Y-%m-%d %H:%M:%S%.f"))
        .map_err(|_| "请使用本地时间格式 YYYY-MM-DDTHH:mm:ss".into())
}

fn validate(args: &Args) -> Result<(), String> {
    match (&args.start_ts, &args.end_ts) {
        (None, None) => {}
        (Some(start), Some(end)) => {
            if parse_time(end)? <= parse_time(start)? {
                return Err("查询结束时间必须晚于开始时间".into());
            }
        }
        _ => return Err("查询时间需要同时提供开始和结束，或全部省略以查询保留的历史".into()),
    }
    if args.limit.is_some_and(|n| n == 0 || n > 100) {
        return Err("查询条数应在1至100之间".into());
    }
    for value in [
        &args.account_id,
        &args.run_id,
        &args.keyword,
        &args.action,
        &args.record_status,
    ]
    .into_iter()
    .flatten()
    {
        if value.is_empty() || value.len() > 256 || value.chars().any(char::is_control) {
            return Err("查询条件不合法".into());
        }
    }
    if args.cursor.as_ref().is_some_and(|s| s.len() > 4096)
        || args.content_offset.is_some_and(|n| n > 100_000_000)
    {
        return Err("分页或明细位置不合法".into());
    }
    if args
        .status
        .as_deref()
        .is_some_and(|s| !["completed", "failed", "skipped", "unfinished"].contains(&s))
    {
        return Err("运行状态不合法".into());
    }
    Ok(())
}

fn in_scope(ts: &str, args: &Args) -> bool {
    let Ok(ts) = parse_time(ts) else {
        return false;
    };
    args.start_ts
        .as_deref()
        .is_none_or(|start| parse_time(start).is_ok_and(|start| ts >= start))
        && args
            .end_ts
            .as_deref()
            .is_none_or(|end| parse_time(end).is_ok_and(|end| ts < end))
}

fn clip(value: &str, bytes: usize) -> String {
    let mut end = value.len().min(bytes);
    while !value.is_char_boundary(end) {
        end -= 1;
    }
    value[..end].to_string()
}

fn base_evidence(kind: &str, id: String, label: String, args: &Args) -> Evidence {
    Evidence {
        id,
        kind: kind.into(),
        label,
        start_ts: args.start_ts.clone(),
        end_ts: args.end_ts.clone(),
        account_id: args.account_id.clone(),
        run_id: None,
        file: None,
        offset: None,
        generation: None,
        record_id: None,
        dataset: None,
    }
}

fn query_local(request: QueryRequest, sources: &Sources) -> Result<ToolResult, String> {
    validate(&request.args)?;
    let mut coverage = Coverage::default();
    let (data, evidence) = match request.name.as_str() {
        "get_warmup_summary" => summary(sources, &request.args, &mut coverage)?,
        "list_warmup_runs" | "get_run_details" => {
            journal::query_runs(sources, &request, &mut coverage)?
        }
        "search_execution_logs" => log_search::search(sources, &request.args, &mut coverage)?,
        "list_execution_records" | "summarize_execution_records" | "get_execution_record" => {
            execution::query(sources, &request, &mut coverage)?
        }
        "get_execution_log_details" => log_search::details(sources, &request.args)?,
        _ => return Err("助手不支持此工具".into()),
    };
    let result = ToolResult {
        tool: request.name,
        scope: Scope {
            start_ts: request.args.start_ts,
            end_ts: request.args.end_ts,
            account_id: request.args.account_id,
        },
        generated_at: Local::now().to_rfc3339(),
        data,
        evidence,
        coverage,
    };
    bounded(result)
}

fn summary(
    sources: &Sources,
    args: &Args,
    coverage: &mut Coverage,
) -> Result<(Value, Vec<Evidence>), String> {
    if args.status.is_some() {
        coverage.warn("动作统计仅按时间与账号汇总，不按任务状态过滤；运行统计采用所选状态。");
    }
    let runs = journal::load_runs(sources, args, coverage)?;
    let mut counts =
        json!({"total":runs.len(),"completed":0,"failed":0,"skipped":0,"unfinished":0});
    for run in &runs {
        let old = counts[&run.status].as_u64().unwrap_or(0);
        counts[&run.status] = json!(old + 1);
    }
    let (actions, mut accounts, mut evidence) = records::action_totals(sources, args, coverage)?;
    for run in &runs {
        accounts.insert(run.account_id.clone());
    }
    let mut run_evidence: Vec<_> = runs
        .iter()
        .take(6)
        .map(|run| journal::evidence(run, args))
        .collect();
    run_evidence.append(&mut evidence);
    coverage
        .warn("运行次数仅统计保留且可关联的新阶段记录；旧动作与归档不能确认完整任务次数或成功率。");
    Ok((
        json!({"runs":counts,"actions":actions,"accounts":accounts.len()}),
        run_evidence,
    ))
}

fn bounded(mut result: ToolResult) -> Result<ToolResult, String> {
    if serde_json::to_vec(&result)
        .map_err(|e| e.to_string())?
        .len()
        > MAX_OUTPUT
    {
        if result.data.get("nextCursor").is_some() {
            return Err("分页结果超过输出预算，请减少每页limit；没有跳过任何后续记录".into());
        }
        result
            .coverage
            .truncate("结果超过显示上限，已缩减明细，请缩小查询范围。");
        result.evidence.truncate(6);
        for key in ["runs", "logs", "events"] {
            if let Some(rows) = result.data.get_mut(key).and_then(Value::as_array_mut) {
                rows.truncate(6);
            }
        }
    }
    if serde_json::to_vec(&result)
        .map_err(|e| e.to_string())?
        .len()
        > MAX_OUTPUT
    {
        return Err("查询结果过大，请缩小范围".into());
    }
    Ok(result)
}

fn open_query_db(path: &Path, budget: Duration) -> Result<rusqlite::Connection, String> {
    let db = crate::sqlite::open_readonly(path)?;
    db.busy_timeout(Duration::from_millis(80))
        .map_err(|e| e.to_string())?;
    let started = Instant::now();
    db.progress_handler(1000, Some(move || started.elapsed() > budget));
    Ok(db)
}

fn read_evidence(sources: &Sources, evidence: &Evidence) -> Result<EvidenceContent, String> {
    let args = Args {
        start_ts: evidence.start_ts.clone(),
        end_ts: evidence.end_ts.clone(),
        account_id: evidence.account_id.clone(),
        run_id: evidence.run_id.clone(),
        keyword: None,
        status: None,
        limit: Some(10),
        dataset: None,
        action: None,
        record_status: None,
        group_by: None,
        cursor: None,
        record_id: None,
        content_offset: None,
    };
    validate(&args)?;
    match evidence.kind.as_str() {
        "log" => log_search::read(sources, evidence),
        "record" => records::read(sources, evidence),
        "execution" => execution::read(sources, evidence),
        "run" => {
            if evidence
                .run_id
                .as_ref()
                .is_none_or(|id| evidence.id != format!("run:{id}"))
            {
                return Err("运行证据标识不匹配".into());
            }
            let mut coverage = Coverage::default();
            let (value, _) = journal::query_runs(
                sources,
                &QueryRequest {
                    name: "get_run_details".into(),
                    args,
                },
                &mut coverage,
            )?;
            let available = !value["run"].is_null();
            Ok(EvidenceContent {
                available,
                content: if available {
                    serde_json::to_string_pretty(&value).map_err(|e| e.to_string())?
                } else {
                    String::new()
                },
                warning: if available {
                    None
                } else {
                    Some("运行证据已清理或不在此查询范围。".into())
                },
            })
        }
        _ => Err("证据来源不合法".into()),
    }
}
