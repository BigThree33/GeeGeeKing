#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod storage;

use std::path::PathBuf;
use storage::{list_todos_at, update_todos_at, Todo, TodoChange};
use tauri::{AppHandle, Manager};

fn todos_path(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|dir| dir.join("todos.json"))
        .map_err(|error| format!("无法定位待办文件：{error}"))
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

fn main() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![list_todos, update_todos])
        .run(tauri::generate_context!())
        .expect("无法启动 GeeGeeKing");
}
