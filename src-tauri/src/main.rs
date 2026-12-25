#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod ai_attention;
mod ai_config;
mod ai_setup;
mod reminder;
mod storage;
mod tray;
mod watcher;
mod window_state;

use ai_attention::AiAlertSwitch;
use ai_config::{build_ai_integration_config, resolve_mcp_binary_path, AiIntegrationConfig};
use ai_setup::{AgentSetupStatus, AgentTarget, ApplyOutcome};
use reminder::{spawn_reminder_worker, ReminderController};
use watcher::{spawn_todos_watcher, FileSnapshotTracker};

use std::{
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
};
use storage::{list_todos_at, update_todos_at, Todo, TodoChange};
use tauri::{AppHandle, Emitter, Manager, State, WindowEvent};
use tauri_plugin_autostart::MacosLauncher;
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};
use window_state::{
    apply_window_state, load_window_state, save_window_state, window_state_path, WindowState,
};

const QUICK_ADD_EVENT: &str = "geegeeking://quick-add";
const OPEN_AI_CONFIG_EVENT: &str = "geegeeking://open-ai-config";

pub struct ManagedWindowState {
    path: Option<PathBuf>,
    pub state: Mutex<WindowState>,
}

pub struct AppQuitting(pub AtomicBool);

fn todos_path(app: &AppHandle) -> Result<PathBuf, String> {
    if let Some(custom) = std::env::var_os("GEEGEEKING_DATA_DIR") {
        let dir = PathBuf::from(custom);
        if !dir.as_os_str().is_empty() {
            return Ok(dir.join("todos.json"));
        }
    }
    app.path()
        .app_data_dir()
        .map(|dir| dir.join("todos.json"))
        .map_err(|error| format!("无法定位待办文件：{error}"))
}

pub fn focus_main_window(app: &AppHandle, open_quick_add: bool) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
        if open_quick_add {
            let _ = window.emit(QUICK_ADD_EVENT, ());
        }
    }
}

pub fn open_ai_config_in_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
        let _ = window.emit(OPEN_AI_CONFIG_EVENT, ());
    }
}

pub fn persist_managed_window_state(managed: &ManagedWindowState) {
    let Some(path) = managed.path.as_ref() else {
        return;
    };
    if let Ok(guard) = managed.state.lock() {
        let _ = save_window_state(path, &guard);
    }
}

#[tauri::command]
async fn list_todos(
    app: AppHandle,
    tracker: State<'_, FileSnapshotTracker>,
) -> Result<Vec<Todo>, String> {
    let path = todos_path(&app)?;
    let tracker_clone = tracker.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let todos = list_todos_at(&path)?;
        tracker_clone.record_current_file(&path);
        Ok(todos)
    })
    .await
    .map_err(|error| format!("读取待办任务异常：{error}"))?
}

#[tauri::command]
async fn update_todos(
    app: AppHandle,
    reminder: State<'_, ReminderController>,
    tracker: State<'_, FileSnapshotTracker>,
    change: TodoChange,
) -> Result<Vec<Todo>, String> {
    let path = todos_path(&app)?;
    let tracker_clone = tracker.inner().clone();
    let todos = tauri::async_runtime::spawn_blocking(move || {
        let updated = update_todos_at(&path, change)?;
        tracker_clone.record_current_file(&path);
        Ok::<Vec<Todo>, String>(updated)
    })
    .await
    .map_err(|error| format!("更新待办任务异常：{error}"))??;
    reminder.wake();
    tray::refresh_tray_tooltip(&app, &todos);
    Ok(todos)
}

#[tauri::command]
fn set_window_pin(
    app: AppHandle,
    managed: State<'_, ManagedWindowState>,
    pinned: bool,
) -> Result<bool, String> {
    let window = app.get_webview_window("main").ok_or("找不到主窗口")?;
    window
        .set_always_on_top(pinned)
        .map_err(|error| format!("窗口置顶切换失败：{error}"))?;
    if let Ok(mut guard) = managed.state.lock() {
        guard.always_on_top = pinned;
    }
    persist_managed_window_state(&managed);
    Ok(pinned)
}

#[tauri::command]
fn get_ai_integration_config(app: AppHandle) -> Result<AiIntegrationConfig, String> {
    let data_path = todos_path(&app)?;
    let mcp_path = resolve_mcp_binary_path();
    Ok(build_ai_integration_config(&mcp_path, &data_path))
}

/// 当前 GeeGeeKing 对应的 MCP 程序路径，以及它是否为可用的非空可执行文件。
fn current_mcp_binary() -> (String, bool) {
    let path = resolve_mcp_binary_path();
    let ready = std::fs::metadata(&path)
        .map(|m| m.is_file() && m.len() > 0)
        .unwrap_or(false);
    (path.to_string_lossy().to_string(), ready)
}

#[tauri::command]
async fn get_ai_setup_status() -> Result<Vec<AgentSetupStatus>, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let (command, ready) = current_mcp_binary();
        [AgentTarget::Codex, AgentTarget::Antigravity]
            .into_iter()
            .map(|target| {
                let path = ai_setup::default_config_path(target)?;
                Ok(ai_setup::inspect_target(target, &path, &command, ready))
            })
            .collect::<Result<Vec<_>, String>>()
    })
    .await
    .map_err(|error| format!("检测 AI 接入状态异常：{error}"))?
}

#[tauri::command]
async fn apply_ai_setup(target: AgentTarget) -> Result<ApplyOutcome, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (command, ready) = current_mcp_binary();
        let path = ai_setup::default_config_path(target)?;
        ai_setup::apply_target(target, &path, &command, ready)
    })
    .await
    .map_err(|error| format!("写入 AI 接入配置异常：{error}"))?
}

fn register_quick_add_shortcut(app: &AppHandle) {
    // 优先注册 Alt+Shift+G，被其他软件占用时自动回退到 Ctrl+Alt+G，避免启动失败。
    let candidates = [
        Shortcut::new(Some(Modifiers::ALT | Modifiers::SHIFT), Code::KeyG),
        Shortcut::new(Some(Modifiers::CONTROL | Modifiers::ALT), Code::KeyG),
    ];

    for shortcut in candidates {
        let register_result = app.global_shortcut().on_shortcut(shortcut, |app, _, event| {
            if event.state() == ShortcutState::Pressed {
                focus_main_window(app, true);
            }
        });
        if register_result.is_ok() {
            return;
        }
    }
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            focus_main_window(app, false);
        }))
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            None,
        ))
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .setup(|app| {
            let state_path = app
                .path()
                .app_data_dir()
                .ok()
                .map(|dir| window_state_path(&dir));
            let initial_state = state_path
                .as_deref()
                .map(load_window_state)
                .unwrap_or_default();
            let notifications_enabled = initial_state.notifications_enabled;
            let ai_alerts = AiAlertSwitch::new(initial_state.ai_alerts_enabled);

            if let Some(window) = app.get_webview_window("main") {
                apply_window_state(&window, &initial_state);
            }

            app.manage(ManagedWindowState {
                path: state_path,
                state: Mutex::new(initial_state),
            });
            app.manage(AppQuitting(AtomicBool::new(false)));

            let data_path_opt = todos_path(app.handle()).ok();
            let controller = spawn_reminder_worker(
                app.handle().clone(),
                data_path_opt.clone(),
                notifications_enabled,
            );
            let snapshot_tracker = FileSnapshotTracker::new();
            if let Some(ref watch_path) = data_path_opt {
                spawn_todos_watcher(
                    app.handle().clone(),
                    watch_path.clone(),
                    snapshot_tracker.clone(),
                    controller.clone(),
                    ai_alerts.clone(),
                );
            }
            app.manage(snapshot_tracker);
            app.manage(controller);
            app.manage(ai_alerts);

            tray::setup_tray(app.handle())?;
            if let Some(ref path) = data_path_opt {
                if let Ok(todos) = list_todos_at(path) {
                    tray::refresh_tray_tooltip(app.handle(), &todos);
                }
            }
            register_quick_add_shortcut(app.handle());

            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() != "main" {
                return;
            }
            let managed = window.state::<ManagedWindowState>();
            match event {
                WindowEvent::Moved(pos) => {
                    if window.is_visible().unwrap_or(false)
                        && !window.is_minimized().unwrap_or(false)
                    {
                        if let Ok(mut guard) = managed.state.lock() {
                            guard.x = Some(pos.x);
                            guard.y = Some(pos.y);
                        }
                    }
                }
                WindowEvent::Resized(size) => {
                    if window.is_visible().unwrap_or(false)
                        && !window.is_minimized().unwrap_or(false)
                        && size.width > 0
                        && size.height > 0
                    {
                        if let Ok(mut guard) = managed.state.lock() {
                            guard.width = Some(size.width);
                            guard.height = Some(size.height);
                        }
                    }
                }
                WindowEvent::CloseRequested { api, .. } => {
                    persist_managed_window_state(&managed);
                    if !window
                        .state::<AppQuitting>()
                        .0
                        .load(Ordering::Relaxed)
                    {
                        // 点击关闭按钮时收入系统托盘，保持全局热键与后台提醒在线；真正退出从托盘菜单触发。
                        api.prevent_close();
                        let _ = window.hide();
                    }
                }
                _ => {}
            }
        })
        .invoke_handler(tauri::generate_handler![
            list_todos,
            update_todos,
            set_window_pin,
            get_ai_integration_config,
            get_ai_setup_status,
            apply_ai_setup
        ])
        .run(tauri::generate_context!())
        .expect("无法启动 GeeGeeKing");
}
