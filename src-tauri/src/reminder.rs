use std::{
    collections::HashSet,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc::{self, RecvTimeoutError, Sender},
        Arc,
    },
    thread,
    time::Duration,
};
use tauri::AppHandle;
use tauri_plugin_notification::NotificationExt;

use crate::storage::{current_time_millis, list_todos_at, Todo, TodoStatus};

pub const REMINDER_THRESHOLD_MS: u64 = 20 * 60 * 1_000;
const MAX_CHECK_WAIT: Duration = Duration::from_secs(30);
const MIN_CHECK_WAIT: Duration = Duration::from_millis(500);

#[derive(Clone)]
pub struct ReminderController {
    wake_tx: Sender<()>,
    enabled: Arc<AtomicBool>,
}

impl ReminderController {
    pub fn wake(&self) {
        let _ = self.wake_tx.send(());
    }

    pub fn is_enabled(&self) -> bool {
        self.enabled.load(Ordering::Relaxed)
    }

    pub fn set_enabled(&self, enabled: bool) {
        self.enabled.store(enabled, Ordering::Relaxed);
        self.wake();
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DueReminder {
    pub title: String,
    pub remaining_minutes: u64,
}

fn eligible_deadline(todo: &Todo) -> Option<u64> {
    if todo.completed
        || todo.dismissed
        || todo.parent_id.is_some()
        || todo.status == TodoStatus::Review
    {
        return None;
    }
    todo.deadline
}

/// 筛选当前剩余时间严格小于 20 分钟且尚未提醒过的活跃一级待办。
/// 去重键包含 (id, deadline)，延期续柴后会随新截止时间自动重新武装提醒。
pub fn collect_due_reminders(
    todos: &[Todo],
    now: u64,
    notified: &mut HashSet<(String, u64)>,
) -> Vec<DueReminder> {
    let active_keys: HashSet<(String, u64)> = todos
        .iter()
        .filter_map(|todo| eligible_deadline(todo).map(|dl| (todo.id.clone(), dl)))
        .collect();
    notified.retain(|key| active_keys.contains(key));

    let mut due = Vec::new();
    for todo in todos {
        let Some(deadline) = eligible_deadline(todo) else {
            continue;
        };
        if deadline <= now {
            continue;
        }
        let remaining = deadline - now;
        if remaining < REMINDER_THRESHOLD_MS {
            let key = (todo.id.clone(), deadline);
            if notified.insert(key) {
                let remaining_minutes = remaining.div_ceil(60_000).max(1);
                due.push(DueReminder {
                    title: todo.title.clone(),
                    remaining_minutes,
                });
            }
        }
    }
    due
}

/// 计算距离下一次进入 20 分钟提醒窗口所需的精准等待时长（上限 30 秒兜底休眠漂移）。
pub fn compute_next_check_wait(
    todos: &[Todo],
    now: u64,
    notified: &HashSet<(String, u64)>,
) -> Duration {
    let mut soonest_ms = MAX_CHECK_WAIT.as_millis() as u64;
    for todo in todos {
        let Some(deadline) = eligible_deadline(todo) else {
            continue;
        };
        if deadline <= now {
            continue;
        }
        if notified.contains(&(todo.id.clone(), deadline)) {
            continue;
        }
        let trigger_at = deadline.saturating_sub(REMINDER_THRESHOLD_MS);
        let wait_ms = if trigger_at >= now {
            trigger_at - now + 100
        } else {
            MIN_CHECK_WAIT.as_millis() as u64
        };
        soonest_ms = soonest_ms.min(wait_ms);
    }
    Duration::from_millis(soonest_ms).clamp(MIN_CHECK_WAIT, MAX_CHECK_WAIT)
}

pub fn spawn_reminder_worker(
    app: AppHandle,
    todos_path: Option<PathBuf>,
    initial_enabled: bool,
) -> ReminderController {
    let (wake_tx, wake_rx) = mpsc::channel();
    let enabled = Arc::new(AtomicBool::new(initial_enabled));
    let enabled_worker = Arc::clone(&enabled);

    if let Some(todos_path) = todos_path {
        thread::spawn(move || {
            let mut notified: HashSet<(String, u64)> = HashSet::new();
            loop {
                let wait = match (current_time_millis(), list_todos_at(&todos_path)) {
                    (Ok(now), Ok(todos)) => {
                        if enabled_worker.load(Ordering::Relaxed) {
                            for reminder in collect_due_reminders(&todos, now, &mut notified) {
                                let body = format!(
                                    "「{}」距离截止不足 {} 分钟，快去处理吧！",
                                    reminder.title, reminder.remaining_minutes
                                );
                                let _ = app
                                    .notification()
                                    .builder()
                                    .title("GeeGeeKing · 待办即将到期")
                                    .body(body)
                                    .show();
                            }
                        }
                        compute_next_check_wait(&todos, now, &notified)
                    }
                    _ => MAX_CHECK_WAIT,
                };

                match wake_rx.recv_timeout(wait) {
                    Ok(()) | Err(RecvTimeoutError::Timeout) => continue,
                    Err(RecvTimeoutError::Disconnected) => break,
                }
            }
        });
    }

    ReminderController { wake_tx, enabled }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_todo(
        id: &str,
        title: &str,
        deadline: Option<u64>,
        completed: bool,
        dismissed: bool,
        status: TodoStatus,
        parent_id: Option<&str>,
    ) -> Todo {
        Todo {
            id: id.into(),
            title: title.into(),
            deadline,
            completed,
            completed_at: None,
            dismissed,
            parent_id: parent_id.map(Into::into),
            status,
            owner: "me".into(),
            order: 0,
            source: None,
            review: None,
            created_at: None,
        }
    }

    #[test]
    fn reminds_once_for_active_root_todos_and_skips_children_and_review() {
        let now = 10_000_000;
        let mut notified = HashSet::new();
        let todos = vec![
            make_todo(
                "exact",
                "刚好20分",
                Some(now + REMINDER_THRESHOLD_MS),
                false,
                false,
                TodoStatus::Doing,
                None,
            ),
            make_todo(
                "soon",
                "还剩15分",
                Some(now + 15 * 60_000),
                false,
                false,
                TodoStatus::Doing,
                None,
            ),
            make_todo(
                "review",
                "待验收不提醒",
                Some(now + 5 * 60_000),
                false,
                false,
                TodoStatus::Review,
                None,
            ),
            make_todo(
                "child",
                "子任务无截止时间",
                None,
                false,
                false,
                TodoStatus::Doing,
                Some("soon"),
            ),
            make_todo(
                "done",
                "已完成",
                Some(now + 10 * 60_000),
                true,
                false,
                TodoStatus::Done,
                None,
            ),
            make_todo(
                "hidden",
                "已收起",
                Some(now + 10 * 60_000),
                false,
                true,
                TodoStatus::Doing,
                None,
            ),
            make_todo(
                "overdue",
                "已逾期",
                Some(now - 1_000),
                false,
                false,
                TodoStatus::Doing,
                None,
            ),
        ];

        let first = collect_due_reminders(&todos, now, &mut notified);
        assert_eq!(
            first,
            vec![DueReminder {
                title: "还剩15分".into(),
                remaining_minutes: 15,
            }]
        );

        assert!(collect_due_reminders(&todos, now, &mut notified).is_empty());

        let after_one_sec = collect_due_reminders(&todos, now + 1_000, &mut notified);
        assert_eq!(after_one_sec.len(), 1);
        assert_eq!(after_one_sec[0].title, "刚好20分");
        assert_eq!(after_one_sec[0].remaining_minutes, 20);
        assert!(collect_due_reminders(&todos, now + 60_000, &mut notified).is_empty());
    }

    #[test]
    fn re_arms_reminder_after_deadline_snooze() {
        let now = 10_000_000;
        let mut notified = HashSet::new();
        let initial = vec![make_todo(
            "t1",
            "写周报",
            Some(now + 10 * 60_000),
            false,
            false,
            TodoStatus::Doing,
            None,
        )];
        assert_eq!(collect_due_reminders(&initial, now, &mut notified).len(), 1);

        let snoozed_deadline = now + 60 * 60_000;
        let snoozed = vec![make_todo(
            "t1",
            "写周报",
            Some(snoozed_deadline),
            false,
            false,
            TodoStatus::Doing,
            None,
        )];
        assert!(collect_due_reminders(&snoozed, now, &mut notified).is_empty());

        let near_new_deadline = snoozed_deadline - 10 * 60_000;
        assert_eq!(
            collect_due_reminders(&snoozed, near_new_deadline, &mut notified).len(),
            1
        );
    }

    #[test]
    fn computes_precise_wait_until_threshold() {
        let now = 10_000_000;
        let notified = HashSet::new();
        let todos = vec![make_todo(
            "t1",
            "即将进入提醒窗",
            Some(now + REMINDER_THRESHOLD_MS + 5_000),
            false,
            false,
            TodoStatus::Doing,
            None,
        )];
        assert_eq!(
            compute_next_check_wait(&todos, now, &notified),
            Duration::from_millis(5_100)
        );
    }
}
