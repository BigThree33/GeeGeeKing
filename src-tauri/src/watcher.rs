use notify::{Event, RecursiveMode, Watcher};
use std::{
    ffi::OsStr,
    fs,
    path::{Path, PathBuf},
    sync::{
        mpsc,
        Arc, Mutex,
    },
    thread,
    time::Duration,
};
use tauri::{AppHandle, Emitter};

use crate::reminder::ReminderController;

pub const TODOS_CHANGED_EVENT: &str = "geegeeking://todos-changed";
const DEBOUNCE_WINDOW: Duration = Duration::from_millis(150);

/// 记录当前进程最近一次读取或写入 `todos.json` 的字节快照，
/// 用于过滤自身写入产生的目录变更事件，避免前端浇水动画期间被重复刷新打断。
#[derive(Clone, Default)]
pub struct FileSnapshotTracker {
    last_bytes: Arc<Mutex<Option<Vec<u8>>>>,
}

impl FileSnapshotTracker {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn record_current_file(&self, path: &Path) {
        let bytes = fs::read(path).ok();
        if let Ok(mut guard) = self.last_bytes.lock() {
            *guard = bytes;
        }
    }

    /// 若磁盘最新字节与上次记录不同，则更新快照并返回 `true`（代表发生外部进程变更）。
    pub fn check_external_modification(&self, path: &Path) -> bool {
        let current = match fs::read(path) {
            Ok(data) => Some(data),
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => None,
            Err(_) => return false,
        };
        if let Ok(mut guard) = self.last_bytes.lock() {
            if *guard != current {
                *guard = current;
                return true;
            }
        }
        false
    }
}

fn event_touches_todos_file(event: &Event, target_file_name: &OsStr) -> bool {
    event
        .paths
        .iter()
        .any(|p| p.file_name() == Some(target_file_name))
}

pub fn spawn_todos_watcher(
    app: AppHandle,
    todos_path: PathBuf,
    tracker: FileSnapshotTracker,
    reminder_wake: ReminderController,
) {
    let Some(watch_dir) = todos_path.parent().map(Path::to_path_buf) else {
        return;
    };
    let Some(target_name) = todos_path.file_name().map(OsStr::to_os_string) else {
        return;
    };
    let _ = fs::create_dir_all(&watch_dir);
    tracker.record_current_file(&todos_path);

    thread::spawn(move || {
        let (tx, rx) = mpsc::channel::<()>();
        let target_for_cb = target_name.clone();

        let mut watcher = match notify::recommended_watcher(move |res: notify::Result<Event>| {
            if let Ok(event) = res {
                if event_touches_todos_file(&event, &target_for_cb) {
                    let _ = tx.send(());
                }
            }
        }) {
            Ok(w) => w,
            Err(_) => return,
        };

        if watcher
            .watch(&watch_dir, RecursiveMode::NonRecursive)
            .is_err()
        {
            return;
        }

        while let Ok(()) = rx.recv() {
            // 尾随防抖：合并短时间内的 tmp 创建 + rename 连续文件系统事件。
            while let Ok(()) = rx.recv_timeout(DEBOUNCE_WINDOW) {}
            if tracker.check_external_modification(&todos_path) {
                reminder_wake.wake();
                let _ = app.emit(TODOS_CHANGED_EVENT, ());
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn snapshot_tracker_ignores_identical_content_and_detects_external_changes() {
        let dir = std::env::temp_dir().join(format!(
            "geegeeking-watcher-test-{}",
            std::process::id()
        ));
        let _ = fs::create_dir_all(&dir);
        let file = dir.join("todos.json");
        fs::write(&file, b"{\"version\":2,\"todos\":[]}").unwrap();

        let tracker = FileSnapshotTracker::new();
        tracker.record_current_file(&file);

        // 内容未变（例如自身刚保存完触发的延迟通知）不应误判为外部变更
        assert!(!tracker.check_external_modification(&file));

        // 外部进程修改了文件字节后应返回 true，并更新基线
        fs::write(&file, b"{\"version\":2,\"todos\":[{\"id\":\"1\"}]}").unwrap();
        assert!(tracker.check_external_modification(&file));
        assert!(!tracker.check_external_modification(&file));

        let _ = fs::remove_dir_all(&dir);
    }
}
