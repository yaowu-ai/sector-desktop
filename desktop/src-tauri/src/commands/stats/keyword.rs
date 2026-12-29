use super::*;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KeywordRunRow {
    run_id: String,
    account_id: String,
    group_id: String,
    group_name: String,
    source: String,
    started_at: String,
    ended_at: Option<String>,
    status: String,
    reason: Option<String>,
    keyword: Option<String>,
    word_reason: Option<String>,
    videos: usize,
    duplicates: usize,
    likes: usize,
    follows: usize,
    comments: usize,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KeywordVideo {
    id: i64,
    video_id: String,
    ts: String,
    reason: String,
    like_result: Option<String>,
    follow_result: Option<String>,
    comment_result: Option<String>,
}

fn open_store() -> Result<Option<Connection>, String> {
    let path = std::path::PathBuf::from(project_paths()?.actions_db_path);
    if !path.is_file() {
        return Ok(None);
    }
    crate::sqlite::open_readonly(&path).map(Some)
}

#[tauri::command(async)]
pub fn query_keyword_runs(filter: StatsScopeRequest) -> Result<Vec<KeywordRunRow>, String> {
    if normalized_platform_filter(filter.platform.as_deref())?.is_some_and(|p| p != "tiktok") {
        return Ok(vec![]);
    }
    let Some(conn) = open_store()? else {
        return Ok(vec![]);
    };
    let (start, end, _, _) = resolve_scope(&filter);
    runs(
        &conn,
        optional_trim(filter.account_id.as_deref()),
        start.as_deref(),
        end.as_deref(),
    )
}

// Each row is one word in one account run. Keep sessions that ended before search.
// Never join video details into totals: multiple videos must not multiply word counts.
fn runs(
    conn: &Connection,
    account: Option<&str>,
    start: Option<&str>,
    end: Option<&str>,
) -> Result<Vec<KeywordRunRow>, String> {
    if !table_exists(conn, "keyword_runs")? || !table_exists(conn, "keyword_words")? {
        return Ok(vec![]);
    }
    let mut stmt = conn
        .prepare(
            "SELECT r.run_id, r.account_id, r.group_id, r.group_name, r.source,
            r.started_at, r.ended_at, r.status, r.reason, w.keyword, w.reason,
            coalesce(w.videos,0), coalesce(w.duplicates,0), coalesce(w.likes,0),
            coalesce(w.follows,0), coalesce(w.comments,0)
        FROM keyword_runs r LEFT JOIN keyword_words w ON w.run_id=r.run_id
        WHERE (?1 IS NULL OR r.account_id=?1) AND (?2 IS NULL OR r.started_at>=?2)
            AND (?3 IS NULL OR substr(r.started_at,1,19)<=?3)
        ORDER BY r.started_at DESC,r.run_id,w.rowid",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![account, start, end], |row| {
            Ok(KeywordRunRow {
                run_id: row.get(0)?,
                account_id: row.get(1)?,
                group_id: row.get(2)?,
                group_name: row.get(3)?,
                source: row.get(4)?,
                started_at: row.get(5)?,
                ended_at: row.get(6)?,
                status: row.get(7)?,
                reason: row.get(8)?,
                keyword: row.get(9)?,
                word_reason: row.get(10)?,
                videos: row.get(11)?,
                duplicates: row.get(12)?,
                likes: row.get(13)?,
                follows: row.get(14)?,
                comments: row.get(15)?,
            })
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn query_keyword_videos(run_id: String, keyword: String) -> Result<Vec<KeywordVideo>, String> {
    let Some(conn) = open_store()? else {
        return Ok(vec![]);
    };
    videos(&conn, &run_id, &keyword)
}

fn videos(conn: &Connection, run: &str, word: &str) -> Result<Vec<KeywordVideo>, String> {
    if !table_exists(conn, "keyword_videos")? {
        return Ok(vec![]);
    }
    let mut stmt = conn
        .prepare(
            "SELECT id,video_id,ts,reason,like_result,follow_result,comment_result
        FROM keyword_videos WHERE run_id=?1 AND keyword=?2 ORDER BY id",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![run, word], |row| {
            Ok(KeywordVideo {
                id: row.get(0)?,
                video_id: row.get(1)?,
                ts: row.get(2)?,
                reason: row.get(3)?,
                like_result: row.get(4)?,
                follow_result: row.get(5)?,
                comment_result: row.get(6)?,
            })
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keyword_history_filters_by_start_and_keeps_counts_after_detail_retention() {
        let c = Connection::open_in_memory().unwrap();
        assert!(runs(&c, None, None, None).unwrap().is_empty());
        c.execute_batch("CREATE TABLE keyword_runs(run_id,account_id,group_id,group_name,source,started_at,ended_at,status,reason);
            CREATE TABLE keyword_words(run_id,keyword,reason,videos,duplicates,likes,follows,comments);
            CREATE TABLE keyword_videos(id,run_id,keyword,video_id,ts,reason,like_result,follow_result,comment_result);
            INSERT INTO keyword_runs VALUES ('1','a','g','Skin','manual','2026-12-01T10:00:00.111',NULL,'ok','keywords_completed'),
                ('2','b','g','Skin','scheduler','2026-12-02T10:00:00',NULL,'error','auth_interrupted');
            INSERT INTO keyword_words VALUES ('1','one','target_reached',1,0,1,0,0), ('1','two','no_results',0,0,0,0,0);
            INSERT INTO keyword_videos VALUES (1,'1','one','123','ts','watched','ok',NULL,NULL);").unwrap();
        let rows = runs(&c, Some("a"), None, Some("2026-12-01T10:00:00")).unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].run_id, rows[1].run_id);
        assert_eq!(videos(&c, "1", "one").unwrap()[0].video_id, "123");
        assert!(videos(&c, "2", "one").unwrap().is_empty());
        c.execute("DELETE FROM keyword_videos", []).unwrap();
        assert_eq!(
            runs(&c, None, None, None)
                .unwrap()
                .iter()
                .map(|r| r.likes)
                .sum::<usize>(),
            1
        );
        let skipped = runs(&c, None, Some("2026-12-02"), None).unwrap();
        assert_eq!(skipped.len(), 1);
        assert!(skipped[0].keyword.is_none());
    }
}
