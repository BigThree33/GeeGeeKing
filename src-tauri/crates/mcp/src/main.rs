use geegeeking_core::{
    current_time_millis, default_ai_deadline_millis, default_todos_path, format_local_iso,
    is_ai_owner, list_todos_at, normalize_owner, parse_deadline_str, update_todos_at, NewChildSpec,
    ReviewSubmission, TaskSource, Todo, TodoChange, TodoStatus, OWNER_ME,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::hash_map::RandomState,
    env,
    hash::{BuildHasher, Hasher},
    io::{self, BufRead, BufReader, Read, Write},
    path::Path,
    sync::atomic::{AtomicU64, Ordering},
};

const SERVER_NAME: &str = "geegeeking";
const SERVER_VERSION: &str = env!("CARGO_PKG_VERSION");
const DEFAULT_PROTOCOL_VERSION: &str = "2024-11-05";

const URGENT_THRESHOLD_MS: u64 = 24 * 60 * 60 * 1_000;
const CRITICAL_THRESHOLD_MS: u64 = 2 * 60 * 60 * 1_000;

static ID_SEQ: AtomicU64 = AtomicU64::new(1);

fn generate_id() -> String {
    let now = current_time_millis().unwrap_or(0);
    let seq = ID_SEQ.fetch_add(1, Ordering::Relaxed);
    let pid = u64::from(std::process::id());

    let mut h1 = RandomState::new().build_hasher();
    h1.write_u64(now);
    h1.write_u64(seq);
    let a = h1.finish();

    let mut h2 = RandomState::new().build_hasher();
    h2.write_u64(pid);
    h2.write_u64(seq.wrapping_mul(0x9E37_79B9_7F4A_7C15));
    let b = h2.finish();

    let time_low = (a >> 32) as u32;
    let time_mid = ((a >> 16) & 0xFFFF) as u16;
    let time_hi = ((a & 0x0FFF) as u16) | 0x4000;
    let clock_seq = (((b >> 48) as u16) & 0x3FFF) | 0x8000;
    let node = b & 0x0000_FFFF_FFFF_FFFF;

    format!("{time_low:08x}-{time_mid:04x}-{time_hi:04x}-{clock_seq:04x}-{node:012x}")
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ChildTodoView {
    id: String,
    title: String,
    completed: bool,
    status: TodoStatus,
    owner: String,
    is_user_action: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct RootTodoView {
    id: String,
    title: String,
    deadline_ms: u64,
    deadline_local: String,
    urgency: &'static str,
    completed: bool,
    dismissed: bool,
    status: TodoStatus,
    owner: String,
    progress: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    source: Option<TaskSource>,
    #[serde(skip_serializing_if = "Option::is_none")]
    review: Option<ReviewSubmission>,
    children: Vec<ChildTodoView>,
}

fn compute_urgency_label(todo: &Todo, now: u64) -> &'static str {
    if todo.completed {
        return "done";
    }
    if todo.status == TodoStatus::Review {
        return "review";
    }
    let Some(deadline) = todo.deadline else {
        return "calm";
    };
    if deadline <= now {
        "overdue"
    } else if deadline - now <= CRITICAL_THRESHOLD_MS {
        "critical"
    } else if deadline - now <= URGENT_THRESHOLD_MS {
        "urgent"
    } else {
        "calm"
    }
}

fn build_tree_views(todos: &[Todo], filter: &str, now: u64) -> Vec<RootTodoView> {
    let mut roots: Vec<&Todo> = todos.iter().filter(|t| t.parent_id.is_none()).collect();
    roots.sort_by(|a, b| {
        a.completed
            .cmp(&b.completed)
            .then_with(|| a.deadline.unwrap_or(u64::MAX).cmp(&b.deadline.unwrap_or(u64::MAX)))
    });

    let mut views = Vec::new();
    for root in roots {
        let include = match filter {
            "active" => !root.dismissed && !root.completed && root.status != TodoStatus::Review,
            "review" => !root.dismissed && !root.completed && root.status == TodoStatus::Review,
            "completed" => !root.dismissed && root.completed,
            "dismissed" => root.dismissed,
            "all" => true,
            _ => !root.dismissed && !root.completed,
        };
        if !include {
            continue;
        }

        let mut children: Vec<&Todo> = todos
            .iter()
            .filter(|c| c.parent_id.as_deref() == Some(root.id.as_str()) && (root.dismissed || !c.dismissed))
            .collect();

        // 已完成子任务仅在所属大任务内部沉底，归属用户的火种排在未完成最前。
        children.sort_by(|a, b| {
            let a_fire = !a.completed && is_ai_owner(&root.owner) && !is_ai_owner(&a.owner);
            let b_fire = !b.completed && is_ai_owner(&root.owner) && !is_ai_owner(&b.owner);
            a.completed
                .cmp(&b.completed)
                .then_with(|| b_fire.cmp(&a_fire))
                .then_with(|| a.order.cmp(&b.order))
        });

        let done_count = children.iter().filter(|c| c.completed).count();
        let progress = if children.is_empty() {
            None
        } else {
            Some(format!("{done_count}/{}", children.len()))
        };

        let child_views = children
            .into_iter()
            .map(|c| ChildTodoView {
                id: c.id.clone(),
                title: c.title.clone(),
                completed: c.completed,
                status: c.status,
                owner: c.owner.clone(),
                is_user_action: is_ai_owner(&root.owner) && !is_ai_owner(&c.owner),
            })
            .collect();

        let deadline_ms = root.deadline.unwrap_or(now);
        views.push(RootTodoView {
            id: root.id.clone(),
            title: root.title.clone(),
            deadline_ms,
            deadline_local: format_local_iso(deadline_ms),
            urgency: compute_urgency_label(root, now),
            completed: root.completed,
            dismissed: root.dismissed,
            status: root.status,
            owner: root.owner.clone(),
            progress,
            source: root.source.clone(),
            review: root.review.clone(),
            children: child_views,
        });
    }
    views
}

fn resolve_deadline_arg(
    deadline: Option<&str>,
    in_minutes: Option<f64>,
    now: u64,
    use_ai_default_if_missing: bool,
) -> Result<Option<u64>, String> {
    if let Some(mins) = in_minutes {
        if !mins.is_finite() || mins <= 0.0 || mins > 525_600.0 {
            return Err("in_minutes 必须是大于 0 的有效分钟数".into());
        }
        let delta_ms = (mins * 60_000.0).round() as u64;
        return Ok(Some(now.saturating_add(delta_ms)));
    }
    if let Some(raw) = deadline {
        if !raw.trim().is_empty() {
            return parse_deadline_str(raw).map(Some);
        }
    }
    if use_ai_default_if_missing {
        return default_ai_deadline_millis(now).map(Some);
    }
    Ok(None)
}

fn server_instructions() -> &'static str {
    "GeeGeeKing 桌面待办木堆协同工具：\
1) 接到多步开发、设计还原、排查或构建任务时，主动调用 begin_task 创建 AI 任务与子步骤（未指定截止时间时省略 deadline，系统按 18:30 前默认当天 18:30、否则当天 24:00 自动设置）；普通简单问答不要建单。\
2) 每完成一个子步骤立即调用 update_step 更新进度。\
3) 需要用户补充信息、提供授权或做决定时，先调用 request_user 创建待用户处理的子事项，再向用户提问。\
4) 任务完成并自测后，必须调用 submit_for_review 提交 summary 与 evidence 进入待验收，由用户在桌面端点击确认浇灭；AI 不能直接将自己的主任务设为完成，也没有删除权限。"
}

fn tool_definitions() -> Value {
    json!([
        {
            "name": "list_todos",
            "description": "查看 GeeGeeKing 待办列表（两层树形结构，返回当前本机时间 now、各任务状态、归属 owner 与子步骤进度）。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "filter": {
                        "type": "string",
                        "enum": ["active", "review", "completed", "dismissed", "all"],
                        "description": "过滤范围：默认返回未完成（含进行中、等你处理与待验收）；active=仅进行中；review=仅待验收；completed=已完成；dismissed=已收起；all=全部。"
                    }
                }
            }
        },
        {
            "name": "find_todos",
            "description": "按关键词模糊搜索待办标题（同时匹配一级主任务和二级子任务）。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "query": {
                        "type": "string",
                        "description": "搜索关键词"
                    }
                },
                "required": ["query"]
            }
        },
        {
            "name": "begin_task",
            "description": "【AI 主流程入口】主动登记一个由当前智能体负责的任务及拆解的子步骤。子步骤无独立截止时间；未传 deadline/in_minutes 时，18:30 前默认当天 18:30，否则默认当天 24:00。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "title": {
                        "type": "string",
                        "description": "主任务标题（简洁明确，不超过 200 字）"
                    },
                    "steps": {
                        "type": "array",
                        "items": { "type": "string" },
                        "description": "拆解的子任务步骤标题列表（最多两层，子步骤无独立截止时间）"
                    },
                    "deadline": {
                        "type": "string",
                        "description": "可选：用户明确要求截止时间时传入 ISO 8601（如 2026-12-25T18:30:00+08:00）"
                    },
                    "in_minutes": {
                        "type": "number",
                        "description": "可选：相对当前时间的分钟数（如 120 表示 2 小时后）"
                    },
                    "agent": {
                        "type": "string",
                        "enum": ["codex", "antigravity"],
                        "description": "智能体标识，默认 codex"
                    },
                    "session_id": {
                        "type": "string",
                        "description": "可选：当前会话 ID，供生命周期 Hook 关联任务"
                    },
                    "cwd": {
                        "type": "string",
                        "description": "可选：当前工作目录路径"
                    }
                },
                "required": ["title"]
            }
        },
        {
            "name": "add_todo",
            "description": "新增一条普通待办，或向已有的一级大任务追加一个子步骤（传 parent_id 时作为子任务，子任务无截止时间）。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "title": { "type": "string", "description": "待办或子步骤名称" },
                    "parent_id": { "type": "string", "description": "可选：父任务 ID；传入后作为二级子任务，不可传截止时间" },
                    "deadline": { "type": "string", "description": "可选：一级任务截止时间（ISO 8601），未传时按 18:30/24:00 默认规则计算" },
                    "in_minutes": { "type": "number", "description": "可选：一级任务距离当前的分钟数" },
                    "owner": {
                        "type": "string",
                        "enum": ["me", "codex", "antigravity"],
                        "description": "任务归属：替用户记录个人待办传 me；智能体自身任务传 codex 或 antigravity"
                    }
                },
                "required": ["title"]
            }
        },
        {
            "name": "edit_todo",
            "description": "修改待办标题，或修改一级主任务的截止时间（延期续柴）。二级子任务仅支持改标题，不支持设置截止时间。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "id": { "type": "string", "description": "目标待办 ID" },
                    "title": { "type": "string", "description": "可选：新标题" },
                    "deadline": { "type": "string", "description": "可选：一级任务新截止时间（ISO 8601，必须晚于当前时间）" },
                    "in_minutes": { "type": "number", "description": "可选：从现在起顺延的分钟数" }
                },
                "required": ["id"]
            }
        },
        {
            "name": "update_step",
            "description": "勾选完成或重新打开某个二级子步骤。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "id": { "type": "string", "description": "二级子任务 ID" },
                    "completed": { "type": "boolean", "description": "true=已完成，false=未完成" }
                },
                "required": ["id", "completed"]
            }
        },
        {
            "name": "complete_todo",
            "description": "将归属用户的待办（owner=me）或二级子步骤标记为完成。注意：AI 创建的一级主任务不能直接调用此工具完成，必须调用 submit_for_review 提交待验收。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "id": { "type": "string", "description": "待办 ID" }
                },
                "required": ["id"]
            }
        },
        {
            "name": "request_user",
            "description": "当 AI 任务遇到阻塞需要用户提供信息、授权或确认时调用：在主任务下创建一条归属用户的火种子任务，并将主任务切换为 waiting_you 状态。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "task_id": { "type": "string", "description": "AI 一级主任务 ID" },
                    "title": { "type": "string", "description": "需要用户处理的事项说明（例如：请提供字体授权文件）" }
                },
                "required": ["task_id", "title"]
            }
        },
        {
            "name": "submit_for_review",
            "description": "当 AI 主任务及其所有子步骤均已完成并自测通过后调用，提交完成摘要与验收证据，使木头进入待验收（review）状态供用户确认。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "task_id": { "type": "string", "description": "AI 一级主任务 ID" },
                    "summary": { "type": "string", "description": "完成情况摘要" },
                    "evidence": { "type": "string", "description": "可选：构建/测试结果、截图对比或预览地址等验收证据" }
                },
                "required": ["task_id", "summary"]
            }
        },
        {
            "name": "dismiss_todo",
            "description": "将待办收起至历史面板（不删除数据，用户在桌面端可随时放回）。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "id": { "type": "string", "description": "待办 ID" }
                },
                "required": ["id"]
            }
        }
    ])
}

fn execute_tool(path: &Path, name: &str, args: &Value) -> Result<Value, String> {
    let now = current_time_millis()?;
    let now_iso = format_local_iso(now);

    match name {
        "list_todos" => {
            let filter = args
                .get("filter")
                .and_then(Value::as_str)
                .unwrap_or("open");
            let todos = list_todos_at(path)?;
            let tree = build_tree_views(&todos, filter, now);
            Ok(json!({
                "now": now_iso,
                "count": tree.len(),
                "todos": tree
            }))
        }
        "find_todos" => {
            let query = args
                .get("query")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|q| !q.is_empty())
                .ok_or("请提供非空的搜索关键词 query")?;
            let q_lower = query.to_lowercase();
            let todos = list_todos_at(path)?;
            let matches: Vec<Value> = todos
                .iter()
                .filter(|t| t.title.to_lowercase().contains(&q_lower))
                .map(|t| {
                    json!({
                        "id": t.id,
                        "title": t.title,
                        "parentId": t.parent_id,
                        "owner": t.owner,
                        "status": t.status,
                        "completed": t.completed,
                        "dismissed": t.dismissed,
                        "deadlineLocal": t.deadline.map(format_local_iso),
                    })
                })
                .collect();
            Ok(json!({
                "now": now_iso,
                "query": query,
                "matches": matches
            }))
        }
        "begin_task" => {
            let title = args
                .get("title")
                .and_then(Value::as_str)
                .ok_or("缺少参数 title")?;
            let agent = args
                .get("agent")
                .and_then(Value::as_str)
                .map(|a| normalize_owner(Some(a)))
                .filter(|a| a != OWNER_ME)
                .unwrap_or_else(|| "codex".to_string());
            let session_id = args
                .get("session_id")
                .and_then(Value::as_str)
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .or_else(|| env::var("CODEX_THREAD_ID").ok().filter(|s| !s.is_empty()));
            let cwd = args
                .get("cwd")
                .and_then(Value::as_str)
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .or_else(|| {
                    env::current_dir()
                        .ok()
                        .map(|d| d.to_string_lossy().to_string())
                });

            let deadline = resolve_deadline_arg(
                args.get("deadline").and_then(Value::as_str),
                args.get("in_minutes").and_then(Value::as_f64),
                now,
                true,
            )?
            .ok_or("无法计算默认截止时间")?;

            let steps: Vec<NewChildSpec> = args
                .get("steps")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(|step_title| NewChildSpec {
                            id: generate_id(),
                            title: step_title.to_string(),
                            owner: Some(agent.clone()),
                        })
                        .collect()
                })
                .unwrap_or_default();

            let task_id = generate_id();
            let updated = update_todos_at(
                path,
                TodoChange::Add {
                    id: task_id.clone(),
                    title: title.to_string(),
                    deadline,
                    owner: Some(agent.clone()),
                    source: Some(TaskSource {
                        agent,
                        session_id,
                        cwd,
                    }),
                    children: steps,
                },
            )?;

            let created = build_tree_views(&updated, "all", now)
                .into_iter()
                .find(|t| t.id == task_id);
            Ok(json!({
                "now": now_iso,
                "taskId": task_id,
                "task": created
            }))
        }
        "add_todo" => {
            let title = args
                .get("title")
                .and_then(Value::as_str)
                .ok_or("缺少参数 title")?;
            let parent_id = args
                .get("parent_id")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let owner = args
                .get("owner")
                .and_then(Value::as_str)
                .map(|o| normalize_owner(Some(o)));

            let new_id = generate_id();
            if let Some(pid) = parent_id {
                if args.get("deadline").and_then(Value::as_str).is_some()
                    || args.get("in_minutes").and_then(Value::as_f64).is_some()
                {
                    return Err("二级子任务不支持设置截止时间，请去掉 deadline / in_minutes".into());
                }
                let existing = list_todos_at(path)?;
                let inherited_owner = owner.or_else(|| {
                    existing
                        .iter()
                        .find(|t| t.id == pid)
                        .map(|p| p.owner.clone())
                });
                let updated = update_todos_at(
                    path,
                    TodoChange::AddChild {
                        id: new_id.clone(),
                        parent_id: pid.to_string(),
                        title: title.to_string(),
                        owner: inherited_owner,
                    },
                )?;
                let parent_view = build_tree_views(&updated, "all", now)
                    .into_iter()
                    .find(|t| t.id == pid);
                Ok(json!({
                    "now": now_iso,
                    "childId": new_id,
                    "parentTask": parent_view
                }))
            } else {
                let deadline = resolve_deadline_arg(
                    args.get("deadline").and_then(Value::as_str),
                    args.get("in_minutes").and_then(Value::as_f64),
                    now,
                    true,
                )?
                .ok_or("无法计算默认截止时间")?;
                let effective_owner = owner.unwrap_or_else(|| OWNER_ME.to_string());
                let source = if is_ai_owner(&effective_owner) {
                    Some(TaskSource {
                        agent: effective_owner.clone(),
                        session_id: env::var("CODEX_THREAD_ID").ok().filter(|s| !s.is_empty()),
                        cwd: env::current_dir()
                            .ok()
                            .map(|d| d.to_string_lossy().to_string()),
                    })
                } else {
                    None
                };

                let updated = update_todos_at(
                    path,
                    TodoChange::Add {
                        id: new_id.clone(),
                        title: title.to_string(),
                        deadline,
                        owner: Some(effective_owner),
                        source,
                        children: Vec::new(),
                    },
                )?;
                let created = build_tree_views(&updated, "all", now)
                    .into_iter()
                    .find(|t| t.id == new_id);
                Ok(json!({
                    "now": now_iso,
                    "id": new_id,
                    "todo": created
                }))
            }
        }
        "edit_todo" => {
            let id = args.get("id").and_then(Value::as_str).ok_or("缺少参数 id")?;
            let existing = list_todos_at(path)?;
            let current = existing
                .iter()
                .find(|t| t.id == id)
                .ok_or("找不到这条待办")?;

            let next_title = args
                .get("title")
                .and_then(Value::as_str)
                .unwrap_or(&current.title)
                .to_string();
            let next_deadline = resolve_deadline_arg(
                args.get("deadline").and_then(Value::as_str),
                args.get("in_minutes").and_then(Value::as_f64),
                now,
                false,
            )?;

            if current.parent_id.is_some() && next_deadline.is_some() {
                return Err("子任务没有截止时间，仅支持修改标题".into());
            }

            let effective_deadline = if current.parent_id.is_some() {
                None
            } else {
                next_deadline.or(current.deadline)
            };

            let updated = update_todos_at(
                path,
                TodoChange::Edit {
                    id: id.to_string(),
                    title: next_title,
                    deadline: effective_deadline,
                },
            )?;
            let root_id = current.parent_id.as_deref().unwrap_or(id);
            let view = build_tree_views(&updated, "all", now)
                .into_iter()
                .find(|t| t.id == root_id);
            Ok(json!({
                "now": now_iso,
                "todo": view
            }))
        }
        "update_step" => {
            let id = args.get("id").and_then(Value::as_str).ok_or("缺少参数 id")?;
            let completed = args
                .get("completed")
                .and_then(Value::as_bool)
                .ok_or("缺少布尔参数 completed")?;

            let existing = list_todos_at(path)?;
            let target = existing
                .iter()
                .find(|t| t.id == id)
                .ok_or("找不到该子步骤")?;
            if target.parent_id.is_none() && is_ai_owner(&target.owner) && completed {
                return Err(
                    "目标是一级 AI 主任务，请使用 submit_for_review 提交待验收，不能直接标为完成"
                        .into(),
                );
            }

            let change = if completed {
                TodoChange::Complete {
                    id: id.to_string(),
                    cascade: false,
                }
            } else {
                TodoChange::Uncomplete { id: id.to_string() }
            };
            let updated = update_todos_at(path, change)?;
            let root_id = target.parent_id.as_deref().unwrap_or(id);
            let view = build_tree_views(&updated, "all", now)
                .into_iter()
                .find(|t| t.id == root_id);
            Ok(json!({
                "now": now_iso,
                "task": view
            }))
        }
        "complete_todo" => {
            let id = args.get("id").and_then(Value::as_str).ok_or("缺少参数 id")?;
            let existing = list_todos_at(path)?;
            let target = existing
                .iter()
                .find(|t| t.id == id)
                .ok_or("找不到这条待办")?;

            if target.parent_id.is_none() && is_ai_owner(&target.owner) {
                return Err(
                    "AI 创建的一级主任务需经用户验收：请调用 submit_for_review 提交 summary 与 evidence"
                        .into(),
                );
            }

            let updated = update_todos_at(
                path,
                TodoChange::Complete {
                    id: id.to_string(),
                    cascade: true,
                },
            )?;
            let root_id = target.parent_id.as_deref().unwrap_or(id);
            let view = build_tree_views(&updated, "all", now)
                .into_iter()
                .find(|t| t.id == root_id);
            Ok(json!({
                "now": now_iso,
                "todo": view
            }))
        }
        "request_user" => {
            let task_id = args
                .get("task_id")
                .and_then(Value::as_str)
                .ok_or("缺少参数 task_id")?;
            let title = args
                .get("title")
                .and_then(Value::as_str)
                .ok_or("缺少参数 title")?;
            let child_id = generate_id();
            let updated = update_todos_at(
                path,
                TodoChange::RequestUser {
                    parent_id: task_id.to_string(),
                    child_id: child_id.clone(),
                    title: title.to_string(),
                },
            )?;
            let view = build_tree_views(&updated, "all", now)
                .into_iter()
                .find(|t| t.id == task_id);
            Ok(json!({
                "now": now_iso,
                "userActionId": child_id,
                "task": view
            }))
        }
        "submit_for_review" => {
            let task_id = args
                .get("task_id")
                .and_then(Value::as_str)
                .ok_or("缺少参数 task_id")?;
            let summary = args
                .get("summary")
                .and_then(Value::as_str)
                .ok_or("缺少参数 summary")?;
            let evidence = args
                .get("evidence")
                .and_then(Value::as_str)
                .map(ToString::to_string);

            let updated = update_todos_at(
                path,
                TodoChange::SubmitForReview {
                    id: task_id.to_string(),
                    summary: summary.to_string(),
                    evidence,
                },
            )?;
            let view = build_tree_views(&updated, "all", now)
                .into_iter()
                .find(|t| t.id == task_id);
            Ok(json!({
                "now": now_iso,
                "message": "已提交待验收，等待用户在 GeeGeeKing 桌面端确认浇灭。",
                "task": view
            }))
        }
        "dismiss_todo" => {
            let id = args.get("id").and_then(Value::as_str).ok_or("缺少参数 id")?;
            update_todos_at(
                path,
                TodoChange::Dismiss {
                    id: id.to_string(),
                },
            )?;
            Ok(json!({
                "now": now_iso,
                "dismissedId": id
            }))
        }
        _ => Err(format!("未知工具：{name}")),
    }
}

fn handle_rpc_message(path: &Path, msg: &Value) -> Option<Value> {
    let method = msg.get("method").and_then(Value::as_str)?;
    let id = msg.get("id").cloned();

    // JSON-RPC Notification（无 id 字段）无需返回响应
    let id = id?;

    let params = msg.get("params").cloned().unwrap_or_else(|| json!({}));

    match method {
        "initialize" => {
            let requested = params
                .get("protocolVersion")
                .and_then(Value::as_str)
                .unwrap_or(DEFAULT_PROTOCOL_VERSION);
            let negotiated = if requested.starts_with("202") {
                requested
            } else {
                DEFAULT_PROTOCOL_VERSION
            };
            Some(json!({
                "jsonrpc": "2.0",
                "id": id,
                "result": {
                    "protocolVersion": negotiated,
                    "capabilities": {
                        "tools": {
                            "listChanged": false
                        }
                    },
                    "serverInfo": {
                        "name": SERVER_NAME,
                        "version": SERVER_VERSION
                    },
                    "instructions": server_instructions()
                }
            }))
        }
        "ping" => Some(json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": {}
        })),
        "tools/list" => Some(json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": {
                "tools": tool_definitions()
            }
        })),
        "resources/list" => Some(json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": { "resources": [] }
        })),
        "prompts/list" => Some(json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": { "prompts": [] }
        })),
        "tools/call" => {
            let Some(tool_name) = params.get("name").and_then(Value::as_str) else {
                return Some(json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "error": {
                        "code": -32602,
                        "message": "缺少工具名称 params.name"
                    }
                }));
            };
            let arguments = params.get("arguments").cloned().unwrap_or_else(|| json!({}));
            match execute_tool(path, tool_name, &arguments) {
                Ok(payload) => {
                    let pretty =
                        serde_json::to_string_pretty(&payload).unwrap_or_else(|_| "{}".into());
                    Some(json!({
                        "jsonrpc": "2.0",
                        "id": id,
                        "result": {
                            "content": [
                                {
                                    "type": "text",
                                    "text": pretty
                                }
                            ],
                            "isError": false
                        }
                    }))
                }
                Err(err) => {
                    let now_iso = current_time_millis()
                        .map(format_local_iso)
                        .unwrap_or_default();
                    let err_payload = json!({
                        "error": err,
                        "now": now_iso
                    });
                    Some(json!({
                        "jsonrpc": "2.0",
                        "id": id,
                        "result": {
                            "content": [
                                {
                                    "type": "text",
                                    "text": serde_json::to_string_pretty(&err_payload).unwrap_or(err)
                                }
                            ],
                            "isError": true
                        }
                    }))
                }
            }
        }
        _ => Some(json!({
            "jsonrpc": "2.0",
            "id": id,
            "error": {
                "code": -32601,
                "message": format!("不支持的方法：{method}")
            }
        })),
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum FramingMode {
    Newline,
    ContentLength,
}

fn read_next_rpc_frame<R: BufRead>(reader: &mut R) -> io::Result<Option<(Value, FramingMode)>> {
    loop {
        let mut line = String::new();
        let bytes = reader.read_line(&mut line)?;
        if bytes == 0 {
            return Ok(None);
        }
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }

        if let Some(rest) = trimmed
            .strip_prefix("Content-Length:")
            .or_else(|| trimmed.strip_prefix("content-length:"))
        {
            let len: usize = rest
                .trim()
                .parse()
                .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))?;
            // 消耗剩余头部直到空行
            loop {
                let mut hdr = String::new();
                let n = reader.read_line(&mut hdr)?;
                if n == 0 || hdr.trim().is_empty() {
                    break;
                }
            }
            let mut buf = vec![0u8; len];
            reader.read_exact(&mut buf)?;
            let val: Value = serde_json::from_slice(&buf)
                .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))?;
            return Ok(Some((val, FramingMode::ContentLength)));
        }

        let val: Value = serde_json::from_str(trimmed)
            .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))?;
        return Ok(Some((val, FramingMode::Newline)));
    }
}

fn write_rpc_frame<W: Write>(writer: &mut W, resp: &Value, mode: FramingMode) -> io::Result<()> {
    let serialized = serde_json::to_string(resp).map_err(io::Error::other)?;
    match mode {
        FramingMode::Newline => {
            writer.write_all(serialized.as_bytes())?;
            writer.write_all(b"\n")?;
        }
        FramingMode::ContentLength => {
            let header = format!("Content-Length: {}\r\n\r\n", serialized.len());
            writer.write_all(header.as_bytes())?;
            writer.write_all(serialized.as_bytes())?;
        }
    }
    writer.flush()
}

fn run_mcp_stdio(path: &Path) -> Result<(), String> {
    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut reader = BufReader::new(stdin.lock());
    let mut writer = stdout.lock();

    loop {
        match read_next_rpc_frame(&mut reader) {
            Ok(Some((msg, mode))) => {
                if let Some(resp) = handle_rpc_message(path, &msg) {
                    write_rpc_frame(&mut writer, &resp, mode)
                        .map_err(|e| format!("输出 MCP 响应失败：{e}"))?;
                }
            }
            Ok(None) => break,
            Err(err) => {
                let err_resp = json!({
                    "jsonrpc": "2.0",
                    "id": Value::Null,
                    "error": {
                        "code": -32700,
                        "message": format!("JSON 解析失败：{err}")
                    }
                });
                let _ = write_rpc_frame(&mut writer, &err_resp, FramingMode::Newline);
            }
        }
    }
    Ok(())
}

#[derive(Debug, Default, Deserialize)]
struct CodexHookPayload {
    #[serde(default)]
    session_id: Option<String>,
    #[serde(default)]
    cwd: Option<String>,
    #[serde(default)]
    stop_hook_active: bool,
}

fn normalize_path_key(raw: &str) -> String {
    raw.trim()
        .replace('/', "\\")
        .trim_end_matches('\\')
        .to_lowercase()
}

fn matches_hook_session(todo: &Todo, payload: &CodexHookPayload) -> bool {
    if todo.parent_id.is_some() || todo.dismissed || todo.completed || !is_ai_owner(&todo.owner) {
        return false;
    }
    let Some(src) = &todo.source else {
        return false;
    };

    if let (Some(todo_sid), Some(hook_sid)) = (&src.session_id, &payload.session_id) {
        if !todo_sid.is_empty() && !hook_sid.is_empty() {
            return todo_sid == hook_sid;
        }
    }

    // 若模型调用 begin_task 时未显式携带 session_id，则按同智能体 + 同一工作目录匹配。
    if src.session_id.is_none() && src.agent == "codex" {
        if let (Some(todo_cwd), Some(hook_cwd)) = (&src.cwd, &payload.cwd) {
            return !todo_cwd.is_empty()
                && normalize_path_key(todo_cwd) == normalize_path_key(hook_cwd);
        }
    }
    false
}

/// 处理 Codex Hooks，返回 (退出码, 可选 stderr 提示)。
fn process_codex_hook(path: &Path, event: &str, payload: &CodexHookPayload) -> (i32, Option<String>) {
    let Ok(todos) = list_todos_at(path) else {
        return (0, None);
    };

    match event {
        "user-prompt" => {
            // 不自动创建草稿木头；仅在已有 waiting_you 任务收到用户新回复时恢复为 doing。
            let waiting_ids: Vec<String> = todos
                .iter()
                .filter(|t| matches_hook_session(t, payload) && t.status == TodoStatus::WaitingYou)
                .map(|t| t.id.clone())
                .collect();

            for pid in waiting_ids {
                let _ = update_todos_at(path, TodoChange::ResolveWaiting { parent_id: pid });
            }
            (0, None)
        }
        "stop" => {
            let Some(doing_task) = todos
                .iter()
                .find(|t| matches_hook_session(t, payload) && t.status == TodoStatus::Doing)
            else {
                return (0, None);
            };

            if payload.stop_hook_active {
                // 已经被拦截过一次，转为 waiting_you 并放行，防止无限循环。
                let _ = update_todos_at(
                    path,
                    TodoChange::SetWaiting {
                        id: doing_task.id.clone(),
                    },
                );
                return (0, None);
            }

            let pending_steps = todos
                .iter()
                .filter(|c| {
                    c.parent_id.as_deref() == Some(doing_task.id.as_str())
                        && !c.dismissed
                        && !c.completed
                })
                .count();

            let hint = format!(
                "GeeGeeKing 任务「{}」(id: {}) 仍处于进行中（剩余 {} 个未完成子步骤）。若任务已完成并验证通过，请先用 update_step 完成所有步骤，再调用 submit_for_review 提交完成摘要与证据；若需要用户提供信息或确认，请先调用 request_user。",
                doing_task.title, doing_task.id, pending_steps
            );
            (2, Some(hint))
        }
        _ => (0, None),
    }
}

fn run_cli(path: &Path, args: &[String]) -> Result<i32, String> {
    match args[0].as_str() {
        "--mcp" | "mcp" => {
            run_mcp_stdio(path)?;
            Ok(0)
        }
        "--version" | "-V" => {
            println!("{SERVER_NAME}-mcp {SERVER_VERSION}");
            Ok(0)
        }
        "--help" | "-h" | "help" => {
            println!(
                "geegeeking-mcp {SERVER_VERSION}\n\
用法：\n\
  geegeeking-mcp                              启动 MCP stdio 服务（默认）\n\
  geegeeking-mcp list [active|review|all]     查看待办树\n\
  geegeeking-mcp add <标题> [--due <ISO>]     新增个人待办\n\
  geegeeking-mcp begin <标题> [--step <步骤>] 创建 AI 任务\n\
  geegeeking-mcp done <id>                    完成待办或子步骤\n\
  geegeeking-mcp review <id> <摘要>           提交 AI 任务进入待验收\n\
  geegeeking-mcp hook <user-prompt|stop>      Codex 生命周期钩子处理"
            );
            Ok(0)
        }
        "hook" => {
            let sub = args.get(1).map(String::as_str).unwrap_or("");
            let mut raw = String::new();
            let _ = io::stdin().read_to_string(&mut raw);
            let payload: CodexHookPayload = serde_json::from_str(&raw).unwrap_or_default();
            let (code, msg) = process_codex_hook(path, sub, &payload);
            if let Some(text) = msg {
                eprintln!("{text}");
            }
            Ok(code)
        }
        "list" => {
            let filter = args.get(1).map(String::as_str).unwrap_or("open");
            let out = execute_tool(path, "list_todos", &json!({ "filter": filter }))?;
            println!(
                "{}",
                serde_json::to_string_pretty(&out).unwrap_or_default()
            );
            Ok(0)
        }
        "add" => {
            let title = args.get(1).ok_or("用法：geegeeking-mcp add <标题> [--due <ISO>]")?;
            let mut due: Option<String> = None;
            let mut i = 2;
            while i < args.len() {
                if args[i] == "--due" && i + 1 < args.len() {
                    due = Some(args[i + 1].clone());
                    i += 2;
                } else {
                    i += 1;
                }
            }
            let out = execute_tool(
                path,
                "add_todo",
                &json!({ "title": title, "deadline": due, "owner": "me" }),
            )?;
            println!(
                "{}",
                serde_json::to_string_pretty(&out).unwrap_or_default()
            );
            Ok(0)
        }
        "begin" => {
            let title = args
                .get(1)
                .ok_or("用法：geegeeking-mcp begin <标题> [--step <步骤>...]")?;
            let mut steps = Vec::new();
            let mut due: Option<String> = None;
            let mut i = 2;
            while i < args.len() {
                if args[i] == "--step" && i + 1 < args.len() {
                    steps.push(args[i + 1].clone());
                    i += 2;
                } else if args[i] == "--due" && i + 1 < args.len() {
                    due = Some(args[i + 1].clone());
                    i += 2;
                } else {
                    i += 1;
                }
            }
            let out = execute_tool(
                path,
                "begin_task",
                &json!({ "title": title, "steps": steps, "deadline": due }),
            )?;
            println!(
                "{}",
                serde_json::to_string_pretty(&out).unwrap_or_default()
            );
            Ok(0)
        }
        "done" => {
            let id = args.get(1).ok_or("用法：geegeeking-mcp done <id>")?;
            let out = execute_tool(path, "complete_todo", &json!({ "id": id }))?;
            println!(
                "{}",
                serde_json::to_string_pretty(&out).unwrap_or_default()
            );
            Ok(0)
        }
        "review" => {
            let id = args
                .get(1)
                .ok_or("用法：geegeeking-mcp review <id> <摘要>")?;
            let summary = args
                .get(2)
                .ok_or("用法：geegeeking-mcp review <id> <摘要>")?;
            let out = execute_tool(
                path,
                "submit_for_review",
                &json!({ "task_id": id, "summary": summary }),
            )?;
            println!(
                "{}",
                serde_json::to_string_pretty(&out).unwrap_or_default()
            );
            Ok(0)
        }
        other => Err(format!("未知子命令：{other}（使用 --help 查看帮助）")),
    }
}

fn main() {
    let path = match default_todos_path() {
        Ok(p) => p,
        Err(err) => {
            eprintln!("{err}");
            std::process::exit(1);
        }
    };

    let args: Vec<String> = env::args().skip(1).collect();
    let result = if args.is_empty() {
        run_mcp_stdio(&path).map(|()| 0)
    } else {
        run_cli(&path, &args)
    };

    match result {
        Ok(0) => {}
        Ok(code) => std::process::exit(code),
        Err(err) => {
            eprintln!("{err}");
            std::process::exit(1);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, path::PathBuf};

    static TEST_COUNTER: AtomicU64 = AtomicU64::new(1);

    struct TempEnv {
        dir: PathBuf,
        path: PathBuf,
    }

    impl TempEnv {
        fn new() -> Self {
            let seq = TEST_COUNTER.fetch_add(1, Ordering::Relaxed);
            let dir = std::env::temp_dir().join(format!(
                "geegeeking-mcp-test-{}-{}-{}",
                std::process::id(),
                current_time_millis().unwrap(),
                seq
            ));
            fs::create_dir_all(&dir).unwrap();
            let path = dir.join("todos.json");
            Self { dir, path }
        }
    }

    impl Drop for TempEnv {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.dir);
        }
    }

    #[test]
    fn mcp_handshake_and_tools_list_excludes_delete_tool() {
        let env = TempEnv::new();

        let init = handle_rpc_message(
            &env.path,
            &json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "initialize",
                "params": { "protocolVersion": "2025-03-26" }
            }),
        )
        .unwrap();
        assert_eq!(init["result"]["protocolVersion"], "2025-03-26");
        assert_eq!(init["result"]["serverInfo"]["name"], "geegeeking");

        // Notification 不应产生响应
        assert!(handle_rpc_message(
            &env.path,
            &json!({
                "jsonrpc": "2.0",
                "method": "notifications/initialized"
            }),
        )
        .is_none());

        let list = handle_rpc_message(
            &env.path,
            &json!({
                "jsonrpc": "2.0",
                "id": 2,
                "method": "tools/list"
            }),
        )
        .unwrap();
        let tools = list["result"]["tools"].as_array().unwrap();
        let names: Vec<&str> = tools
            .iter()
            .filter_map(|t| t.get("name").and_then(Value::as_str))
            .collect();
        assert!(names.contains(&"begin_task"));
        assert!(names.contains(&"submit_for_review"));
        assert!(names.contains(&"request_user"));
        // 严格确认未暴露任何删除工具
        assert!(!names.iter().any(|n| n.contains("delete")));
    }

    #[test]
    fn full_ai_workflow_and_codex_hooks_end_to_end() {
        let env = TempEnv::new();

        // 0. 无任务时 Stop hook 直接放行（普通问答零噪音）
        let hook_payload = CodexHookPayload {
            session_id: Some("sess-figma".into()),
            cwd: Some("E:\\GeeGeeKing".into()),
            stop_hook_active: false,
        };
        assert_eq!(process_codex_hook(&env.path, "stop", &hook_payload).0, 0);

        // 1. 模型主动调用 begin_task（省略截止时间，自动按 18:30 / 24:00 规则填充）
        let created = execute_tool(
            &env.path,
            "begin_task",
            &json!({
                "title": "按 Figma 还原首页",
                "steps": ["拉取设计规范", "还原 Hero 区块"],
                "agent": "codex",
                "session_id": "sess-figma",
                "cwd": "E:\\GeeGeeKing"
            }),
        )
        .unwrap();
        let task_id = created["taskId"].as_str().unwrap().to_string();
        let step1_id = created["task"]["children"][0]["id"]
            .as_str()
            .unwrap()
            .to_string();
        let step2_id = created["task"]["children"][1]["id"]
            .as_str()
            .unwrap()
            .to_string();

        // 2. 进行中若直接结束，Stop hook 应以退出码 2 拦截提醒
        let (stop_code, stop_msg) = process_codex_hook(&env.path, "stop", &hook_payload);
        assert_eq!(stop_code, 2);
        assert!(stop_msg.unwrap().contains("submit_for_review"));

        // 3. AI 禁止直接调用 complete_todo 完成自身一级任务
        assert!(execute_tool(&env.path, "complete_todo", &json!({ "id": task_id })).is_err());

        // 4. 完成第 1 步，遇到问题调用 request_user -> Stop hook 允许停下
        execute_tool(
            &env.path,
            "update_step",
            &json!({ "id": step1_id, "completed": true }),
        )
        .unwrap();
        execute_tool(
            &env.path,
            "request_user",
            &json!({ "task_id": task_id, "title": "请确认品牌主色号" }),
        )
        .unwrap();
        assert_eq!(process_codex_hook(&env.path, "stop", &hook_payload).0, 0);

        // 5. 用户发消息回复后，UserPromptSubmit hook 自动完成火种并恢复 doing
        assert_eq!(
            process_codex_hook(&env.path, "user-prompt", &hook_payload).0,
            0
        );
        let todos = list_todos_at(&env.path).unwrap();
        let root = todos.iter().find(|t| t.id == task_id).unwrap();
        assert_eq!(root.status, TodoStatus::Doing);

        // 6. 完成第 2 步并提交待验收 -> Stop hook 放行
        execute_tool(
            &env.path,
            "update_step",
            &json!({ "id": step2_id, "completed": true }),
        )
        .unwrap();
        let reviewed = execute_tool(
            &env.path,
            "submit_for_review",
            &json!({
                "task_id": task_id,
                "summary": "首页区块全部还原完毕",
                "evidence": "npm run build 通过"
            }),
        )
        .unwrap();
        assert_eq!(reviewed["task"]["status"], "review");
        assert_eq!(process_codex_hook(&env.path, "stop", &hook_payload).0, 0);
    }
}
