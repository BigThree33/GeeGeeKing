//! 侦测 AI 任务进入「待你处理（waiting_you）」或「待验收（review）」的状态跃迁，
//! 用于在主窗口不在前台时发送系统通知，并汇总托盘提示文案。

use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
};

use crate::storage::{is_ai_owner, Todo, TodoStatus};

const SUMMARY_PREVIEW_CHARS: usize = 48;

/// AI 关键节点提醒开关（托盘菜单可切换，持久化在 window-state.json）。
#[derive(Clone)]
pub struct AiAlertSwitch(Arc<AtomicBool>);

impl AiAlertSwitch {
    pub fn new(enabled: bool) -> Self {
        Self(Arc::new(AtomicBool::new(enabled)))
    }

    pub fn is_enabled(&self) -> bool {
        self.0.load(Ordering::Relaxed)
    }

    pub fn set_enabled(&self, enabled: bool) {
        self.0.store(enabled, Ordering::Relaxed);
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AttentionKind {
    WaitingYou,
    Review,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AttentionEvent {
    pub kind: AttentionKind,
    pub task_id: String,
    pub title: String,
    pub owner: String,
    pub detail: Option<String>,
}

pub type AttentionSnapshot = HashMap<String, TodoStatus>;

fn is_active_ai_root(todo: &Todo) -> bool {
    todo.parent_id.is_none() && !todo.completed && !todo.dismissed && is_ai_owner(&todo.owner)
}

/// 记录所有活跃 AI 一级任务的当前状态，作为下一次比对的基线。
pub fn snapshot_attention(todos: &[Todo]) -> AttentionSnapshot {
    todos
        .iter()
        .filter(|t| is_active_ai_root(t))
        .map(|t| (t.id.clone(), t.status))
        .collect()
}

fn truncate_chars(text: &str, max: usize) -> String {
    let trimmed = text.trim();
    if trimmed.chars().count() > max {
        let head: String = trimmed.chars().take(max).collect();
        format!("{head}…")
    } else {
        trimmed.to_string()
    }
}

fn latest_user_request(todos: &[Todo], parent_id: &str) -> Option<String> {
    todos
        .iter()
        .filter(|c| {
            c.parent_id.as_deref() == Some(parent_id)
                && !c.completed
                && !c.dismissed
                && !is_ai_owner(&c.owner)
        })
        .max_by_key(|c| (c.created_at.unwrap_or(0), c.order))
        .map(|c| c.title.clone())
}

/// 对比基线，找出本次新进入 waiting_you / review 的 AI 任务。
pub fn diff_attention(previous: &AttentionSnapshot, todos: &[Todo]) -> Vec<AttentionEvent> {
    let mut events = Vec::new();
    for todo in todos.iter().filter(|t| is_active_ai_root(t)) {
        let kind = match todo.status {
            TodoStatus::WaitingYou => AttentionKind::WaitingYou,
            TodoStatus::Review => AttentionKind::Review,
            _ => continue,
        };
        if previous.get(&todo.id) == Some(&todo.status) {
            continue;
        }
        let detail = match kind {
            AttentionKind::WaitingYou => latest_user_request(todos, &todo.id),
            AttentionKind::Review => todo
                .review
                .as_ref()
                .map(|r| truncate_chars(&r.summary, SUMMARY_PREVIEW_CHARS))
                .filter(|s| !s.is_empty()),
        };
        events.push(AttentionEvent {
            kind,
            task_id: todo.id.clone(),
            title: todo.title.clone(),
            owner: todo.owner.clone(),
            detail,
        });
    }
    events
}

fn owner_label(owner: &str) -> String {
    match owner.trim().to_ascii_lowercase().as_str() {
        "codex" => "CODEX".into(),
        "antigravity" | "agy" => "AGY".into(),
        other => other.to_ascii_uppercase(),
    }
}

/// 生成系统通知的标题与正文。
pub fn format_attention_notification(event: &AttentionEvent) -> (String, String) {
    let badge = owner_label(&event.owner);
    let title = truncate_chars(&event.title, 28);
    match event.kind {
        AttentionKind::WaitingYou => {
            let body = match &event.detail {
                Some(ask) => format!("「{title}」需要你处理：{}", truncate_chars(ask, 60)),
                None => format!("「{title}」停下来等你回复，回到对话继续推进吧"),
            };
            (format!("✨ [{badge}] 待你处理"), body)
        }
        AttentionKind::Review => {
            let body = match &event.detail {
                Some(summary) => format!("「{title}」已完成，等你验收浇灭：{summary}"),
                None => format!("「{title}」已完成，等你验收浇灭"),
            };
            (format!("💨 [{badge}] 待验收"), body)
        }
    }
}

/// 统计当前待你处理与待验收的 AI 任务数量。
pub fn attention_counts(todos: &[Todo]) -> (usize, usize) {
    todos
        .iter()
        .filter(|t| is_active_ai_root(t))
        .fold((0, 0), |(waiting, review), t| match t.status {
            TodoStatus::WaitingYou => (waiting + 1, review),
            TodoStatus::Review => (waiting, review + 1),
            _ => (waiting, review),
        })
}

/// 托盘悬浮提示：有待处理事项时附带数量。
pub fn tray_tooltip_text(todos: &[Todo]) -> String {
    let (waiting, review) = attention_counts(todos);
    let mut parts = Vec::new();
    if waiting > 0 {
        parts.push(format!("✨{waiting} 项待你处理"));
    }
    if review > 0 {
        parts.push(format!("💨{review} 项待验收"));
    }
    if parts.is_empty() {
        "GeeGeeKing · 待办木堆".into()
    } else {
        format!("GeeGeeKing · {}", parts.join(" · "))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::ReviewSubmission;

    fn todo(id: &str, owner: &str, status: TodoStatus, parent: Option<&str>) -> Todo {
        Todo {
            id: id.into(),
            title: format!("任务{id}"),
            deadline: if parent.is_some() { None } else { Some(1) },
            completed: false,
            completed_at: None,
            dismissed: false,
            parent_id: parent.map(Into::into),
            status,
            owner: owner.into(),
            order: 0,
            source: None,
            review: None,
            created_at: Some(1),
        }
    }

    #[test]
    fn detects_only_new_transitions_into_waiting_or_review() {
        let mut ask = todo("ask", "me", TodoStatus::Doing, Some("a"));
        ask.title = "请确认主色号".into();
        let mut reviewed = todo("b", "antigravity", TodoStatus::Review, None);
        reviewed.review = Some(ReviewSubmission {
            summary: "首页还原完成".into(),
            evidence: None,
        });
        let todos = vec![
            todo("a", "codex", TodoStatus::WaitingYou, None),
            ask,
            reviewed,
            todo("c", "me", TodoStatus::Review, None),
            todo("d", "codex", TodoStatus::Doing, None),
        ];

        let previous: AttentionSnapshot =
            [("a".to_string(), TodoStatus::Doing)].into_iter().collect();
        let events = diff_attention(&previous, &todos);
        assert_eq!(events.len(), 2);
        assert_eq!(events[0].kind, AttentionKind::WaitingYou);
        assert_eq!(events[0].detail.as_deref(), Some("请确认主色号"));
        assert_eq!(events[1].kind, AttentionKind::Review);
        assert_eq!(events[1].detail.as_deref(), Some("首页还原完成"));

        // 基线更新后同一状态不再重复提醒
        let snapshot = snapshot_attention(&todos);
        assert!(diff_attention(&snapshot, &todos).is_empty());

        // 打回重做后再次提交验收，应重新提醒
        let mut rejected = todos.clone();
        rejected[2].status = TodoStatus::Doing;
        let after_reject = snapshot_attention(&rejected);
        assert_eq!(diff_attention(&after_reject, &todos).len(), 1);
    }

    #[test]
    fn tooltip_and_notification_text() {
        let todos = vec![
            todo("a", "codex", TodoStatus::WaitingYou, None),
            todo("b", "antigravity", TodoStatus::Review, None),
            todo("c", "antigravity", TodoStatus::Review, None),
        ];
        assert_eq!(attention_counts(&todos), (1, 2));
        assert_eq!(
            tray_tooltip_text(&todos),
            "GeeGeeKing · ✨1 项待你处理 · 💨2 项待验收"
        );
        assert_eq!(tray_tooltip_text(&[]), "GeeGeeKing · 待办木堆");

        let (title, body) = format_attention_notification(&AttentionEvent {
            kind: AttentionKind::Review,
            task_id: "b".into(),
            title: "接口联调".into(),
            owner: "antigravity".into(),
            detail: None,
        });
        assert_eq!(title, "💨 [AGY] 待验收");
        assert!(body.contains("接口联调"));
    }
}
