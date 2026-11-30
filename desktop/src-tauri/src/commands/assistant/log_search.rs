use super::*;
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};

const MAX_SCAN: u64 = 8 * 1024 * 1024;
const MAX_FILE_SCAN: u64 = 2 * 1024 * 1024;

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
    for (index, entry) in entries.flatten().take(2001).enumerate() {
        if index == 2000 {
            coverage.truncate("日志目录条目超过检索上限，文件列表可能不完整。");
            break;
        }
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
    if paths.len() > 24 {
        coverage.truncate("日志文件数量超过检索上限，部分文件未读取。");
        paths.truncate(24);
    }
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
    let mut scope = args.clone();
    if args.run_id.is_some() {
        let runs = journal::load_runs(sources, args, coverage)?;
        let Some(run) = runs.first() else {
            coverage.warn("运行记录不可用，无法按运行关联日志。");
            return Ok((json!({"logs":[]}), vec![]));
        };
        scope.account_id = Some(run.account_id.clone());
        coverage.warn("日志未含运行标识，本次日志与运行仅按账号及查询时间范围关联。");
    }
    let started = Instant::now();
    let mut remaining = MAX_SCAN;
    let mut results = Vec::new();
    let mut references = Vec::new();
    let limit = args.limit.unwrap_or(20).min(MAX_RESULTS);
    for path in files(sources, coverage) {
        if remaining == 0 || started.elapsed() > Duration::from_millis(600) {
            coverage.truncate("日志检索达到读取或时间上限，结果可能不完整。");
            break;
        }
        let Ok(mut file) = File::open(&path) else {
            coverage.warn("部分日志正在轮转或暂不可读。");
            continue;
        };
        let Ok(identity) = generation(&file) else {
            coverage.warn("部分日志无法读取来源标识。");
            continue;
        };
        let length = file.metadata().map_err(|e| e.to_string())?.len();
        let start = length.saturating_sub(remaining.min(MAX_FILE_SCAN));
        if start > 0 {
            coverage.truncate("较大日志仅检索有界尾段，早期记录未全部读取。");
        }
        file.seek(SeekFrom::Start(start))
            .map_err(|e| e.to_string())?;
        let mut bytes = Vec::new();
        file.take(remaining.min(MAX_FILE_SCAN))
            .read_to_end(&mut bytes)
            .map_err(|e| e.to_string())?;
        remaining = remaining.saturating_sub(bytes.len() as u64);
        let mut offset = start;
        for (index, line) in bytes.split_inclusive(|byte| *byte == b'\n').enumerate() {
            let line_offset = offset;
            offset += line.len() as u64;
            if start > 0 && index == 0 {
                continue;
            }
            if started.elapsed() > Duration::from_millis(600) {
                coverage.truncate("日志检索达到时间上限。");
                break;
            }
            if line.len() > 4096 {
                coverage.truncate("过长日志行未纳入检索。");
                continue;
            }
            let text = String::from_utf8_lossy(line);
            if !matches(&text, &scope) {
                continue;
            }
            if results.len() >= limit {
                coverage.truncate("日志匹配结果超过返回条数，请缩小范围或指定关键词。");
                return Ok((json!({"logs":results}), references));
            }
            let id = format!("log:{identity}:{line_offset}");
            let content = clip(&crate::security::redact_text(text.trim_end(), &[]), 300);
            results.push(
                json!({"id":id,"content":content,"timestamp":text.get(..19).unwrap_or_default()}),
            );
            let mut reference = base_evidence(
                "log",
                id,
                format!("{} 执行日志", text.get(..19).unwrap_or_default()),
                args,
            );
            reference.file = path
                .file_name()
                .map(|name| name.to_string_lossy().into_owned());
            reference.offset = Some(line_offset);
            reference.generation = Some(identity.clone());
            reference.account_id = scope.account_id.clone();
            reference.run_id = scope.run_id.clone();
            references.push(reference);
        }
    }
    coverage.warn("日志有保留期限和容量限制；未匹配不代表没有发生，日志内容只作为观察证据。");
    Ok((json!({"logs":results}), references))
}

pub(super) fn read(sources: &Sources, evidence: &Evidence) -> Result<EvidenceContent, String> {
    let file_name = evidence.file.as_deref().ok_or("缺少日志来源")?;
    if !valid_name(file_name) {
        return Err("日志来源不合法".into());
    }
    let expected = evidence
        .generation
        .as_deref()
        .filter(|s| s.len() <= 100)
        .ok_or("缺少日志来源标识")?;
    let offset = evidence.offset.ok_or("缺少日志定位")?;
    if evidence.id != format!("log:{expected}:{offset}") {
        return Err("日志证据标识不匹配".into());
    }
    let mut coverage = Coverage::default();
    for path in files(sources, &mut coverage) {
        let Ok(mut file) = File::open(path) else {
            continue;
        };
        if generation(&file).ok().as_deref() != Some(expected) {
            continue;
        }
        if offset >= file.metadata().map_err(|e| e.to_string())?.len() {
            return Ok(missing());
        }
        if offset > 0 {
            file.seek(SeekFrom::Start(offset - 1))
                .map_err(|e| e.to_string())?;
            let mut previous = [0];
            file.read_exact(&mut previous).map_err(|e| e.to_string())?;
            if previous[0] != b'\n' {
                return Err("日志定位不是行起点".into());
            }
        } else {
            file.seek(SeekFrom::Start(0)).map_err(|e| e.to_string())?;
        }
        let mut bytes = Vec::new();
        file.take(4096)
            .read_to_end(&mut bytes)
            .map_err(|e| e.to_string())?;
        let line = bytes
            .split(|byte| *byte == b'\n')
            .next()
            .unwrap_or_default();
        let line = String::from_utf8_lossy(line);
        let args = Args {
            start_ts: evidence.start_ts.clone(),
            end_ts: evidence.end_ts.clone(),
            account_id: evidence.account_id.clone(),
            run_id: None,
            keyword: None,
            status: None,
            limit: None,
        };
        if !matches(&line, &args) {
            return Ok(missing());
        }
        return Ok(EvidenceContent {
            content: crate::security::redact_text(&line, &[]),
            available: true,
            warning: None,
        });
    }
    Ok(missing())
}

fn missing() -> EvidenceContent {
    EvidenceContent {
        content: String::new(),
        available: false,
        warning: Some("该日志已轮转清理、被清空或不再位于原引用范围。".into()),
    }
}
