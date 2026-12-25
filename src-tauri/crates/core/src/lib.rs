use chrono::{DateTime, Datelike, Duration as ChronoDuration, FixedOffset, Local, NaiveDate, NaiveDateTime, NaiveTime, TimeZone};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    fs::{self, File, OpenOptions},
    io::{self, Write},
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

pub const APP_IDENTIFIER: &str = "com.gegeeking.app";
pub const STORE_VERSION: u32 = 2;
pub const MAX_JS_TIMESTAMP_MS: u64 = 8_640_000_000_000_000;
pub const MAX_TITLE_CHARS: usize = 200;
pub const OWNER_ME: &str = "me";

fn default_owner() -> String {
    OWNER_ME.to_string()
}

fn default_status() -> TodoStatus {
    TodoStatus::Doing
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum TodoStatus {
    Doing,
    WaitingYou,
    Review,
    Done,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskSource {
    pub agent: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cwd: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewSubmission {
    pub summary: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub evidence: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Todo {
    pub id: String,
    pub title: String,
    /// 一级任务必须包含截止时间；二级子任务固定为 None。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub deadline: Option<u64>,
    pub completed: bool,
    // 旧版没有完成时间，读取时保留空值，不把旧记录误算为当天完成。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub completed_at: Option<u64>,
    #[serde(default)]
    pub dismissed: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent_id: Option<String>,
    #[serde(default = "default_status")]
    pub status: TodoStatus,
    #[serde(default = "default_owner")]
    pub owner: String,
    #[serde(default)]
    pub order: i32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<TaskSource>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub review: Option<ReviewSubmission>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub created_at: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TodoStore {
    pub version: u32,
    pub todos: Vec<Todo>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NewChildSpec {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub owner: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum TodoChange {
    Add {
        id: String,
        title: String,
        deadline: u64,
        #[serde(default)]
        owner: Option<String>,
        #[serde(default)]
        source: Option<TaskSource>,
        #[serde(default)]
        children: Vec<NewChildSpec>,
    },
    #[serde(rename_all = "camelCase")]
    AddChild {
        id: String,
        parent_id: String,
        title: String,
        #[serde(default)]
        owner: Option<String>,
    },
    Edit {
        id: String,
        title: String,
        #[serde(default)]
        deadline: Option<u64>,
    },
    DetachChild {
        id: String,
    },
    Complete {
        id: String,
        #[serde(default)]
        cascade: bool,
    },
    Uncomplete {
        id: String,
    },
    UncompleteMany {
        ids: Vec<String>,
    },
    #[serde(rename_all = "camelCase")]
    RequestUser {
        parent_id: String,
        child_id: String,
        title: String,
    },
    #[serde(rename_all = "camelCase")]
    ResolveWaiting {
        parent_id: String,
    },
    SetWaiting {
        id: String,
    },
    SubmitForReview {
        id: String,
        summary: String,
        #[serde(default)]
        evidence: Option<String>,
    },
    RejectReview {
        id: String,
    },
    Dismiss {
        id: String,
    },
    Restore {
        id: String,
    },
    DismissMany {
        ids: Vec<String>,
    },
    RestoreMany {
        ids: Vec<String>,
    },
    Delete {
        id: String,
    },
}

#[derive(Deserialize)]
#[serde(untagged)]
enum RawStoreFile {
    V2(TodoStore),
    V1(Vec<Todo>),
}

struct LoadedStore {
    todos: Vec<Todo>,
    was_legacy_v1: bool,
}

pub fn normalize_owner(raw: Option<&str>) -> String {
    let trimmed = raw.unwrap_or(OWNER_ME).trim().to_ascii_lowercase();
    if trimmed.is_empty() {
        OWNER_ME.to_string()
    } else {
        trimmed
    }
}

pub fn is_ai_owner(owner: &str) -> bool {
    normalize_owner(Some(owner)) != OWNER_ME
}

pub fn default_data_dir() -> Result<PathBuf, String> {
    if let Some(custom) = std::env::var_os("GEEGEEKING_DATA_DIR") {
        let path = PathBuf::from(custom);
        if !path.as_os_str().is_empty() {
            return Ok(path);
        }
    }
    dirs::data_dir()
        .map(|dir| dir.join(APP_IDENTIFIER))
        .ok_or_else(|| "无法定位应用数据目录".to_string())
}

pub fn default_todos_path() -> Result<PathBuf, String> {
    default_data_dir().map(|dir| dir.join("todos.json"))
}

pub fn current_time_millis() -> Result<u64, String> {
    let elapsed = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|error| format!("无法读取系统时间：{error}"))?;
    u64::try_from(elapsed.as_millis()).map_err(|error| format!("系统时间超出范围：{error}"))
}

/// 按本机时区计算 AI 未显式传入截止时间时的默认值：
/// - 18:30 之前新增 -> 当天 18:30:00
/// - 18:30 及之后新增 -> 当天 24:00:00（即次日 00:00:00）
pub fn default_ai_deadline_millis(now_ms: u64) -> Result<u64, String> {
    let now_i64 = i64::try_from(now_ms).map_err(|_| "当前时间超出范围".to_string())?;
    let local_now = Local
        .timestamp_millis_opt(now_i64)
        .single()
        .ok_or_else(|| "无法解析本机时区时间".to_string())?;
    default_ai_deadline_for_datetime(local_now)
}

pub fn default_ai_deadline_for_datetime<Tz: TimeZone>(now_dt: DateTime<Tz>) -> Result<u64, String> {
    let tz = now_dt.timezone();
    let today = now_dt.date_naive();
    let evening_naive = today
        .and_hms_opt(18, 30, 0)
        .ok_or_else(|| "无法构造 18:30 时间".to_string())?;
    let evening_dt = resolve_local_naive(&tz, evening_naive)?;

    let target_dt = if now_dt < evening_dt {
        evening_dt
    } else {
        let tomorrow = today
            .succ_opt()
            .ok_or_else(|| "日期超出有效范围".to_string())?;
        let midnight_naive = tomorrow
            .and_hms_opt(0, 0, 0)
            .ok_or_else(|| "无法构造 24:00 时间".to_string())?;
        resolve_local_naive(&tz, midnight_naive)?
    };

    u64::try_from(target_dt.timestamp_millis()).map_err(|_| "计算的默认截止时间无效".to_string())
}

fn resolve_local_naive<Tz: TimeZone>(tz: &Tz, naive: NaiveDateTime) -> Result<DateTime<Tz>, String> {
    tz.from_local_datetime(&naive)
        .earliest()
        .or_else(|| tz.from_local_datetime(&naive).latest())
        .ok_or_else(|| "无法将本地时间映射到当前时区".to_string())
}

pub fn format_local_iso(ts_ms: u64) -> String {
    if let Ok(ms) = i64::try_from(ts_ms) {
        if let Some(dt) = Local.timestamp_millis_opt(ms).single() {
            return dt.to_rfc3339();
        }
    }
    ts_ms.to_string()
}

/// 解析 AI 或 CLI 传入的截止时间字符串：
/// 支持带时区 RFC3339 / ISO 8601（秒可选）、本机无时区时间、末尾 `24:00`、纯日期（默认当天 18:30）及毫秒时间戳。
pub fn parse_deadline_str(raw: &str) -> Result<u64, String> {
    let text = raw.trim();
    if text.is_empty() {
        return Err("截止时间不能为空".into());
    }

    if text.chars().all(|ch| ch.is_ascii_digit()) && text.len() >= 10 {
        let val: u64 = text
            .parse()
            .map_err(|_| "截止时间戳格式无效".to_string())?;
        let ms = if text.len() == 10 { val * 1_000 } else { val };
        return Ok(ms);
    }

    // 标准 RFC3339（含秒与时区）
    if let Ok(dt) = DateTime::parse_from_rfc3339(text) {
        return u64::try_from(dt.timestamp_millis())
            .map_err(|_| "截止时间不能早于 1970 年".to_string());
    }

    // 处理可能省略秒但带时区偏移的 ISO 字符串，例如 2026-12-25T18:30+08:00 或 2026-12-25T18:30Z
    if let Some(normalized) = normalize_iso_missing_seconds(text) {
        if let Ok(dt) = DateTime::parse_from_rfc3339(&normalized) {
            return u64::try_from(dt.timestamp_millis())
                .map_err(|_| "截止时间不能早于 1970 年".to_string());
        }
    }

    // 处理 24:00（例如 2026-12-25T24:00 / 2026-12-25 24:00 / 2026-12-25T24:00:00+08:00）
    if let Some(ms) = try_parse_24_hour_midnight(text)? {
        return Ok(ms);
    }

    // 无时区本地日期时间
    for fmt in [
        "%Y-%m-%dT%H:%M:%S",
        "%Y-%m-%d %H:%M:%S",
        "%Y-%m-%dT%H:%M",
        "%Y-%m-%d %H:%M",
        "%Y/%m/%d %H:%M:%S",
        "%Y/%m/%d %H:%M",
    ] {
        if let Ok(naive) = NaiveDateTime::parse_from_str(text, fmt) {
            let dt = resolve_local_naive(&Local, naive)?;
            return u64::try_from(dt.timestamp_millis())
                .map_err(|_| "截止时间不能早于 1970 年".to_string());
        }
    }

    // 纯日期（默认当天 18:30）
    for fmt in ["%Y-%m-%d", "%Y/%m/%d"] {
        if let Ok(date) = NaiveDate::parse_from_str(text, fmt) {
            let naive = date
                .and_time(NaiveTime::from_hms_opt(18, 30, 0).unwrap());
            let dt = resolve_local_naive(&Local, naive)?;
            return u64::try_from(dt.timestamp_millis())
                .map_err(|_| "截止时间不能早于 1970 年".to_string());
        }
    }

    Err(format!(
        "无法解析截止时间「{text}」，请使用 ISO 8601 格式（如 2026-12-25T18:30:00+08:00）"
    ))
}

fn normalize_iso_missing_seconds(text: &str) -> Option<String> {
    if let Some(prefix) = text.strip_suffix('Z').or_else(|| text.strip_suffix('z')) {
        if prefix.len() == 16 && prefix.as_bytes().get(10) == Some(&b'T') {
            return Some(format!("{prefix}:00Z"));
        }
    }
    if text.len() == 22 && (text.as_bytes().get(16) == Some(&b'+') || text.as_bytes().get(16) == Some(&b'-')) {
        let (head, offset) = text.split_at(16);
        return Some(format!("{head}:00{offset}"));
    }
    None
}

fn try_parse_24_hour_midnight(text: &str) -> Result<Option<u64>, String> {
    let sep_idx = text.find('T').or_else(|| text.find(' '));
    let Some(idx) = sep_idx else {
        return Ok(None);
    };
    let date_part = &text[..idx];
    let rest = text[idx + 1..].trim();
    let suffix = if let Some(s) = rest.strip_prefix("24:00:00") {
        s
    } else if let Some(s) = rest.strip_prefix("24:00") {
        s
    } else {
        return Ok(None);
    };

    let date = NaiveDate::parse_from_str(date_part, "%Y-%m-%d")
        .or_else(|_| NaiveDate::parse_from_str(date_part, "%Y/%m/%d"))
        .map_err(|_| format!("日期部分无效：{date_part}"))?;
    let next_day = date
        .succ_opt()
        .ok_or_else(|| "日期超出有效范围".to_string())?;
    let midnight = next_day.and_hms_opt(0, 0, 0).unwrap();

    if suffix.is_empty() {
        let dt = resolve_local_naive(&Local, midnight)?;
        let ms = u64::try_from(dt.timestamp_millis())
            .map_err(|_| "截止时间不能早于 1970 年".to_string())?;
        return Ok(Some(ms));
    }

    if suffix.eq_ignore_ascii_case("z") {
        let offset = FixedOffset::east_opt(0).unwrap();
        let dt = offset.from_utc_datetime(&midnight);
        let ms = u64::try_from(dt.timestamp_millis())
            .map_err(|_| "截止时间不能早于 1970 年".to_string())?;
        return Ok(Some(ms));
    }

    if let Ok(offset) = suffix.parse::<FixedOffset>() {
        let dt = resolve_local_naive(&offset, midnight)?;
        let ms = u64::try_from(dt.timestamp_millis())
            .map_err(|_| "截止时间不能早于 1970 年".to_string())?;
        return Ok(Some(ms));
    }

    let _ = ChronoDuration::zero();
    let _ = date.year();
    Ok(None)
}

fn open_lock_file(path: &Path) -> Result<File, String> {
    let dir = path.parent().ok_or("无法定位待办文件夹")?;
    fs::create_dir_all(dir).map_err(|error| format!("无法创建待办文件夹：{error}"))?;
    OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(path.with_extension("lock"))
        .map_err(|error| format!("无法打开待办锁：{error}"))
}

fn normalize_loaded_todos(mut todos: Vec<Todo>) -> Result<Vec<Todo>, String> {
    for todo in &mut todos {
        todo.owner = normalize_owner(Some(&todo.owner));
        if todo.parent_id.is_some() {
            // 子任务固定无截止时间。
            todo.deadline = None;
        } else if todo.deadline.is_none() {
            return Err(format!("一级待办「{}」缺少截止时间", todo.title));
        }

        if todo.completed {
            todo.status = TodoStatus::Done;
        } else if todo.status == TodoStatus::Done {
            todo.status = TodoStatus::Doing;
        }
    }
    Ok(todos)
}

fn read_store_raw(path: &Path) -> Result<LoadedStore, String> {
    match fs::read(path) {
        Ok(data) => {
            let parsed: RawStoreFile = serde_json::from_slice(&data)
                .map_err(|error| format!("待办文件无法解析：{error}"))?;
            match parsed {
                RawStoreFile::V2(store) => {
                    if store.version > STORE_VERSION {
                        return Err(format!(
                            "待办数据版本 ({}) 高于当前程序支持版本 ({STORE_VERSION})",
                            store.version
                        ));
                    }
                    Ok(LoadedStore {
                        todos: normalize_loaded_todos(store.todos)?,
                        was_legacy_v1: false,
                    })
                }
                RawStoreFile::V1(todos) => Ok(LoadedStore {
                    todos: normalize_loaded_todos(todos)?,
                    was_legacy_v1: true,
                }),
            }
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(LoadedStore {
            todos: Vec::new(),
            was_legacy_v1: false,
        }),
        Err(error) => Err(format!("无法读取待办：{error}")),
    }
}

pub fn list_todos_at(path: &Path) -> Result<Vec<Todo>, String> {
    let lock = open_lock_file(path)?;
    // 读路径使用共享锁，与写入排他锁对称，防止 Windows 重命名冲突。
    lock.lock_shared()
        .map_err(|error| format!("无法锁定待办：{error}"))?;
    Ok(read_store_raw(path)?.todos)
}

pub fn read_store_at(path: &Path) -> Result<TodoStore, String> {
    Ok(TodoStore {
        version: STORE_VERSION,
        todos: list_todos_at(path)?,
    })
}

fn save_store(path: &Path, todos: &[Todo], was_legacy_v1: bool) -> Result<(), String> {
    let store = TodoStore {
        version: STORE_VERSION,
        todos: todos.to_vec(),
    };
    let data =
        serde_json::to_vec_pretty(&store).map_err(|error| format!("无法转换待办：{error}"))?;

    if path.exists() {
        // 首次从旧版 v1 升级写入时，额外保留一份一次性 v1 备份。
        if was_legacy_v1 {
            let v1_backup = path.with_extension("v1.bak");
            if !v1_backup.exists() {
                let _ = fs::copy(path, v1_backup);
            }
        }
        let _ = fs::copy(path, path.with_extension("bak"));
    }

    // 写完并刷盘关闭同目录临时文件后再替换，失败时清理临时文件。
    let temporary = path.with_extension("tmp");
    let write = || -> io::Result<()> {
        let mut file = File::create(&temporary)?;
        file.write_all(&data)?;
        file.sync_all()?;
        drop(file);
        fs::rename(&temporary, path)
    };

    write().map_err(|error| {
        let _ = fs::remove_file(&temporary);
        format!("无法保存待办：{error}")
    })
}

pub fn validate_title(raw: &str) -> Result<String, String> {
    let title = raw.trim();
    if title.is_empty() {
        return Err("请输入事项名称".into());
    }
    if title.chars().count() > MAX_TITLE_CHARS {
        return Err(format!("事项名称不能超过 {MAX_TITLE_CHARS} 个字符"));
    }
    Ok(title.into())
}

pub fn validate_future_deadline(deadline: u64, now: u64) -> Result<(), String> {
    if deadline > MAX_JS_TIMESTAMP_MS {
        return Err("截止时间超出有效范围".into());
    }
    if deadline <= now {
        return Err("截止时间必须晚于当前时间".into());
    }
    Ok(())
}

fn next_root_order(todos: &[Todo]) -> i32 {
    todos
        .iter()
        .filter(|t| t.parent_id.is_none())
        .map(|t| t.order)
        .max()
        .map_or(0, |max_order| max_order + 1)
}

fn next_child_order(todos: &[Todo], parent_id: &str) -> i32 {
    todos
        .iter()
        .filter(|t| t.parent_id.as_deref() == Some(parent_id))
        .map(|t| t.order)
        .max()
        .map_or(0, |max_order| max_order + 1)
}

/// 当用户自建父柴堆下的非已收起子任务全部完成（且至少存在 1 个子任务）时，自动完成父柴堆。
fn maybe_autocomplete_self_parent(todos: &mut [Todo], parent_id: &str, now: u64) {
    let mut active_child_count = 0usize;
    let mut all_done = true;
    let mut has_uncompleted_me_child = false;

    for child in todos.iter() {
        if child.parent_id.as_deref() == Some(parent_id) && !child.dismissed {
            active_child_count += 1;
            if !child.completed {
                all_done = false;
                if !is_ai_owner(&child.owner) {
                    has_uncompleted_me_child = true;
                }
            }
        }
    }

    let Some(parent) = todos.iter_mut().find(|t| t.id == parent_id) else {
        return;
    };

    // AI 任务下的火种子事项已完成时，自动解除 waiting_you 回到 doing。
    if parent.status == TodoStatus::WaitingYou && !has_uncompleted_me_child && !parent.completed {
        parent.status = TodoStatus::Doing;
    }

    if !is_ai_owner(&parent.owner) && active_child_count > 0 && all_done && !parent.completed {
        parent.completed = true;
        parent.completed_at = Some(now);
        parent.status = TodoStatus::Done;
    }
}

/// 当父柴堆下重新出现未完成子任务时，若父任务处于已完成或待验收态，则自动重燃回进行中。
fn reopen_parent_if_needed(todos: &mut [Todo], parent_id: &str) {
    if let Some(parent) = todos.iter_mut().find(|t| t.id == parent_id) {
        if parent.completed || parent.status == TodoStatus::Done || parent.status == TodoStatus::Review {
            parent.completed = false;
            parent.completed_at = None;
            parent.dismissed = false;
            parent.status = TodoStatus::Doing;
        }
    }
}

pub fn update_todos_at(path: &Path, change: TodoChange) -> Result<Vec<Todo>, String> {
    let lock = open_lock_file(path)?;
    // 锁定读改写全过程，避免并发写入互相覆盖。
    lock.lock()
        .map_err(|error| format!("无法锁定待办：{error}"))?;

    let loaded = read_store_raw(path)?;
    let mut todos = loaded.todos;
    let now = current_time_millis()?;

    match change {
        TodoChange::Add {
            id,
            title,
            deadline,
            owner,
            source,
            children,
        } => {
            let clean_id = id.trim().to_string();
            if clean_id.is_empty() {
                return Err("待办标识不能为空".into());
            }
            let title = validate_title(&title)?;
            validate_future_deadline(deadline, now)?;
            if todos.iter().any(|todo| todo.id == clean_id) {
                return Ok(todos);
            }

            let parent_owner = normalize_owner(owner.as_deref());
            let mut validated_children = Vec::with_capacity(children.len());
            let mut seen_ids: HashSet<String> = todos.iter().map(|t| t.id.clone()).collect();
            seen_ids.insert(clean_id.clone());

            for spec in children {
                let child_id = spec.id.trim().to_string();
                if child_id.is_empty() {
                    return Err("子任务标识不能为空".into());
                }
                if !seen_ids.insert(child_id.clone()) {
                    return Err("子任务标识重复".into());
                }
                let child_title = validate_title(&spec.title)?;
                let child_owner = spec
                    .owner
                    .as_deref()
                    .map(|o| normalize_owner(Some(o)))
                    .unwrap_or_else(|| parent_owner.clone());
                validated_children.push((child_id, child_title, child_owner));
            }

            let root_order = next_root_order(&todos);
            todos.push(Todo {
                id: clean_id.clone(),
                title,
                deadline: Some(deadline),
                completed: false,
                completed_at: None,
                dismissed: false,
                parent_id: None,
                status: TodoStatus::Doing,
                owner: parent_owner,
                order: root_order,
                source,
                review: None,
                created_at: Some(now),
            });

            for (idx, (child_id, child_title, child_owner)) in
                validated_children.into_iter().enumerate()
            {
                todos.push(Todo {
                    id: child_id,
                    title: child_title,
                    deadline: None,
                    completed: false,
                    completed_at: None,
                    dismissed: false,
                    parent_id: Some(clean_id.clone()),
                    status: TodoStatus::Doing,
                    owner: child_owner,
                    order: idx as i32,
                    source: None,
                    review: None,
                    created_at: Some(now),
                });
            }
        }
        TodoChange::AddChild {
            id,
            parent_id,
            title,
            owner,
        } => {
            let clean_id = id.trim().to_string();
            if clean_id.is_empty() {
                return Err("子任务标识不能为空".into());
            }
            let title = validate_title(&title)?;
            let parent = todos
                .iter()
                .find(|todo| todo.id == parent_id)
                .ok_or("找不到父任务")?;
            if parent.parent_id.is_some() {
                return Err("最多支持两层任务，子任务下不能再添加子任务".into());
            }
            if todos.iter().any(|todo| todo.id == clean_id) {
                return Ok(todos);
            }

            let child_owner = normalize_owner(owner.as_deref());
            let order = next_child_order(&todos, &parent_id);
            todos.push(Todo {
                id: clean_id,
                title,
                deadline: None,
                completed: false,
                completed_at: None,
                dismissed: false,
                parent_id: Some(parent_id.clone()),
                status: TodoStatus::Doing,
                owner: child_owner,
                order,
                source: None,
                review: None,
                created_at: Some(now),
            });
            reopen_parent_if_needed(&mut todos, &parent_id);
        }
        TodoChange::Edit {
            id,
            title,
            deadline,
        } => {
            let title = validate_title(&title)?;
            let todo = todos
                .iter_mut()
                .find(|todo| todo.id == id)
                .ok_or("找不到这条待办")?;
            if todo.parent_id.is_some() {
                if deadline.is_some() {
                    return Err("子任务不支持单独设置截止时间".into());
                }
                todo.title = title;
            } else {
                if let Some(next_deadline) = deadline {
                    // 仅修改标题时允许保留原有截止时间；修改截止时间时必须晚于当前时间。
                    if Some(next_deadline) != todo.deadline {
                        validate_future_deadline(next_deadline, now)?;
                        todo.deadline = Some(next_deadline);
                    }
                }
                todo.title = title;
            }
        }
        TodoChange::DetachChild { id } => {
            let child_idx = todos
                .iter()
                .position(|todo| todo.id == id)
                .ok_or("找不到这条子任务")?;
            let Some(old_parent_id) = todos[child_idx].parent_id.clone() else {
                return Err("该待办已经是独立木头".into());
            };
            let inherited_deadline = todos
                .iter()
                .find(|todo| todo.id == old_parent_id)
                .and_then(|parent| parent.deadline)
                .unwrap_or_else(|| now + 3 * 3_600_000);
            let root_order = next_root_order(&todos);

            let child = &mut todos[child_idx];
            child.parent_id = None;
            child.deadline = Some(inherited_deadline);
            child.order = root_order;

            maybe_autocomplete_self_parent(&mut todos, &old_parent_id, now);
        }
        TodoChange::Complete { id, cascade } => {
            let target_idx = todos
                .iter()
                .position(|todo| todo.id == id)
                .ok_or("找不到这条待办")?;

            if todos[target_idx].completed {
                return Ok(todos);
            }

            if let Some(parent_id) = todos[target_idx].parent_id.clone() {
                todos[target_idx].completed = true;
                todos[target_idx].completed_at = Some(now);
                todos[target_idx].status = TodoStatus::Done;
                maybe_autocomplete_self_parent(&mut todos, &parent_id, now);
            } else {
                let has_uncompleted_children = todos.iter().any(|child| {
                    child.parent_id.as_deref() == Some(id.as_str())
                        && !child.dismissed
                        && !child.completed
                });
                let is_review = todos[target_idx].status == TodoStatus::Review;
                if has_uncompleted_children && !cascade && !is_review {
                    return Err("该大任务下还有未完成的子任务，请先完成子任务或确认整堆浇灭".into());
                }
                if cascade || is_review {
                    for child in &mut todos {
                        if child.parent_id.as_deref() == Some(id.as_str()) && !child.completed {
                            child.completed = true;
                            child.completed_at = Some(now);
                            child.status = TodoStatus::Done;
                        }
                    }
                }
                todos[target_idx].completed = true;
                todos[target_idx].completed_at = Some(now);
                todos[target_idx].status = TodoStatus::Done;
            }
        }
        TodoChange::Uncomplete { id } => {
            let target_idx = todos
                .iter()
                .position(|todo| todo.id == id)
                .ok_or("找不到这条待办")?;
            if !todos[target_idx].completed
                && !todos[target_idx].dismissed
                && todos[target_idx].status == TodoStatus::Doing
            {
                return Ok(todos);
            }
            let parent_id = todos[target_idx].parent_id.clone();
            todos[target_idx].completed = false;
            todos[target_idx].completed_at = None;
            todos[target_idx].dismissed = false;
            todos[target_idx].status = TodoStatus::Doing;

            if let Some(pid) = parent_id {
                reopen_parent_if_needed(&mut todos, &pid);
            }
        }
        TodoChange::UncompleteMany { ids } => {
            let target_ids: HashSet<String> = ids.into_iter().collect();
            let mut parents_to_reopen = Vec::new();
            let mut changed = false;
            for todo in &mut todos {
                if target_ids.contains(&todo.id)
                    && (todo.completed || todo.dismissed || todo.status != TodoStatus::Doing)
                {
                    todo.completed = false;
                    todo.completed_at = None;
                    todo.dismissed = false;
                    todo.status = TodoStatus::Doing;
                    if let Some(pid) = &todo.parent_id {
                        parents_to_reopen.push(pid.clone());
                    }
                    changed = true;
                }
            }
            for pid in parents_to_reopen {
                reopen_parent_if_needed(&mut todos, &pid);
            }
            if !changed {
                return Ok(todos);
            }
        }
        TodoChange::RequestUser {
            parent_id,
            child_id,
            title,
        } => {
            let clean_child_id = child_id.trim().to_string();
            if clean_child_id.is_empty() {
                return Err("子任务标识不能为空".into());
            }
            let clean_title = validate_title(&title)?;
            let parent_idx = todos
                .iter()
                .position(|todo| todo.id == parent_id)
                .ok_or("找不到对应的主任务")?;
            if todos[parent_idx].parent_id.is_some() {
                return Err("最多支持两层任务，子任务下不能创建待用户事项".into());
            }
            if todos[parent_idx].completed {
                return Err("主任务已完成，不能再发起用户请求".into());
            }

            if !todos.iter().any(|t| t.id == clean_child_id) {
                let order = next_child_order(&todos, &parent_id);
                todos.push(Todo {
                    id: clean_child_id,
                    title: clean_title,
                    deadline: None,
                    completed: false,
                    completed_at: None,
                    dismissed: false,
                    parent_id: Some(parent_id.clone()),
                    status: TodoStatus::Doing,
                    owner: OWNER_ME.to_string(),
                    order,
                    source: None,
                    review: None,
                    created_at: Some(now),
                });
            }
            todos[parent_idx].status = TodoStatus::WaitingYou;
        }
        TodoChange::ResolveWaiting { parent_id } => {
            let parent_idx = todos
                .iter()
                .position(|todo| todo.id == parent_id)
                .ok_or("找不到对应的主任务")?;
            if todos[parent_idx].parent_id.is_some() {
                return Err("目标不是一级主任务".into());
            }
            for child in &mut todos {
                if child.parent_id.as_deref() == Some(parent_id.as_str())
                    && !child.completed
                    && !is_ai_owner(&child.owner)
                {
                    child.completed = true;
                    child.completed_at = Some(now);
                    child.status = TodoStatus::Done;
                }
            }
            if !todos[parent_idx].completed && todos[parent_idx].status == TodoStatus::WaitingYou {
                todos[parent_idx].status = TodoStatus::Doing;
            }
        }
        TodoChange::SetWaiting { id } => {
            let todo = todos
                .iter_mut()
                .find(|todo| todo.id == id)
                .ok_or("找不到这条待办")?;
            if todo.parent_id.is_some() {
                return Err("目标不是一级主任务".into());
            }
            if !todo.completed && todo.status == TodoStatus::Doing {
                todo.status = TodoStatus::WaitingYou;
            }
        }
        TodoChange::SubmitForReview {
            id,
            summary,
            evidence,
        } => {
            let clean_summary = summary.trim().to_string();
            if clean_summary.is_empty() {
                return Err("提交待验收必须填写完成摘要 summary".into());
            }
            let clean_evidence = evidence
                .map(|e| e.trim().to_string())
                .filter(|e| !e.is_empty());

            let target_idx = todos
                .iter()
                .position(|todo| todo.id == id)
                .ok_or("找不到这条待办")?;
            if todos[target_idx].parent_id.is_some() {
                return Err("子任务无需单独提交待验收，请直接完成子步骤".into());
            }
            if !is_ai_owner(&todos[target_idx].owner) {
                return Err("用户自建任务无需待验收，直接完成即可".into());
            }
            if todos[target_idx].completed {
                return Ok(todos);
            }

            let pending_children: Vec<String> = todos
                .iter()
                .filter(|child| {
                    child.parent_id.as_deref() == Some(id.as_str())
                        && !child.dismissed
                        && !child.completed
                })
                .map(|child| child.title.clone())
                .collect();

            if !pending_children.is_empty() {
                return Err(format!(
                    "还有 {} 个子任务未完成（如「{}」），请全部完成后再提交验收",
                    pending_children.len(),
                    pending_children[0]
                ));
            }

            todos[target_idx].status = TodoStatus::Review;
            todos[target_idx].review = Some(ReviewSubmission {
                summary: clean_summary,
                evidence: clean_evidence,
            });
        }
        TodoChange::RejectReview { id } => {
            let todo = todos
                .iter_mut()
                .find(|todo| todo.id == id)
                .ok_or("找不到这条待办")?;
            if todo.parent_id.is_some() {
                return Err("子任务不支持打回验收".into());
            }
            todo.completed = false;
            todo.completed_at = None;
            todo.status = TodoStatus::Doing;
            todo.review = None;
        }
        TodoChange::Dismiss { id } => {
            let target_idx = todos
                .iter()
                .position(|todo| todo.id == id)
                .ok_or("找不到这条待办")?;
            let is_parent = todos[target_idx].parent_id.is_none();
            let parent_of_child = todos[target_idx].parent_id.clone();

            let mut changed = false;
            if !todos[target_idx].dismissed {
                todos[target_idx].dismissed = true;
                changed = true;
            }
            if is_parent {
                for child in &mut todos {
                    if child.parent_id.as_deref() == Some(id.as_str()) && !child.dismissed {
                        child.dismissed = true;
                        changed = true;
                    }
                }
            } else if let Some(pid) = parent_of_child {
                maybe_autocomplete_self_parent(&mut todos, &pid, now);
            }
            if !changed {
                return Ok(todos);
            }
        }
        TodoChange::Restore { id } => {
            let target_idx = todos
                .iter()
                .position(|todo| todo.id == id)
                .ok_or("找不到这条待办")?;
            let is_parent = todos[target_idx].parent_id.is_none();
            let parent_of_child = todos[target_idx].parent_id.clone();

            let mut changed = false;
            if todos[target_idx].dismissed {
                todos[target_idx].dismissed = false;
                changed = true;
            }
            if is_parent {
                for child in &mut todos {
                    if child.parent_id.as_deref() == Some(id.as_str()) && child.dismissed {
                        child.dismissed = false;
                        changed = true;
                    }
                }
            } else if let Some(pid) = parent_of_child {
                if let Some(parent) = todos.iter_mut().find(|t| t.id == pid) {
                    if parent.dismissed {
                        parent.dismissed = false;
                        changed = true;
                    }
                }
                if !todos[target_idx].completed {
                    reopen_parent_if_needed(&mut todos, &pid);
                }
            }
            if !changed {
                return Ok(todos);
            }
        }
        TodoChange::DismissMany { ids } => {
            let target: HashSet<String> = ids.into_iter().collect();
            let mut changed = false;
            for todo in &mut todos {
                let matched = target.contains(&todo.id)
                    || todo
                        .parent_id
                        .as_ref()
                        .is_some_and(|pid| target.contains(pid));
                if matched && !todo.dismissed {
                    todo.dismissed = true;
                    changed = true;
                }
            }
            if !changed {
                return Ok(todos);
            }
        }
        TodoChange::RestoreMany { ids } => {
            let target: HashSet<String> = ids.into_iter().collect();
            let mut parents_to_restore = HashSet::new();
            let mut changed = false;
            for todo in &mut todos {
                let matched = target.contains(&todo.id)
                    || todo
                        .parent_id
                        .as_ref()
                        .is_some_and(|pid| target.contains(pid));
                if matched && todo.dismissed {
                    todo.dismissed = false;
                    if let Some(pid) = &todo.parent_id {
                        parents_to_restore.insert(pid.clone());
                    }
                    changed = true;
                }
            }
            for todo in &mut todos {
                if parents_to_restore.contains(&todo.id) && todo.dismissed {
                    todo.dismissed = false;
                    changed = true;
                }
            }
            if !changed {
                return Ok(todos);
            }
        }
        TodoChange::Delete { id } => {
            let before = todos.len();
            // 删除父任务时级联删除其下全部子任务。
            todos.retain(|todo| todo.id != id && todo.parent_id.as_deref() != Some(id.as_str()));
            if todos.len() == before {
                return Err("找不到这条待办".into());
            }
        }
    }

    save_store(path, &todos, loaded.was_legacy_v1)?;
    Ok(todos)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    static COUNTER: AtomicU64 = AtomicU64::new(0);

    struct TempTodos {
        dir: PathBuf,
        path: PathBuf,
    }

    impl TempTodos {
        fn new() -> Self {
            let seq = COUNTER.fetch_add(1, Ordering::Relaxed);
            let dir = std::env::temp_dir().join(format!(
                "geegeeking-core-test-{}-{}-{}",
                std::process::id(),
                current_time_millis().unwrap(),
                seq
            ));
            fs::create_dir_all(&dir).unwrap();
            let path = dir.join("todos.json");
            Self { dir, path }
        }
    }

    impl Drop for TempTodos {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.dir);
        }
    }

    #[test]
    fn migrates_legacy_v1_array_and_preserves_completion_semantics() {
        let tmp = TempTodos::new();
        fs::write(
            &tmp.path,
            r#"[
                {"id":"legacy","title":"Legacy","deadline":1,"completed":true},
                {"id":"pending","title":"Pending","deadline":2,"completed":false}
            ]"#,
        )
        .unwrap();

        let loaded = list_todos_at(&tmp.path).unwrap();
        assert_eq!(loaded.len(), 2);
        assert_eq!(loaded[0].status, TodoStatus::Done);
        assert_eq!(loaded[0].completed_at, None);
        assert_eq!(loaded[1].status, TodoStatus::Doing);
        assert_eq!(loaded[1].owner, "me");

        let complete: TodoChange =
            serde_json::from_str(r#"{"kind":"complete","id":"pending"}"#).unwrap();
        let todos = update_todos_at(&tmp.path, complete).unwrap();
        assert!(todos[1].completed_at.is_some());
        assert_eq!(todos[1].status, TodoStatus::Done);
        assert!(tmp.path.with_extension("v1.bak").exists());

        let stored: serde_json::Value =
            serde_json::from_slice(&fs::read(&tmp.path).unwrap()).unwrap();
        assert_eq!(stored["version"], 2);
        assert!(stored["todos"][0].get("completedAt").is_none());
        assert_eq!(stored["todos"][1]["completed"], true);
    }

    #[test]
    fn enforces_max_two_levels_and_no_child_deadline() {
        let tmp = TempTodos::new();
        let future = current_time_millis().unwrap() + 3_600_000;

        let todos = update_todos_at(
            &tmp.path,
            TodoChange::Add {
                id: "p1".into(),
                title: "父任务".into(),
                deadline: future,
                owner: None,
                source: None,
                children: vec![NewChildSpec {
                    id: "c1".into(),
                    title: "子任务一".into(),
                    owner: None,
                }],
            },
        )
        .unwrap();
        assert_eq!(todos.len(), 2);
        assert_eq!(todos[1].deadline, None);
        assert_eq!(todos[1].parent_id.as_deref(), Some("p1"));

        // 禁止给子任务再挂第三层子任务
        let third_level = update_todos_at(
            &tmp.path,
            TodoChange::AddChild {
                id: "c1-1".into(),
                parent_id: "c1".into(),
                title: "第三层".into(),
                owner: None,
            },
        );
        assert!(third_level.is_err());

        // 禁止给子任务设置截止时间
        let edit_child_deadline = update_todos_at(
            &tmp.path,
            TodoChange::Edit {
                id: "c1".into(),
                title: "子任务改名".into(),
                deadline: Some(future + 1000),
            },
        );
        assert!(edit_child_deadline.is_err());

        // 允许仅修改子任务名称
        let renamed = update_todos_at(
            &tmp.path,
            TodoChange::Edit {
                id: "c1".into(),
                title: "子任务改名".into(),
                deadline: None,
            },
        )
        .unwrap();
        assert_eq!(renamed[1].title, "子任务改名");
    }

    #[test]
    fn self_created_parent_autocompletes_without_review_and_cascades_delete() {
        let tmp = TempTodos::new();
        let future = current_time_millis().unwrap() + 3_600_000;

        update_todos_at(
            &tmp.path,
            TodoChange::Add {
                id: "p1".into(),
                title: "自建大任务".into(),
                deadline: future,
                owner: Some("me".into()),
                source: None,
                children: vec![
                    NewChildSpec {
                        id: "c1".into(),
                        title: "步骤1".into(),
                        owner: None,
                    },
                    NewChildSpec {
                        id: "c2".into(),
                        title: "步骤2".into(),
                        owner: None,
                    },
                ],
            },
        )
        .unwrap();

        let after_c1 = update_todos_at(
            &tmp.path,
            TodoChange::Complete {
                id: "c1".into(),
                cascade: false,
            },
        )
        .unwrap();
        assert!(!after_c1[0].completed);

        // 最后一个子任务完成时，自建父任务免验收直接自动完成
        let after_c2 = update_todos_at(
            &tmp.path,
            TodoChange::Complete {
                id: "c2".into(),
                cascade: false,
            },
        )
        .unwrap();
        assert!(after_c2[0].completed);
        assert_eq!(after_c2[0].status, TodoStatus::Done);

        // 重燃其中一个子任务时，父任务自动恢复进行中
        let reopened =
            update_todos_at(&tmp.path, TodoChange::Uncomplete { id: "c2".into() }).unwrap();
        assert!(!reopened[0].completed);
        assert_eq!(reopened[0].status, TodoStatus::Doing);

        // 删除父任务时连同所有子任务级联删除
        let after_del =
            update_todos_at(&tmp.path, TodoChange::Delete { id: "p1".into() }).unwrap();
        assert!(after_del.is_empty());
    }

    #[test]
    fn ai_task_requires_review_and_supports_request_user_and_reject() {
        let tmp = TempTodos::new();
        let future = current_time_millis().unwrap() + 3_600_000;

        update_todos_at(
            &tmp.path,
            TodoChange::Add {
                id: "ai1".into(),
                title: "还原 Figma 首页".into(),
                deadline: future,
                owner: Some("codex".into()),
                source: Some(TaskSource {
                    agent: "codex".into(),
                    session_id: Some("sess-1".into()),
                    cwd: Some("E:\\GeeGeeKing".into()),
                }),
                children: vec![NewChildSpec {
                    id: "s1".into(),
                    title: "搭骨架".into(),
                    owner: Some("codex".into()),
                }],
            },
        )
        .unwrap();

        // 子步骤未完成前不能提交待验收
        assert!(update_todos_at(
            &tmp.path,
            TodoChange::SubmitForReview {
                id: "ai1".into(),
                summary: "做完了".into(),
                evidence: None,
            },
        )
        .is_err());

        // 发起用户请求后进入 waiting_you，并生成归属用户的子任务
        let waiting = update_todos_at(
            &tmp.path,
            TodoChange::RequestUser {
                parent_id: "ai1".into(),
                child_id: "ask1".into(),
                title: "请提供字体授权".into(),
            },
        )
        .unwrap();
        assert_eq!(waiting[0].status, TodoStatus::WaitingYou);
        assert_eq!(waiting[2].owner, "me");

        // 完成火种子任务后自动恢复 doing
        let resumed = update_todos_at(
            &tmp.path,
            TodoChange::Complete {
                id: "ask1".into(),
                cascade: false,
            },
        )
        .unwrap();
        assert_eq!(resumed[0].status, TodoStatus::Doing);

        // 所有子任务完成后，AI 父任务不会自动变为 Done，必须经 SubmitForReview 进入 Review
        let all_steps_done = update_todos_at(
            &tmp.path,
            TodoChange::Complete {
                id: "s1".into(),
                cascade: false,
            },
        )
        .unwrap();
        assert!(!all_steps_done[0].completed);
        assert_eq!(all_steps_done[0].status, TodoStatus::Doing);

        let in_review = update_todos_at(
            &tmp.path,
            TodoChange::SubmitForReview {
                id: "ai1".into(),
                summary: "已完成全部区块还原".into(),
                evidence: Some("npm run build 通过".into()),
            },
        )
        .unwrap();
        assert_eq!(in_review[0].status, TodoStatus::Review);
        assert!(!in_review[0].completed);

        // 打回重做退回 doing
        let rejected =
            update_todos_at(&tmp.path, TodoChange::RejectReview { id: "ai1".into() }).unwrap();
        assert_eq!(rejected[0].status, TodoStatus::Doing);
        assert!(rejected[0].review.is_none());

        // 再次提交并由用户确认完成
        update_todos_at(
            &tmp.path,
            TodoChange::SubmitForReview {
                id: "ai1".into(),
                summary: "修正完毕".into(),
                evidence: None,
            },
        )
        .unwrap();
        let confirmed = update_todos_at(
            &tmp.path,
            TodoChange::Complete {
                id: "ai1".into(),
                cascade: false,
            },
        )
        .unwrap();
        assert!(confirmed[0].completed);
        assert_eq!(confirmed[0].status, TodoStatus::Done);
    }

    #[test]
    fn computes_1830_and_2400_default_ai_deadlines_and_parses_iso() {
        let tz = FixedOffset::east_opt(8 * 3600).unwrap();
        let morning = tz.with_ymd_and_hms(2026, 12, 25, 11, 20, 0).unwrap();
        let expected_1830 = tz.with_ymd_and_hms(2026, 12, 25, 18, 30, 0).unwrap();
        assert_eq!(
            default_ai_deadline_for_datetime(morning).unwrap(),
            expected_1830.timestamp_millis() as u64
        );

        // 恰好 18:30:00 及之后应落到当天 24:00（次日 00:00:00）
        let exact_1830 = tz.with_ymd_and_hms(2026, 12, 25, 18, 30, 0).unwrap();
        let night = tz.with_ymd_and_hms(2026, 12, 25, 21, 15, 0).unwrap();
        let expected_2400 = tz.with_ymd_and_hms(2026, 12, 26, 0, 0, 0).unwrap();
        assert_eq!(
            default_ai_deadline_for_datetime(exact_1830).unwrap(),
            expected_2400.timestamp_millis() as u64
        );
        assert_eq!(
            default_ai_deadline_for_datetime(night).unwrap(),
            expected_2400.timestamp_millis() as u64
        );

        // ISO 解析（含省略秒与 24:00 写法）
        assert_eq!(
            parse_deadline_str("2026-12-25T18:30+08:00").unwrap(),
            expected_1830.timestamp_millis() as u64
        );
        assert_eq!(
            parse_deadline_str("2026-12-25T24:00+08:00").unwrap(),
            expected_2400.timestamp_millis() as u64
        );
    }

    #[test]
    fn detaching_child_inherits_parent_deadline_and_autocompletes_remaining_self_pile() {
        let tmp = TempTodos::new();
        let future = current_time_millis().unwrap() + 7_200_000;

        update_todos_at(
            &tmp.path,
            TodoChange::Add {
                id: "p1".into(),
                title: "大任务".into(),
                deadline: future,
                owner: None,
                source: None,
                children: vec![
                    NewChildSpec {
                        id: "c1".into(),
                        title: "已完成子项".into(),
                        owner: None,
                    },
                    NewChildSpec {
                        id: "c2".into(),
                        title: "待拆出子项".into(),
                        owner: None,
                    },
                ],
            },
        )
        .unwrap();

        update_todos_at(
            &tmp.path,
            TodoChange::Complete {
                id: "c1".into(),
                cascade: false,
            },
        )
        .unwrap();

        let after_detach =
            update_todos_at(&tmp.path, TodoChange::DetachChild { id: "c2".into() }).unwrap();
        let c2 = after_detach.iter().find(|t| t.id == "c2").unwrap();
        assert_eq!(c2.parent_id, None);
        assert_eq!(c2.deadline, Some(future));

        let p1 = after_detach.iter().find(|t| t.id == "p1").unwrap();
        assert!(p1.completed);
    }
}
