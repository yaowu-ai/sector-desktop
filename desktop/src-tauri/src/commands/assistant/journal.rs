use super::*;
use std::collections::BTreeMap;
use std::fs;
use std::io::Read;

#[derive(Clone, Debug, Deserialize, Serialize)]
struct Event {
    run_id: String,
    account_id: String,
    platform: String,
    task_type: String,
    phase: String,
    status: String,
    ts: String,
    #[serde(default)]
    metrics: Value,
    #[serde(default)]
    detail: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Run {
    pub run_id: String,
    pub account_id: String,
    task_type: String,
    pub status: String,
    started_at: String,
    ended_at: Option<String>,
    metrics: Value,
    detail: String,
    #[serde(skip)]
    events: Vec<Event>,
}

fn load_events(sources: &Sources, coverage: &mut Coverage) -> Vec<Event> {
    let started = Instant::now();
    let mut events = Vec::new();
    let mut remaining = 3 * 1024 * 1024_u64;
    for index in (0..=4).rev() {
        let name = if index == 0 {
            "assistant-runs.jsonl".into()
        } else {
            format!("assistant-runs.{index}.jsonl")
        };
        let path = sources.events_dir.join(name);
        let Ok(metadata) = fs::symlink_metadata(&path) else {
            continue;
        };
        if !metadata.is_file() || metadata.file_type().is_symlink() {
            continue;
        }
        let Ok(file) = fs::File::open(&path) else {
            coverage.warn("部分运行记录当前不可读。");
            continue;
        };
        let mut bytes = Vec::new();
        if file
            .take(remaining.min(600 * 1024))
            .read_to_end(&mut bytes)
            .is_err()
        {
            coverage.warn("部分运行记录读取失败。");
            continue;
        }
        if (bytes.len() as u64) < metadata.len() {
            coverage.truncate("运行记录文件超过读取上限，部分记录未读取。");
        }
        remaining = remaining.saturating_sub(bytes.len() as u64);
        for line in bytes.split(|byte| *byte == b'\n') {
            if started.elapsed() > Duration::from_millis(600) || remaining == 0 {
                coverage.truncate("运行记录检索达到资源上限，返回已读取的证据。");
                return events;
            }
            if line.is_empty() {
                continue;
            }
            if line.len() > 4096 {
                coverage.truncate("过长运行记录已跳过。");
                continue;
            }
            match serde_json::from_slice::<Event>(line) {
                Ok(mut event) if valid(&event) => {
                    event.detail = clip(&crate::security::redact_text(&event.detail, &[]), 600);
                    events.push(event);
                }
                _ => coverage.warn("部分运行记录不完整或格式无法识别，未计入精确统计。"),
            }
        }
    }
    if events.is_empty() {
        coverage.warn("此设备尚无可关联的新运行记录；历史任务状态不能据动作记录推断。");
    }
    events.sort_by(|left, right| left.ts.cmp(&right.ts));
    events
}

fn valid(event: &Event) -> bool {
    event.platform == "tiktok"
        && ["fyp", "full"].contains(&event.task_type.as_str())
        && ["session", "fyp"].contains(&event.phase.as_str())
        && ["started", "completed", "failed", "skipped", "unfinished"]
            .contains(&event.status.as_str())
        && !event.run_id.is_empty()
        && event.run_id.len() <= 128
        && !event.account_id.is_empty()
        && event.account_id.len() <= 256
        && parse_time(&event.ts).is_ok()
}

pub(super) fn load_runs(
    sources: &Sources,
    args: &Args,
    coverage: &mut Coverage,
) -> Result<Vec<Run>, String> {
    let mut grouped: BTreeMap<String, Vec<Event>> = BTreeMap::new();
    for event in load_events(sources, coverage) {
        if args
            .account_id
            .as_deref()
            .is_some_and(|id| id != event.account_id)
            || args.run_id.as_deref().is_some_and(|id| id != event.run_id)
        {
            continue;
        }
        let group = grouped.entry(event.run_id.clone()).or_default();
        if group.len() < 64 {
            group.push(event);
        } else {
            coverage.truncate("单次运行的事件过多，部分事件未读取。");
        }
    }
    let mut runs = Vec::new();
    for events in grouped.into_values() {
        let run = build_run(events, coverage);
        if in_scope(&run.started_at, args)
            && !args
                .status
                .as_deref()
                .is_some_and(|status| status != run.status)
        {
            runs.push(run);
        }
    }
    runs.sort_by(|left, right| right.started_at.cmp(&left.started_at));
    coverage.warn(
        "运行记录按容量轮转保留；这里只能确认仍保留的阶段事实，未结束记录不等于任务仍在运行。",
    );
    Ok(runs)
}

fn build_run(events: Vec<Event>, coverage: &mut Coverage) -> Run {
    let first = &events[0];
    let session = events.iter().rev().find(|event| event.phase == "session");
    let stage = events.iter().rev().find(|event| event.phase == "fyp");
    let status = match stage.map(|event| event.status.as_str()) {
        Some("completed") => "completed",
        Some("failed") => "failed",
        _ => match session.map(|event| event.status.as_str()) {
            Some("failed") if stage.is_none() => "failed",
            Some("skipped") => "skipped",
            _ => "unfinished",
        },
    };
    if !events
        .iter()
        .any(|e| e.phase == "session" && e.status == "started")
    {
        coverage.warn("部分运行缺少开始事件，时间关联可能不完整。");
    }
    let start = events
        .iter()
        .find(|e| e.phase == "session" && e.status == "started")
        .unwrap_or(first);
    let outcome = stage
        .filter(|event| ["completed", "failed"].contains(&event.status.as_str()))
        .or(session);
    let detail = if status == "completed" {
        String::new()
    } else {
        outcome.map(|e| e.detail.clone()).unwrap_or_default()
    };
    let mut metrics = json!({"videos":0,"likes":0,"follows":0,"comments":0});
    if let Some(stage) = stage.filter(|event| event.status == "completed") {
        for key in ["videos", "likes", "follows", "comments"] {
            metrics[key] = json!(stage.metrics[key].as_u64().unwrap_or(0));
        }
    }
    Run {
        run_id: first.run_id.clone(),
        account_id: first.account_id.clone(),
        task_type: first.task_type.clone(),
        status: status.into(),
        started_at: start.ts.clone(),
        ended_at: outcome
            .filter(|event| event.status != "started")
            .map(|event| event.ts.clone()),
        metrics,
        detail,
        events,
    }
}

pub(super) fn evidence(run: &Run, args: &Args) -> Evidence {
    let mut evidence = base_evidence(
        "run",
        format!("run:{}", run.run_id),
        format!("{} 普通养号运行", run.account_id),
        args,
    );
    evidence.run_id = Some(run.run_id.clone());
    evidence.account_id = Some(run.account_id.clone());
    evidence
}

pub(super) fn query_runs(
    sources: &Sources,
    request: &QueryRequest,
    coverage: &mut Coverage,
) -> Result<(Value, Vec<Evidence>), String> {
    if request.name == "get_run_details" && request.args.run_id.is_none() {
        return Err("请提供运行标识".into());
    }
    let runs = load_runs(sources, &request.args, coverage)?;
    if request.name == "get_run_details" {
        return Ok(match runs.first() {
            Some(run) => (
                json!({"run":run,"events":run.events}),
                vec![evidence(run, &request.args)],
            ),
            None => {
                coverage.warn("所查运行不存在、已清理或超出范围。");
                (json!({"run":null,"events":[]}), vec![])
            }
        });
    }
    let limit = request.args.limit.unwrap_or(20).min(MAX_RESULTS);
    let total = runs.len();
    if total > limit {
        coverage.truncate("运行列表已按条数截断，请缩小时间范围或指定账号。");
    }
    let selected: Vec<_> = runs.into_iter().take(limit).collect();
    let evidence = selected
        .iter()
        .take(10)
        .map(|run| evidence(run, &request.args))
        .collect();
    Ok((json!({"runs":selected,"total":total}), evidence))
}
