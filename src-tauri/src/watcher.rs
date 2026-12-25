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
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_notification::NotificationExt;

use crate::{
    ai_attention::{
        diff_attention, format_attention_notification, snapshot_attention, AiAlertSwitch,
    },
    reminder::ReminderController,
    storage::list_todos_at,
    tray::refresh_tray_tooltip,
};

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

/// 主窗口可见、未最小化且处于前台时，用户已能直接看到木头状态，无需额外系统通知。
fn main_window_is_active(app: &AppHandle) -> bool {
    app.get_webview_window("main")
        .map(|w| {
            w.is_visible().unwrap_or(false)
                && !w.is_minimized().unwrap_or(false)
                && w.is_focused().unwrap_or(false)
        })
        .unwrap_or(false)
}

pub fn spawn_todos_watcher(
    app: AppHandle,
    todos_path: PathBuf,
    tracker: FileSnapshotTracker,
    reminder_wake: ReminderController,
    ai_alerts: AiAlertSwitch,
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
        // 以启动时的状态为基线，避免把已有的待处理任务在启动瞬间重复通知。
        let mut attention = list_todos_at(&todos_path)
            .map(|todos| snapshot_attention(&todos))
            .unwrap_or_default();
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

            // 桌面端自身只会把任务改回 doing / done，进入 waiting_you / review 只可能来自 AI，
            // 因此每次文件变化都刷新基线，确保「打回后再次提交」能重新提醒。
            if let Ok(todos) = list_todos_at(&todos_path) {
                let events = diff_attention(&attention, &todos);
                attention = snapshot_attention(&todos);
                refresh_tray_tooltip(&app, &todos);
                if !events.is_empty() && ai_alerts.is_enabled() && !main_window_is_active(&app) {
                    for event in &events {
                        let (title, body) = format_attention_notification(event);
                        let _ = app.notification().builder().title(title).body(body).show();
                    }
                }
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
