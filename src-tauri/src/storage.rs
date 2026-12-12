use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File, OpenOptions},
    io::{self, Write},
    path::Path,
    time::{SystemTime, UNIX_EPOCH},
};

const MAX_JS_TIMESTAMP_MS: u64 = 8_640_000_000_000_000;
const MAX_TITLE_CHARS: usize = 200;

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Todo {
    pub id: String,
    pub title: String,
    pub deadline: u64,
    pub completed: bool,
    // 旧版没有完成时间，读取时保留空值，不把旧记录误算为当天完成。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub completed_at: Option<u64>,
    #[serde(default)]
    pub dismissed: bool,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum TodoChange {
    Add {
        id: String,
        title: String,
        deadline: u64,
    },
    Complete {
        id: String,
    },
    Dismiss {
        id: String,
    },
}

pub fn current_time_millis() -> Result<u64, String> {
    let elapsed = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|error| format!("无法读取系统时间：{error}"))?;
    u64::try_from(elapsed.as_millis()).map_err(|error| format!("系统时间超出范围：{error}"))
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

fn read_todos_raw(path: &Path) -> Result<Vec<Todo>, String> {
    match fs::read(path) {
        Ok(data) => {
            serde_json::from_slice(&data).map_err(|error| format!("待办文件无法解析：{error}"))
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(error) => Err(format!("无法读取待办：{error}")),
    }
}

pub fn list_todos_at(path: &Path) -> Result<Vec<Todo>, String> {
    let lock = open_lock_file(path)?;
    // 读路径使用共享锁，与写入排他锁对称，防止 Windows 重命名冲突。
    lock.lock_shared()
        .map_err(|error| format!("无法锁定待办：{error}"))?;
    read_todos_raw(path)
}

fn save_todos(path: &Path, todos: &[Todo]) -> Result<(), String> {
    let data =
        serde_json::to_vec_pretty(todos).map_err(|error| format!("无法转换待办：{error}"))?;
    // 写入前尽力保留一份滚动备份，便于异常损坏时手工恢复。
    if path.exists() {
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

fn validate_title(raw: &str) -> Result<String, String> {
    let title = raw.trim();
    if title.is_empty() {
        return Err("请输入事项名称".into());
    }
    if title.chars().count() > MAX_TITLE_CHARS {
        return Err(format!("事项名称不能超过 {MAX_TITLE_CHARS} 个字符"));
    }
    Ok(title.into())
}

fn validate_future_deadline(deadline: u64, now: u64) -> Result<(), String> {
    if deadline > MAX_JS_TIMESTAMP_MS {
        return Err("截止时间超出有效范围".into());
    }
    if deadline <= now {
        return Err("截止时间必须晚于当前时间".into());
    }
    Ok(())
}

pub fn update_todos_at(path: &Path, change: TodoChange) -> Result<Vec<Todo>, String> {
    let lock = open_lock_file(path)?;
    // 锁定读改写全过程，避免并发写入互相覆盖。
    lock.lock()
        .map_err(|error| format!("无法锁定待办：{error}"))?;

    let mut todos = read_todos_raw(path)?;
    match change {
        TodoChange::Add {
            id,
            title,
            deadline,
        } => {
            if id.trim().is_empty() {
                return Err("待办标识不能为空".into());
            }
            let title = validate_title(&title)?;
            validate_future_deadline(deadline, current_time_millis()?)?;
            if todos.iter().any(|todo| todo.id == id) {
                return Ok(todos);
            }
            todos.push(Todo {
                id,
                title,
                deadline,
                completed: false,
                completed_at: None,
                dismissed: false,
            });
        }
        TodoChange::Complete { id } => {
            let todo = todos
                .iter_mut()
                .find(|todo| todo.id == id)
                .ok_or("找不到这条待办")?;
            if todo.completed {
                return Ok(todos);
            }
            todo.completed_at = Some(current_time_millis()?);
            todo.completed = true;
        }
        TodoChange::Dismiss { id } => {
            let todo = todos
                .iter_mut()
                .find(|todo| todo.id == id)
                .ok_or("找不到这条待办")?;
            if todo.dismissed {
                return Ok(todos);
            }
            // 关闭仅影响木堆展示，保留待办及其原有完成状态。
            todo.dismissed = true;
        }
    }
    save_todos(path, &todos)?;
    Ok(todos)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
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
                "geegeeking-test-{}-{}-{}",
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
    fn updates_legacy_todos_without_inventing_completion_dates() {
        let tmp = TempTodos::new();
        fs::write(
            &tmp.path,
            r#"[
                {"id":"legacy","title":"Legacy","deadline":1,"completed":true},
                {"id":"pending","title":"Pending","deadline":2,"completed":false}
            ]"#,
        )
        .unwrap();

        let todos = update_todos_at(
            &tmp.path,
            TodoChange::Complete {
                id: "legacy".into(),
            },
        )
        .unwrap();
        assert_eq!(todos[0].completed_at, None);
        assert!(!todos[1].dismissed);

        let complete = serde_json::from_str(r#"{"kind":"complete","id":"pending"}"#).unwrap();
        let todos = update_todos_at(&tmp.path, complete).unwrap();
        let completed_at = todos[1].completed_at.unwrap();
        assert!(completed_at > 0);

        let dismiss = serde_json::from_str(r#"{"kind":"dismiss","id":"pending"}"#).unwrap();
        update_todos_at(&tmp.path, dismiss).unwrap();

        let stored: serde_json::Value =
            serde_json::from_slice(&fs::read(&tmp.path).unwrap()).unwrap();
        assert!(stored[0].get("completedAt").is_none());
        assert_eq!(stored[1]["completed"], true);
        assert_eq!(stored[1]["completedAt"], completed_at);
        assert_eq!(stored[1]["dismissed"], true);
        assert!(tmp.path.with_extension("bak").exists());
    }

    #[test]
    fn validates_add_inputs_and_idempotency() {
        let tmp = TempTodos::new();
        let future = current_time_millis().unwrap() + 3_600_000;

        assert!(update_todos_at(
            &tmp.path,
            TodoChange::Add {
                id: " ".into(),
                title: "test".into(),
                deadline: future,
            },
        )
        .is_err());

        assert!(update_todos_at(
            &tmp.path,
            TodoChange::Add {
                id: "1".into(),
                title: "   ".into(),
                deadline: future,
            },
        )
        .is_err());

        assert!(update_todos_at(
            &tmp.path,
            TodoChange::Add {
                id: "1".into(),
                title: "x".repeat(MAX_TITLE_CHARS + 1),
                deadline: future,
            },
        )
        .is_err());

        let range_err = update_todos_at(
            &tmp.path,
            TodoChange::Add {
                id: "1".into(),
                title: "valid".into(),
                deadline: MAX_JS_TIMESTAMP_MS + 1,
            },
        )
        .unwrap_err();
        assert!(range_err.contains("超出有效范围"));

        assert!(update_todos_at(
            &tmp.path,
            TodoChange::Add {
                id: "1".into(),
                title: "valid".into(),
                deadline: 1,
            },
        )
        .is_err());

        let added = update_todos_at(
            &tmp.path,
            TodoChange::Add {
                id: "dup".into(),
                title: "  hello  ".into(),
                deadline: future,
            },
        )
        .unwrap();
        assert_eq!(added.len(), 1);
        assert_eq!(added[0].title, "hello");

        let duplicate = update_todos_at(
            &tmp.path,
            TodoChange::Add {
                id: "dup".into(),
                title: "other".into(),
                deadline: future,
            },
        )
        .unwrap();
        assert_eq!(duplicate.len(), 1);
        assert_eq!(duplicate[0].title, "hello");
    }

    #[test]
    fn list_todos_handles_missing_and_corrupted_files() {
        let tmp = TempTodos::new();
        assert!(list_todos_at(&tmp.path).unwrap().is_empty());

        fs::write(&tmp.path, b"{not valid json").unwrap();
        assert!(list_todos_at(&tmp.path).is_err());
    }

    #[test]
    fn returns_error_when_target_id_missing() {
        let tmp = TempTodos::new();
        assert!(update_todos_at(
            &tmp.path,
            TodoChange::Complete {
                id: "missing".into(),
            },
        )
        .is_err());
        assert!(update_todos_at(
            &tmp.path,
            TodoChange::Dismiss {
                id: "missing".into(),
            },
        )
        .is_err());
    }
}
