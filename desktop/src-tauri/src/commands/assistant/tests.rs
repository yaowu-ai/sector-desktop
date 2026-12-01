use super::*;
use serde_json::json;

struct Fixture(Sources);

impl Fixture {
    fn new() -> Self {
        let directory = std::env::current_dir()
            .unwrap()
            .join(".runtime-test")
            .join(format!(
                "assistant-native-test-{}-{}",
                std::process::id(),
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_nanos()
            ));
        std::fs::create_dir_all(&directory).unwrap();
        Self(Sources {
            db: directory.join("actions.db"),
            session_log: directory.join("sessions.log"),
            events_dir: directory,
        })
    }

    fn query(&self, name: &str) -> QueryRequest {
        serde_json::from_value(json!({"name":name,"args":{
            "startTs":"2026-11-30T00:00:00", "endTs":"2026-12-01T00:00:00"}}))
        .unwrap()
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0.events_dir);
    }
}

#[test]
fn fyp_completion_survives_later_target_failure_and_matches_the_same_run() {
    let fixture = Fixture::new();
    let rows = [
        json!({"run_id":"run-a","account_id":"account-a","platform":"tiktok","task_type":"full","phase":"session","status":"started","ts":"2026-11-30T10:00:00"}),
        json!({"run_id":"run-a","account_id":"account-a","platform":"tiktok","task_type":"full","phase":"fyp","status":"completed","ts":"2026-11-30T10:02:00","metrics":{"videos":8,"likes":2,"follows":1,"comments":1}}),
        json!({"run_id":"run-a","account_id":"account-a","platform":"tiktok","task_type":"full","phase":"session","status":"failed","ts":"2026-11-30T10:03:00","detail":"target timeout"}),
    ];
    std::fs::write(
        fixture.0.events_dir.join("assistant-runs.jsonl"),
        rows.iter().map(|v| format!("{v}\n")).collect::<String>(),
    )
    .unwrap();
    let result = query_local(fixture.query("get_warmup_summary"), &fixture.0).unwrap();
    assert_eq!(result.data["runs"]["completed"], 1);
    assert_eq!(result.data["runs"]["failed"], 0);
    assert_eq!(result.evidence[0].run_id.as_deref(), Some("run-a"));
    let list = query_local(fixture.query("list_warmup_runs"), &fixture.0).unwrap();
    assert_eq!(list.data["runs"][0]["status"], "completed");
    let mut request = fixture.query("get_run_details");
    request.args.run_id = Some("run-a".into());
    let details = query_local(request, &fixture.0).unwrap();
    assert_eq!(details.data["run"]["runId"], "run-a");
    let scope = serde_json::to_value(&details.scope).unwrap();
    assert_eq!(scope["startTs"], "2026-11-30T00:00:00");
    assert!(scope.get("accountId").is_none());
    let content = read_evidence(&fixture.0, &details.evidence[0]).unwrap();
    assert!(content.available && content.content.contains("run-a"));
}

#[test]
fn concurrent_native_queries_are_capped_without_using_executor_state() {
    let first = Permit::acquire().unwrap();
    let second = Permit::acquire().unwrap();
    assert!(Permit::acquire().is_err());
    drop(first);
    assert!(Permit::acquire().is_ok());
    drop(second);
}

#[test]
fn historical_archive_totals_are_read_only_without_inventing_task_failures() {
    let fixture = Fixture::new();
    let db = rusqlite::Connection::open(&fixture.0.db).unwrap();
    db.execute_batch("CREATE TABLE action_log(id INTEGER PRIMARY KEY,platform TEXT,account_id TEXT,action TEXT,status TEXT,detail TEXT,ts TEXT);
        CREATE TABLE action_stats_archive(platform TEXT,account_id TEXT,ts TEXT,kind INTEGER,events INTEGER,value INTEGER);
        INSERT INTO action_log VALUES(1,'tiktok','a','fyp_browse','ok','videos=8','2026-11-30T10:00:00');
        INSERT INTO action_log VALUES(2,'tiktok','a','session','error','target timeout','2026-11-30T10:03:00');
        INSERT INTO action_log VALUES(3,'tiktok','a','like','ok','count=2','2026-11-30T10:00:00');
        INSERT INTO action_stats_archive VALUES('tiktok','b','2026-11-30T11:00:00',1,2,12);
        INSERT INTO action_stats_archive VALUES('tiktok','b','2026-11-30T11:00:00',4,1,3);").unwrap();
    drop(db);
    let before = std::fs::read(&fixture.0.db).unwrap();
    let result = query_local(fixture.query("get_warmup_summary"), &fixture.0).unwrap();
    assert_eq!(result.data["actions"]["videos"], 20);
    assert_eq!(result.data["actions"]["likes"], 5);
    assert_eq!(result.data["runs"]["failed"], 0);
    assert!(!result.coverage.warnings.is_empty());
    assert_eq!(std::fs::read(&fixture.0.db).unwrap(), before);
    let mut filtered = fixture.query("get_warmup_summary");
    filtered.args.status = Some("failed".into());
    let filtered = query_local(filtered, &fixture.0).unwrap();
    assert!(filtered
        .coverage
        .warnings
        .iter()
        .any(|message| message.contains("不按任务状态过滤")));
}

#[test]
fn rotated_log_evidence_is_stable_redacted_and_bounded() {
    let fixture = Fixture::new();
    std::fs::write(
        &fixture.0.session_log,
        "2026-11-30 10:00:00 | tiktok | account-a | ERROR | timeout password=private123\n",
    )
    .unwrap();
    let mut request = fixture.query("search_execution_logs");
    request.args.keyword = Some("timeout".into());
    let result = query_local(request, &fixture.0).unwrap();
    assert_eq!(result.evidence.len(), 1);
    assert!(!serde_json::to_string(&result)
        .unwrap()
        .contains("private123"));
    std::fs::rename(
        &fixture.0.session_log,
        fixture.0.events_dir.join("sessions.20261130-100000-1.log"),
    )
    .unwrap();
    std::fs::write(&fixture.0.session_log, "new content\n").unwrap();
    let reread = read_evidence(&fixture.0, &result.evidence[0]).unwrap();
    assert!(reread.available);
    assert!(reread.content.contains("timeout"));
    assert!(!reread.content.contains("private123"));
    let huge = "2026-11-30 10:00:00 | tiktok | account-a | timeout\n".repeat(100_000);
    std::fs::write(&fixture.0.session_log, huge).unwrap();
    let result = query_local(fixture.query("search_execution_logs"), &fixture.0).unwrap();
    assert_eq!(result.data["hasMore"], true);
    assert!(result.data["nextCursor"].is_string());
    assert!(serde_json::to_vec(&result).unwrap().len() <= 30_000);
}

#[test]
fn sqlite_queries_are_read_only_and_interrupt_at_deadline() {
    let fixture = Fixture::new();
    let db = rusqlite::Connection::open(&fixture.0.db).unwrap();
    db.execute_batch("CREATE TABLE keep(value TEXT); INSERT INTO keep VALUES('original');")
        .unwrap();
    drop(db);
    let reader = open_query_db(&fixture.0.db, std::time::Duration::from_millis(1)).unwrap();
    assert!(reader
        .execute("INSERT INTO keep VALUES('bad')", [])
        .is_err());
    let expensive = reader.query_row("WITH RECURSIVE x(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM x WHERE n<100000000) SELECT SUM(n) FROM x", [], |r|r.get::<_,i64>(0));
    assert!(expensive.is_err());
    assert_eq!(
        reader
            .query_row("SELECT value FROM keep", [], |r| r.get::<_, String>(0))
            .unwrap(),
        "original"
    );
}

#[test]
fn invalid_scopes_and_untrusted_evidence_paths_are_rejected() {
    let fixture = Fixture::new();
    let request: QueryRequest = serde_json::from_value(json!({
        "name":"get_warmup_summary", "args":{"startTs":"2026-01-01T00:00:00"}
    }))
    .unwrap();
    assert!(query_local(request, &fixture.0).is_err());
    let evidence: Evidence = serde_json::from_value(json!({"id":"bad","kind":"log","label":"bad",
        "startTs":"2026-11-30T00:00:00","endTs":"2026-12-01T00:00:00","file":"../private.txt","offset":0,"generation":"bad"})).unwrap();
    assert!(read_evidence(&fixture.0, &evidence).is_err());
}

#[test]
fn default_all_history_summary_combines_distant_actions_and_archives_without_sentinel_dates() {
    let fixture = Fixture::new();
    let db = rusqlite::Connection::open(&fixture.0.db).unwrap();
    db.execute_batch("CREATE TABLE action_log(id INTEGER PRIMARY KEY,platform TEXT,account_id TEXT,action TEXT,status TEXT,detail TEXT,ts TEXT);
        CREATE TABLE action_stats_archive(platform TEXT,account_id TEXT,ts TEXT,kind INTEGER,events INTEGER,value INTEGER);
        INSERT INTO action_log VALUES(1,'tiktok','a','fyp_browse','ok','videos=8','2026-11-30T10:00:00');
        INSERT INTO action_log VALUES(2,'tiktok','a','fyp_browse','ok','videos=5','2026-01-01T10:00:00');
        INSERT INTO action_log VALUES(3,'tiktok','a','like','ok','count=2','2026-11-30T10:00:00');
        INSERT INTO action_log VALUES(4,'instagram','a','fyp_browse','ok','videos=99','2026-01-01T10:00:00');
        INSERT INTO action_stats_archive VALUES('tiktok','b','2025-01-01T11:00:00',1,2,12);
        INSERT INTO action_stats_archive VALUES('tiktok','b','2025-01-01T11:00:00',4,1,3);").unwrap();
    drop(db);
    let before = std::fs::read(&fixture.0.db).unwrap();
    let request: QueryRequest =
        serde_json::from_value(json!({"name":"get_warmup_summary","args":{}})).unwrap();
    let result = query_local(request, &fixture.0).unwrap();
    assert_eq!(result.data["actions"]["videos"], 25);
    assert_eq!(result.data["actions"]["likes"], 5);
    assert_eq!(serde_json::to_value(&result.scope).unwrap(), json!({}));
    assert!(result.evidence.iter().all(|reference| {
        let json = serde_json::to_value(reference).unwrap();
        json.get("startTs").is_none() && json.get("endTs").is_none()
    }));
    assert!(
        read_evidence(&fixture.0, &result.evidence[0])
            .unwrap()
            .available
    );
    assert_eq!(std::fs::read(&fixture.0.db).unwrap(), before);
    let long_range = serde_json::from_value(json!({"name":"get_warmup_summary","args":{
        "startTs":"2024-01-01T00:00:00","endTs":"2027-01-01T00:00:00"}}))
    .unwrap();
    let long_result = query_local(long_range, &fixture.0).unwrap();
    assert_eq!(long_result.data["actions"]["videos"], 25);
    let account =
        serde_json::from_value(json!({"name":"get_warmup_summary","args":{"accountId":"b"}}))
            .unwrap();
    let account_result = query_local(account, &fixture.0).unwrap();
    assert_eq!(account_result.data["actions"]["videos"], 12);
    assert_eq!(
        serde_json::to_value(account_result.scope).unwrap(),
        json!({"accountId":"b"})
    );
}

#[test]
fn explicit_long_range_is_accepted_without_a_query_horizon() {
    let fixture = Fixture::new();
    let request = serde_json::from_value(json!({"name":"get_warmup_summary","args":{
        "startTs":"2024-01-01T00:00:00","endTs":"2027-01-01T00:00:00"}}))
    .unwrap();
    assert!(query_local(request, &fixture.0).is_ok());
}

#[test]
fn all_history_runs_details_logs_and_evidence_include_retained_old_facts() {
    let fixture = Fixture::new();
    let mut events = Vec::new();
    for (id, day) in [("old-run", "2026-01-01"), ("new-run", "2026-11-30")] {
        events.push(json!({"run_id":id,"account_id":"a","platform":"tiktok","task_type":"fyp","phase":"session","status":"started","ts":format!("{day}T10:00:00")}));
        events.push(json!({"run_id":id,"account_id":"a","platform":"tiktok","task_type":"fyp","phase":"fyp","status":"completed","ts":format!("{day}T10:02:00"),"metrics":{"videos":1}}));
    }
    std::fs::write(
        fixture.0.events_dir.join("assistant-runs.jsonl"),
        events
            .iter()
            .map(|row| format!("{row}\n"))
            .collect::<String>(),
    )
    .unwrap();
    let request = serde_json::from_value(json!({"name":"list_warmup_runs","args":{}})).unwrap();
    let result = query_local(request, &fixture.0).unwrap();
    assert_eq!(result.data["total"], 2);
    let details =
        serde_json::from_value(json!({"name":"get_run_details","args":{"runId":"old-run"}}))
            .unwrap();
    let details = query_local(details, &fixture.0).unwrap();
    assert_eq!(details.data["run"]["runId"], "old-run");
    assert_eq!(serde_json::to_value(&details.scope).unwrap(), json!({}));
    assert!(
        read_evidence(&fixture.0, &details.evidence[0])
            .unwrap()
            .available
    );
    std::fs::write(
        &fixture.0.session_log,
        "2026-11-30 10:00:00 | tiktok | a | timeout current\n",
    )
    .unwrap();
    std::fs::write(
        fixture.0.events_dir.join("sessions.20260101-100000-1.log"),
        "2026-01-01 10:00:00 | tiktok | a | timeout old\n",
    )
    .unwrap();
    let logs = serde_json::from_value(
        json!({"name":"search_execution_logs","args":{"keyword":"timeout"}}),
    )
    .unwrap();
    let logs = query_local(logs, &fixture.0).unwrap();
    assert_eq!(logs.evidence.len(), 2);
    let old = logs
        .evidence
        .iter()
        .find(|reference| reference.file.as_deref() == Some("sessions.20260101-100000-1.log"))
        .unwrap();
    let read = read_evidence(&fixture.0, old).unwrap();
    assert!(read.available && read.content.contains("timeout old"));
}

#[test]
fn execution_errors_aggregate_all_rows_and_page_without_losing_snapshot_records() {
    let fixture = Fixture::new();
    let db = rusqlite::Connection::open(&fixture.0.db).unwrap();
    db.execute_batch("CREATE TABLE action_log(id INTEGER PRIMARY KEY,platform TEXT,account_id TEXT,action TEXT,status TEXT,detail TEXT,ts TEXT);").unwrap();
    for id in 1..=130 {
        db.execute(
            "INSERT INTO action_log VALUES(?1,'tiktok','a',?2,?3,?4,'2026-11-30T10:00:00')",
            rusqlite::params![
                id,
                if id <= 60 {
                    "login_check"
                } else {
                    "target_fetch"
                },
                if id <= 100 {
                    "error"
                } else if id <= 110 {
                    "fail"
                } else {
                    "ok"
                },
                if id <= 60 {
                    "login timeout"
                } else {
                    "fetch timeout"
                }
            ],
        )
        .unwrap();
    }
    db.execute_batch("INSERT INTO action_log VALUES(131,'instagram','a','login_check','error','other platform','2026-11-30T10:00:00');
        INSERT INTO action_log VALUES(132,'tiktok','a','login_check','error','outside date','2026-01-01T10:00:00');").unwrap();
    let mut request = fixture.query("summarize_execution_records");
    request.args.record_status = Some("error".into());
    request.args.group_by = Some("detail".into());
    request.args.limit = Some(1);
    let first = query_local(request.clone(), &fixture.0).unwrap();
    assert_eq!(first.data["total"], 100);
    assert_eq!(first.data["groups"][0]["count"], 60);
    assert_eq!(first.data["groups"][0]["percentage"], 60.0);
    assert_eq!(first.data["countsComplete"], true);
    request.args.cursor = Some(first.data["nextCursor"].as_str().unwrap().into());
    let next = query_local(request, &fixture.0).unwrap();
    assert_eq!(next.data["total"], 100);
    assert_eq!(next.data["groups"][0]["count"], 40);
    assert_eq!(next.data["hasMore"], false);
    let mut page = fixture.query("list_execution_records");
    page.args.record_status = Some("errors".into());
    page.args.limit = Some(17);
    let mut ids = std::collections::HashSet::new();
    let mut calls = 0;
    loop {
        let result = query_local(page.clone(), &fixture.0).unwrap();
        calls += 1;
        assert_eq!(result.data["total"], 110);
        for row in result.data["records"].as_array().unwrap() {
            assert!(ids.insert(row["recordId"].as_i64().unwrap()));
        }
        if calls == 1 {
            db.execute_batch("INSERT INTO action_log VALUES(500,'tiktok','a','new','error','appended after snapshot','2026-11-30T11:00:00');").unwrap();
        }
        if !result.data["hasMore"].as_bool().unwrap() {
            break;
        }
        page.args.cursor = Some(result.data["nextCursor"].as_str().unwrap().into());
        assert!(calls < 20);
    }
    assert_eq!(ids.len(), 110);
    assert!(ids.contains(&1));
    assert!(!ids.contains(&500));
}

#[test]
fn all_four_execution_sources_and_long_redacted_details_are_accessible() {
    let fixture = Fixture::new();
    let db = rusqlite::Connection::open(&fixture.0.db).unwrap();
    db.execute_batch("CREATE TABLE action_log(id INTEGER PRIMARY KEY,platform TEXT,account_id TEXT,action TEXT,status TEXT,detail TEXT,ts TEXT);
        CREATE TABLE fyp_video_views(id INTEGER PRIMARY KEY,platform TEXT,account_id TEXT,title TEXT,capture_status TEXT,collected_at TEXT);
        CREATE TABLE target_engagements(platform TEXT,our_account TEXT,handle TEXT,video_id TEXT,liked INTEGER,commented INTEGER,ts TEXT);
        CREATE TABLE target_follows(platform TEXT,our_account TEXT,handle TEXT,followed INTEGER,ts TEXT);
        INSERT INTO fyp_video_views VALUES(1,'tiktok','a','video title','ok','2026-11-30T10:00:00');
        INSERT INTO target_engagements VALUES('tiktok','a','target','123',1,0,'2026-11-30T10:00:00');
        INSERT INTO target_follows VALUES('tiktok','a','target',1,'2026-11-30T10:00:00');").unwrap();
    let detail = format!(
        "{} password=private-value final-marker",
        "多字节长明细".repeat(3000)
    );
    db.execute(
        "INSERT INTO action_log VALUES(1,'tiktok','a','close','error',?1,'2026-11-30T10:00:00')",
        [&detail],
    )
    .unwrap();
    for dataset in ["actions", "videos", "target_engagements", "target_follows"] {
        let mut request = fixture.query("list_execution_records");
        request.args.dataset = Some(dataset.into());
        let result = query_local(request.clone(), &fixture.0).unwrap();
        assert_eq!(result.data["total"], 1);
        assert!(
            read_evidence(&fixture.0, &result.evidence[0])
                .unwrap()
                .available
        );
        request.name = "get_execution_record".into();
        request.args.record_id = Some(1);
        let mut content = String::new();
        loop {
            let part = query_local(request.clone(), &fixture.0).unwrap();
            content.push_str(part.data["content"].as_str().unwrap());
            if let Some(offset) = part.data["nextOffset"].as_u64() {
                request.args.content_offset = Some(offset as usize);
            } else {
                break;
            }
        }
        let fields: Value = serde_json::from_str(&content).unwrap();
        if dataset == "actions" {
            assert!(fields["detail"].as_str().unwrap().contains("final-marker"));
            assert!(!content.contains("private-value"));
        }
    }
}

#[test]
fn session_pages_reach_all_files_and_long_lines_without_thirty_row_or_tail_limits() {
    let fixture = Fixture::new();
    let mut text = String::from("2026-11-30 10:00:00 | tiktok | a | first-marker\n");
    text.push_str(&format!("{}\n", "unstructured padding".repeat(150_000)));
    for i in 0..95 {
        text.push_str(&format!(
            "2026-11-30 10:00:00 | tiktok | a | ERROR row-{i}\n"
        ));
    }
    text.push_str(&format!(
        "2026-11-30 10:00:00 | tiktok | a | ERROR {} password=private-value end-marker\n",
        "明细".repeat(8000)
    ));
    std::fs::write(&fixture.0.session_log, text).unwrap();
    std::fs::write(
        fixture.0.events_dir.join("sessions.20260101-100000-1.log"),
        "2026-11-30 10:00:00 | tiktok | a | archive-marker\n",
    )
    .unwrap();
    let mut request = fixture.query("search_execution_logs");
    request.args.limit = Some(11);
    let mut ids = std::collections::HashSet::new();
    let mut lines = Vec::new();
    let mut long = None;
    let mut calls = 0;
    loop {
        let page = query_local(request.clone(), &fixture.0).unwrap();
        calls += 1;
        for row in page.data["logs"].as_array().unwrap() {
            assert!(ids.insert(row["id"].as_str().unwrap().to_string()));
            lines.push(row["content"].as_str().unwrap().to_string());
            if row["needsDetail"] == true {
                long = Some(row["detailCursor"].as_str().unwrap().to_string());
            }
        }
        if page.data["complete"] == true {
            break;
        }
        request.args.cursor = Some(page.data["nextCursor"].as_str().unwrap().into());
        assert!(calls < 25);
    }
    assert_eq!(ids.len(), 98);
    assert!(lines.iter().any(|s| s.contains("first-marker")));
    assert!(lines.iter().any(|s| s.contains("archive-marker")));
    let mut request = fixture.query("get_execution_log_details");
    request.args.cursor = long;
    let mut content = String::new();
    loop {
        let part = query_local(request.clone(), &fixture.0).unwrap();
        content.push_str(part.data["content"].as_str().unwrap());
        if let Some(offset) = part.data["nextOffset"].as_u64() {
            request.args.content_offset = Some(offset as usize);
        } else {
            break;
        }
    }
    assert!(content.contains("end-marker"));
    assert!(!content.contains("private-value"));
}

#[test]
fn output_byte_pages_keep_every_group_and_record_instead_of_skipping_after_truncation() {
    let fixture = Fixture::new();
    let db = rusqlite::Connection::open(&fixture.0.db).unwrap();
    db.execute_batch("CREATE TABLE action_log(id INTEGER PRIMARY KEY,platform TEXT,account_id TEXT,action TEXT,status TEXT,detail TEXT,ts TEXT);").unwrap();
    let account = "长账号".repeat(20);
    for id in 1..=105 {
        db.execute("INSERT INTO action_log VALUES(?1,'tiktok',?2,'comment','error',?3,'2026-11-30T10:00:00')",rusqlite::params![id,account,format!("{}-{id}","多字节错误\"".repeat(60))]).unwrap();
    }
    for tool in ["list_execution_records", "summarize_execution_records"] {
        let mut request = fixture.query(tool);
        request.args.account_id = Some(account.clone());
        request.args.record_status = Some("error".into());
        request.args.group_by = if tool == "summarize_execution_records" {
            Some("detail".into())
        } else {
            None
        };
        request.args.limit = Some(100);
        let mut count = 0;
        let mut calls = 0;
        loop {
            let page = query_local(request.clone(), &fixture.0).unwrap();
            calls += 1;
            assert!(serde_json::to_vec(&page).unwrap().len() <= 30_000);
            let rows = page.data[if tool == "list_execution_records" {
                "records"
            } else {
                "groups"
            }]
            .as_array()
            .unwrap();
            assert_eq!(rows.len(), page.evidence.len());
            count += rows.len();
            if page.data["complete"] == true {
                break;
            }
            request.args.cursor = Some(page.data["nextCursor"].as_str().unwrap().into());
            assert!(calls < 30);
        }
        assert_eq!(count, 105);
    }
}
