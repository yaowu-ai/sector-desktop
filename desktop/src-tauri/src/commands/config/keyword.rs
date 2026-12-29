use super::*;

const SECTION: &str = "keyword_warmup";

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum Strategy {
    Random,
    RoundRobin,
}

#[derive(Debug, Deserialize, Serialize)]
struct Group {
    id: String,
    name: String,
    enabled: bool,
    keywords: Vec<String>,
    account_ids: Vec<String>,
    strategy: Strategy,
}

#[derive(Debug, Deserialize, Serialize)]
struct Comment {
    enabled: bool,
    probability: f64,
    comments_per_session: [u32; 2],
    min_video_comments: u32,
}

// The IPC payload and the Python-facing YAML use the same field names.
#[derive(Debug, Deserialize, Serialize)]
pub struct Settings {
    groups: Vec<Group>,
    keywords_per_session: [u32; 2],
    videos_per_keyword: [u32; 2],
    duration_minutes: [f64; 2],
    like_probability: f64,
    follows_per_session: [u32; 2],
    comment: Comment,
}

fn account_ids(config: &Value) -> HashSet<String> {
    config
        .get("accounts")
        .and_then(Value::as_sequence)
        .into_iter()
        .flatten()
        .filter(|a| yaml_account_platform(a) == "tiktok")
        .filter_map(|a| a.get("id")?.as_str().map(str::to_owned))
        .collect()
}

// Removing an account must not leave its binding for a future account reusing the ID.
pub(super) fn remove_stale_bindings(config: &mut Value) {
    let ids = account_ids(config);
    let Some(groups) = config
        .get_mut("platforms")
        .and_then(|v| v.get_mut("tiktok"))
        .and_then(|v| v.get_mut(SECTION))
        .and_then(|v| v.get_mut("groups"))
        .and_then(Value::as_sequence_mut)
    else {
        return;
    };
    for group in groups {
        if let Some(accounts) = group
            .get_mut("account_ids")
            .and_then(Value::as_sequence_mut)
        {
            accounts.retain(|a| a.as_str().is_some_and(|id| ids.contains(id)));
        }
    }
}

impl Settings {
    fn validate(&mut self, config: &Value) -> Result<(), String> {
        for (range, min, label) in [
            (self.keywords_per_session, 1, "每次搜索词数"),
            (self.videos_per_keyword, 1, "每词观看量"),
            (self.follows_per_session, 0, "关注数量"),
            (self.comment.comments_per_session, 0, "评论数量"),
        ] {
            if range[0] < min || range[0] > range[1] {
                return Err(format!("{label}范围无效"));
            }
        }
        let [start, end] = self.duration_minutes;
        if !start.is_finite() || !end.is_finite() || start <= 0.0 || end < start {
            return Err("任务时长范围无效".into());
        }
        if !(0.0..=1.0).contains(&self.like_probability)
            || !(0.0..=1.0).contains(&self.comment.probability)
        {
            return Err("点赞和评论概率须在 0 到 1 之间".into());
        }

        let accounts = account_ids(config);
        let mut bound = HashSet::new();
        let mut ids = HashSet::new();
        let mut names = HashSet::new();
        for group in &mut self.groups {
            group.name = group.name.trim().to_string();
            if group.id.trim().is_empty()
                || !ids.insert(group.id.clone())
                || group.name.is_empty()
                || !names.insert(group.name.clone())
            {
                return Err("关键词组名称和 ID 不能为空或重复".into());
            }
            let mut seen = HashSet::new();
            group.keywords = group
                .keywords
                .iter()
                .map(|word| word.trim())
                .filter(|word| !word.is_empty() && seen.insert(*word))
                .map(str::to_owned)
                .collect();
            if group.keywords.is_empty() || group.keywords.iter().any(|w| w.contains(['\n', '\r']))
            {
                return Err(format!("请为「{}」填写有效关键词，每行一个", group.name));
            }
            for id in &group.account_ids {
                if !accounts.contains(id) {
                    return Err(format!("TikTok 账号 {id} 不存在，请刷新"));
                }
                if !bound.insert(id) {
                    return Err(format!("账号 {id} 只能绑定一个关键词组"));
                }
            }
        }
        Ok(())
    }
}

pub(super) fn validate_schedule(config: &Value) -> Result<(), String> {
    let mode = platform_section(config, "tiktok", "scheduler")
        .and_then(|s| s.get("warmup_type"))
        .and_then(Value::as_str);
    if mode != Some("keyword") {
        return Ok(());
    }
    let settings = read(config)?.ok_or("请先配置关键词养号")?;
    let bound: HashSet<_> = settings
        .groups
        .iter()
        .filter(|g| g.enabled)
        .flat_map(|g| g.account_ids.iter().map(String::as_str))
        .collect();
    for account in config
        .get("accounts")
        .and_then(Value::as_sequence)
        .into_iter()
        .flatten()
    {
        if yaml_account_platform(account) != "tiktok"
            || account.get("enabled").and_then(Value::as_bool) == Some(false)
            || account.get("scheduled").and_then(Value::as_bool) == Some(false)
        {
            continue;
        }
        let id = account
            .get("id")
            .and_then(Value::as_str)
            .unwrap_or_default();
        if !bound.contains(id) {
            return Err(format!("调度账号 {id} 未绑定启用的关键词组"));
        }
    }
    Ok(())
}

pub(super) fn read(config: &Value) -> Result<Option<Settings>, String> {
    let Some(section) = platform_section(config, "tiktok", SECTION) else {
        return Ok(None);
    };
    let mut settings: Settings = serde_yaml::from_value(section.clone())
        .map_err(|err| format!("关键词配置格式错误，{err}"))?;
    settings.validate(config)?;
    Ok(Some(settings))
}

pub(super) fn updated_yaml(raw: &str, mut settings: Settings) -> Result<String, String> {
    let mut config: Value = serde_yaml::from_str(raw).map_err(|e| e.to_string())?;
    settings.validate(&config)?;
    let section = serde_yaml::to_value(settings).map_err(|e| e.to_string())?;
    let platform = platform_mapping(&mut config, "tiktok")?;
    platform.insert(Value::String(SECTION.into()), section);
    serde_yaml::to_string(&config).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn save_keyword_warmup(payload: Settings) -> Result<SaveResult, String> {
    ensure_platform_capability("tiktok", "warmupTask")?;
    let paths = project_paths()?;
    let raw = fs::read_to_string(&paths.config_path).map_err(|e| e.to_string())?;
    let raw_yaml = updated_yaml(&raw, payload)?;
    save_config(ConfigPayload { raw_yaml })
}

impl ConfigSnapshot {
    pub fn keyword_plan(&self, id: &str) -> Result<String, String> {
        let saved = self
            .keyword_warmup
            .as_ref()
            .ok_or("请先保存有效的关键词配置")?;
        let g = saved
            .groups
            .iter()
            .find(|g| g.enabled && g.account_ids.iter().any(|a| a == id))
            .ok_or_else(|| format!("账号 {id} 未绑定启用的关键词组"))?;
        let mut plan = serde_json::to_value(saved).map_err(|e| e.to_string())?;
        plan.as_object_mut().unwrap().remove("groups");
        plan["account_id"] = id.into();
        plan["group_id"] = g.id.clone().into();
        plan["group_name"] = g.name.clone().into();
        plan["keywords"] = serde_json::json!(g.keywords);
        plan["strategy"] = serde_json::json!(g.strategy);
        Ok(plan.to_string())
    }
}

pub fn confirmed_plans(
    config: &ConfigSnapshot,
    expected: Option<Settings>,
    ids: &[String],
) -> Result<HashMap<String, String>, String> {
    let saved = config
        .keyword_warmup
        .as_ref()
        .ok_or("请先保存有效的关键词配置")?;
    let expected = expected.ok_or("请先预览关键词任务")?;
    let encode = |s: &Settings| serde_json::to_value(s).map_err(|e| e.to_string());
    if encode(saved)? != encode(&expected)? {
        return Err("关键词配置已变更，请刷新后重新确认".into());
    }
    let mut plans = HashMap::new();
    for id in ids {
        if !config
            .accounts()
            .iter()
            .any(|a| a.id() == id && a.platform() == "tiktok" && a.enabled())
        {
            return Err(format!("TikTok 账号 {id} 不可执行"));
        }
        if plans.insert(id.clone(), config.keyword_plan(id)?).is_some() {
            return Err("执行账号重复".into());
        }
    }
    Ok(plans)
}

#[cfg(test)]
mod tests {
    use super::*;

    const YAML: &str = r#"
accounts:
  - id: a
  - {id: b, platform: tiktok}
  - {id: c, platform: instagram}
platforms:
  tiktok:
    warmup: {like_probability: 0.6}
  instagram:
    warmup: {duration: 20}
"#;

    fn fixture() -> Settings {
        serde_yaml::from_str(r#"
groups:
  - {id: g, name: " Skin ", enabled: true, keywords: [" skin ", "", "skin", "face wash"], account_ids: [a, b], strategy: round_robin}
keywords_per_session: [1, 2]
videos_per_keyword: [3, 5]
duration_minutes: [1.5, 5]
like_probability: 0.25
follows_per_session: [0, 1]
comment: {enabled: false, probability: 0.3, min_video_comments: 10, comments_per_session: [0, 1]}
"#).unwrap()
    }

    #[test]
    fn keyword_schedule_requires_bindings_only_for_scheduled_tiktok_accounts() {
        let mut config: Value = serde_yaml::from_str(YAML).unwrap();
        validate_schedule(&config).unwrap();
        config["platforms"]["tiktok"]["scheduler"]["warmup_type"] = Value::String("keyword".into());
        assert!(validate_schedule(&config).is_err());
        config["platforms"]["tiktok"][SECTION] = serde_yaml::to_value(fixture()).unwrap();
        validate_schedule(&config).unwrap();
        config["platforms"]["tiktok"][SECTION]["groups"][0]["account_ids"]
            .as_sequence_mut()
            .unwrap()
            .pop();
        assert!(validate_schedule(&config).is_err());
        config["accounts"][1]["scheduled"] = Value::Bool(false);
        validate_schedule(&config).unwrap();
    }

    #[test]
    fn keyword_roundtrip_preserves_existing_sections() {
        let before: Value = serde_yaml::from_str(YAML).unwrap();
        assert!(read(&before).unwrap().is_none());
        let mut after: Value =
            serde_yaml::from_str(&updated_yaml(YAML, fixture()).unwrap()).unwrap();
        let settings = read(&after).unwrap().unwrap();
        assert_eq!(settings.groups[0].keywords, ["skin", "face wash"]);
        assert_eq!(settings.groups[0].name, "Skin");
        assert_eq!(settings.groups[0].account_ids, ["a", "b"]);
        assert!(matches!(settings.groups[0].strategy, Strategy::RoundRobin));
        after["platforms"]["tiktok"]
            .as_mapping_mut()
            .unwrap()
            .remove(SECTION);
        assert_eq!(after, before);
    }

    #[test]
    fn invalid_bindings_or_parameters_never_save() {
        for id in ["a", "c", "missing"] {
            let mut payload = fixture();
            payload.groups[0].account_ids.push(id.to_string());
            assert!(updated_yaml(YAML, payload).is_err());
        }
        let mut payload = fixture();
        payload.groups[0].keywords = vec![" ".into()];
        assert!(updated_yaml(YAML, payload).is_err());
        let mut payload = fixture();
        payload.duration_minutes = [4.0, 1.0];
        assert!(updated_yaml(YAML, payload).is_err());
        let mut payload = fixture();
        payload.comment.probability = 1.01;
        assert!(updated_yaml(YAML, payload).is_err());
    }

    #[test]
    fn account_removal_clears_only_its_binding() {
        let mut cfg: Value = serde_yaml::from_str(&updated_yaml(YAML, fixture()).unwrap()).unwrap();
        cfg["accounts"].as_sequence_mut().unwrap().remove(0);
        remove_stale_bindings(&mut cfg);
        assert_eq!(read(&cfg).unwrap().unwrap().groups[0].account_ids, ["b"]);
    }
}
