#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod storage;
mod window_state;

use std::{path::PathBuf, sync::Mutex};
use storage::{list_todos_at, update_todos_at, Todo, TodoChange};
use tauri::{AppHandle, Emitter, Manager, State, WindowEvent};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};
use window_state::{
    apply_window_state, load_window_state, save_window_state, window_state_path, WindowState,
};

const QUICK_ADD_EVENT: &str = "geegeeking://quick-add";

struct ManagedWindowState {
    path: Option<PathBuf>,
    state: Mutex<WindowState>,
}

struct RegisteredShortcut(Option<String>);

fn todos_path(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|dir| dir.join("todos.json"))
        .map_err(|error| format!("无法定位待办文件：{error}"))
}

fn focus_main_window(app: &AppHandle, open_quick_add: bool) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
        if open_quick_add {
            let _ = window.emit(QUICK_ADD_EVENT, ());
        }
    }
}

fn persist_managed_window_state(managed: &ManagedWindowState) {
    let Some(path) = managed.path.as_ref() else {
        return;
    };
    if let Ok(guard) = managed.state.lock() {
        let _ = save_window_state(path, &guard);
    }
}

#[tauri::command]
async fn list_todos(app: AppHandle) -> Result<Vec<Todo>, String> {
    let path = todos_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || list_todos_at(&path))
        .await
        .map_err(|error| format!("读取待办任务异常：{error}"))?
}

#[tauri::command]
async fn update_todos(app: AppHandle, change: TodoChange) -> Result<Vec<Todo>, String> {
    let path = todos_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || update_todos_at(&path, change))
        .await
        .map_err(|error| format!("更新待办任务异常：{error}"))?
}

#[tauri::command]
fn get_quick_add_shortcut(shortcut: State<'_, RegisteredShortcut>) -> Option<String> {
    shortcut.0.clone()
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

fn register_quick_add_shortcut(app: &AppHandle) -> Option<String> {
    // 优先注册 Alt+Shift+G，被其他软件占用时自动回退到 Ctrl+Alt+G，避免启动失败。
    let candidates = [
        (
            Shortcut::new(Some(Modifiers::ALT | Modifiers::SHIFT), Code::KeyG),
            "Alt+Shift+G",
        ),
        (
            Shortcut::new(Some(Modifiers::CONTROL | Modifiers::ALT), Code::KeyG),
            "Ctrl+Alt+G",
        ),
    ];

    for (shortcut, label) in candidates {
        let register_result = app.global_shortcut().on_shortcut(shortcut, |app, _, event| {
            if event.state() == ShortcutState::Pressed {
                focus_main_window(app, true);
            }
        });
        if register_result.is_ok() {
            return Some(label.into());
        }
    }
    None
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            focus_main_window(app, false);
        }))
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

            if let Some(window) = app.get_webview_window("main") {
                apply_window_state(&window, &initial_state);
            }

            app.manage(ManagedWindowState {
                path: state_path,
                state: Mutex::new(initial_state),
            });

            let active_shortcut = register_quick_add_shortcut(app.handle());
            app.manage(RegisteredShortcut(active_shortcut));

            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() != "main" {
                return;
            }
            let managed = window.state::<ManagedWindowState>();
            match event {
                WindowEvent::Moved(pos) => {
                    if !window.is_minimized().unwrap_or(false) {
                        if let Ok(mut guard) = managed.state.lock() {
                            guard.x = Some(pos.x);
                            guard.y = Some(pos.y);
                        }
                    }
                }
                WindowEvent::Resized(size) => {
                    if !window.is_minimized().unwrap_or(false)
                        && size.width > 0
                        && size.height > 0
                    {
                        if let Ok(mut guard) = managed.state.lock() {
                            guard.width = Some(size.width);
                            guard.height = Some(size.height);
                        }
                    }
                }
                WindowEvent::CloseRequested { .. } => {
                    persist_managed_window_state(&managed);
                }
                _ => {}
            }
        })
        .invoke_handler(tauri::generate_handler![
            list_todos,
            update_todos,
            get_quick_add_shortcut,
            set_window_pin
        ])
        .run(tauri::generate_context!())
        .expect("无法启动 GeeGeeKing");
}
