use super::*;
use std::fs::{self, File};
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};

const MAX_SCAN: u64 = 8 * 1024 * 1024;
#[derive(Serialize, Deserialize)]
struct Cursor {
    identity: String,
    offset: u64,
    end: u64,
    scope: String,
}

fn scope(args: &Args) -> String {
    json!([args.start_ts, args.end_ts, args.account_id, args.keyword]).to_string()
}

fn valid_name(name: &str) -> bool {
    if name == "sessions.log" {
        return true;
    }
    let Some(rest) = name
        .strip_prefix("sessions.")
        .and_then(|s| s.strip_suffix(".log"))
    else {
        return false;
    };
    let bytes = rest.as_bytes();
    bytes.len() >= 17
        && bytes[8] == b'-'
        && bytes[15] == b'-'
        && bytes[..8].iter().all(u8::is_ascii_digit)
        && bytes[9..15].iter().all(u8::is_ascii_digit)
        && bytes[16..].iter().all(u8::is_ascii_digit)
}

fn files(sources: &Sources, coverage: &mut Coverage) -> Vec<PathBuf> {
    let directory = sources.session_log.parent().unwrap_or(&sources.events_dir);
    let Ok(entries) = fs::read_dir(directory) else {
        coverage.warn("执行日志目录不可读或尚未生成。");
        return vec![];
    };
    let mut paths = Vec::new();
    for entry in entries.flatten() {
        if !entry
            .file_type()
            .is_ok_and(|kind| kind.is_file() && !kind.is_symlink())
        {
            continue;
        }
        if valid_name(&entry.file_name().to_string_lossy()) {
            paths.push(entry.path());
        }
    }
    paths.sort_by_key(|path| {
        std::cmp::Reverse(path.metadata().ok().and_then(|m| m.modified().ok()))
    });
    if paths.is_empty() {
        coverage.warn("当前没有可读取的执行日志；不能据此判断任务没有执行。");
    }
    paths
}

fn generation(file: &File) -> std::io::Result<String> {
    #[cfg(windows)]
    {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::Storage::FileSystem::{
            GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION,
        };
        let mut info: BY_HANDLE_FILE_INFORMATION = unsafe { std::mem::zeroed() };
        if unsafe { GetFileInformationByHandle(file.as_raw_handle() as _, &mut info) } == 0 {
            return Err(std::io::Error::last_os_error());
        }
        Ok(format!(
            "{}-{}-{}",
            info.dwVolumeSerialNumber, info.nFileIndexHigh, info.nFileIndexLow
        ))
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let metadata = file.metadata()?;
        Ok(format!("{}-{}", metadata.dev(), metadata.ino()))
    }
}

fn matches(line: &str, args: &Args) -> bool {
    let Some(stamp) = line.get(..19) else {
        return false;
    };
    if !in_scope(stamp, args) || !line.split('|').any(|part| part.trim() == "tiktok") {
        return false;
    }
    if args
        .account_id
        .as_deref()
        .is_some_and(|id| !line.split('|').any(|part| part.trim() == id))
    {
        return false;
    }
    !args
        .keyword
        .as_deref()
        .is_some_and(|keyword| !line.to_lowercase().contains(&keyword.to_lowercase()))
}

pub(super) fn search(
    sources: &Sources,
    args: &Args,
    coverage: &mut Coverage,
) -> Result<(Value, Vec<Evidence>), String> {
    let mut cursor = args
        .cursor
        .as_ref()
        .map(|s| serde_json::from_str::<Cursor>(s).map_err(|_| "日志分页标识不合法"))
        .transpose()?;
    if cursor.as_ref().is_some_and(|c| c.scope != scope(args)) {
        return Err("日志分页与查询范围不匹配".into());
    }
    let paths = files(sources, coverage);
    let mut results = Vec::new();
    let mut evidence = Vec::new();
    let mut scanned = 0_u64;
    let started = Instant::now();
    let mut resume = cursor.is_none();
    for path in paths {
        let file = File::open(&path).map_err(|e| format!("日志无法读取：{e}"))?;
        let identity = generation(&file).map_err(|e| e.to_string())?;
        if !resume {
            if cursor.as_ref().is_none_or(|c| c.identity != identity) {
                continue;
            }
            resume = true;
        }
        let length = file.metadata().map_err(|e| e.to_string())?.len();
        let state = cursor
            .take()
            .filter(|c| c.identity == identity)
            .unwrap_or(Cursor {
                identity: identity.clone(),
                offset: 0,
                end: length,
                scope: scope(args),
            });
        if length < state.end || state.offset > state.end {
            return Err("日志已清空或改变，请重新查询".into());
        }
        let mut state = state;
        let mut reader = BufReader::new(file);
        reader
            .seek(SeekFrom::Start(state.offset))
            .map_err(|e| e.to_string())?;
        while state.offset < state.end {
            if results.len() >= args.limit.unwrap_or(20).min(100)
                || scanned >= MAX_SCAN
                || started.elapsed() > Duration::from_secs(2)
                || serde_json::to_vec(&(&results, &evidence)).unwrap().len() > 18_000
            {
                let next = serde_json::to_string(&state).unwrap();
                return Ok((
                    json!({"logs":results,"hasMore":true,"nextCursor":next,"complete":false}),
                    evidence,
                ));
            }
            let mut bytes = Vec::new();
            let read = reader
                .by_ref()
                .take(state.end - state.offset)
                .read_until(b'\n', &mut bytes)
                .map_err(|e| e.to_string())?;
            if read == 0 {
                break;
            }
            let offset = state.offset;
            state.offset += read as u64;
            scanned += read as u64;
            let text = String::from_utf8_lossy(&bytes);
            if !matches(&text, args) {
                continue;
            }
            let id = format!("log:{identity}:{offset}");
            let mut reference = base_evidence(
                "log",
                id.clone(),
                format!("{} Session日志", text.get(..19).unwrap_or_default()),
                args,
            );
            reference.file = path.file_name().map(|s| s.to_string_lossy().into_owned());
            reference.offset = Some(offset);
            reference.generation = Some(identity.clone());
            let content = crate::security::redact_text(text.trim_end(), &[]);
            results.push(json!({"id":id,"content":clip(&content,800),"needsDetail":content.len()>800,
                "detailCursor":serde_json::to_string(&reference).unwrap(),"timestamp":text.get(..19).unwrap_or_default()}));
            evidence.push(reference);
        }
    }
    if !resume {
        return Err("日志已轮转清理，无法继续原查询，请重新查询".into());
    }
    Ok((
        json!({"logs":results,"hasMore":false,"nextCursor":null,"complete":true}),
        evidence,
    ))
}

fn full_line(sources: &Sources, evidence: &Evidence) -> Result<Option<String>, String> {
    let name = evidence.file.as_deref().ok_or("缺少日志来源")?;
    if !valid_name(name) {
        return Err("日志来源不合法".into());
    }
    let identity = evidence.generation.as_deref().ok_or("缺少日志来源标识")?;
    let offset = evidence.offset.ok_or("缺少日志位置")?;
    if evidence.id != format!("log:{identity}:{offset}") {
        return Err("日志证据标识不匹配".into());
    }
    for path in files(sources, &mut Coverage::default()) {
        let file = File::open(path).map_err(|e| e.to_string())?;
        if generation(&file).ok().as_deref() != Some(identity) {
            continue;
        }
        let mut reader = BufReader::new(file);
        if offset > 0 {
            reader
                .seek(SeekFrom::Start(offset - 1))
                .map_err(|e| e.to_string())?;
            let mut previous = [0];
            if reader.read_exact(&mut previous).is_err() {
                return Ok(None);
            }
            if previous[0] != b'\n' {
                return Err("日志定位不是行起点".into());
            }
        }
        let mut bytes = Vec::new();
        reader
            .read_until(b'\n', &mut bytes)
            .map_err(|e| e.to_string())?;
        let text = String::from_utf8_lossy(&bytes);
        let args = Args {
            start_ts: evidence.start_ts.clone(),
            end_ts: evidence.end_ts.clone(),
            account_id: evidence.account_id.clone(),
            ..Args::default()
        };
        if !matches(&text, &args) {
            return Ok(None);
        }
        return Ok(Some(crate::security::redact_text(text.trim_end(), &[])));
    }
    Ok(None)
}

pub(super) fn details(sources: &Sources, args: &Args) -> Result<(Value, Vec<Evidence>), String> {
    let evidence: Evidence =
        serde_json::from_str(args.cursor.as_deref().ok_or("请提供日志detailCursor")?)
            .map_err(|_| "日志明细标识不合法")?;
    if evidence.kind != "log"
        || evidence.start_ts != args.start_ts
        || evidence.end_ts != args.end_ts
        || evidence.account_id != args.account_id
    {
        return Err("日志明细与查询范围不匹配".into());
    }
    match full_line(sources, &evidence)? {
        Some(content) => Ok((
            super::execution::chunk(&content, args.content_offset.unwrap_or(0))?,
            vec![evidence],
        )),
        None => Ok((
            json!({"available":false,"complete":false,"warning":"日志已清理或改变"}),
            vec![],
        )),
    }
}

pub(super) fn read(sources: &Sources, evidence: &Evidence) -> Result<EvidenceContent, String> {
    Ok(match full_line(sources, evidence)? {
        Some(content) => EvidenceContent {
            content,
            available: true,
            warning: None,
        },
        None => EvidenceContent {
            content: String::new(),
            available: false,
            warning: Some("该日志已轮转清理、被清空或不再位于原引用范围。".into()),
        },
    })
}
