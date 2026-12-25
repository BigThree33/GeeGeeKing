use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File},
    io::{self, Write},
    path::{Path, PathBuf},
};
use tauri::{PhysicalPosition, PhysicalSize, WebviewWindow};

const MIN_WIDTH: u32 = 336;
const MIN_HEIGHT: u32 = 460;
const MAX_WIDTH: u32 = 2400;
const MAX_HEIGHT: u32 = 2400;

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowState {
    pub x: Option<i32>,
    pub y: Option<i32>,
    pub width: Option<u32>,
    pub height: Option<u32>,
    #[serde(default = "default_true")]
    pub always_on_top: bool,
    #[serde(default = "default_true")]
    pub notifications_enabled: bool,
    #[serde(default = "default_true")]
    pub ai_alerts_enabled: bool,
}

fn default_true() -> bool {
    true
}

impl Default for WindowState {
    fn default() -> Self {
        Self {
            x: None,
            y: None,
            width: None,
            height: None,
            always_on_top: true,
            notifications_enabled: true,
            ai_alerts_enabled: true,
        }
    }
}

pub fn window_state_path(app_data_dir: &Path) -> PathBuf {
    app_data_dir.join("window-state.json")
}

pub fn load_window_state(path: &Path) -> WindowState {
    match fs::read(path) {
        Ok(data) => serde_json::from_slice(&data).unwrap_or_default(),
        Err(_) => WindowState::default(),
    }
}

pub fn save_window_state(path: &Path, state: &WindowState) -> io::Result<()> {
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir)?;
    }
    let data = serde_json::to_vec_pretty(state).map_err(io::Error::other)?;
    let temporary = path.with_extension("tmp");
    let write = || -> io::Result<()> {
        let mut file = File::create(&temporary)?;
        file.write_all(&data)?;
        file.sync_all()?;
        drop(file);
        fs::rename(&temporary, path)
    };
    write().inspect_err(|_| {
        let _ = fs::remove_file(&temporary);
    })
}

pub fn apply_window_state(window: &WebviewWindow, state: &WindowState) {
    let _ = window.set_always_on_top(state.always_on_top);

    if let (Some(width), Some(height)) = (state.width, state.height) {
        if (MIN_WIDTH..=MAX_WIDTH).contains(&width) && (MIN_HEIGHT..=MAX_HEIGHT).contains(&height) {
            let _ = window.set_size(PhysicalSize::new(width, height));
        }
    }

    if let (Some(x), Some(y)) = (state.x, state.y) {
        if is_position_visible(window, x, y) {
            let _ = window.set_position(PhysicalPosition::new(x, y));
        }
    }
}

fn is_position_visible(window: &WebviewWindow, x: i32, y: i32) -> bool {
    let Ok(monitors) = window.available_monitors() else {
        return false;
    };
    monitors.into_iter().any(|monitor| {
        let pos = monitor.position();
        let size = monitor.size();
        let right = pos.x.saturating_add(size.width as i32);
        let bottom = pos.y.saturating_add(size.height as i32);
        // 至少保证窗口左上区域落在某块可见显示器内，避免拔掉外接屏后窗口丢失。
        x >= pos.x.saturating_sub(120)
            && x <= right.saturating_sub(80)
            && y >= pos.y
            && y <= bottom.saturating_sub(80)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    static COUNTER: AtomicU64 = AtomicU64::new(0);

    #[test]
    fn round_trips_window_state_and_handles_missing_file() {
        let seq = COUNTER.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "geegeeking-winstate-{}-{}",
            std::process::id(),
            seq
        ));
        let path = window_state_path(&dir);

        assert_eq!(load_window_state(&path), WindowState::default());

        let state = WindowState {
            x: Some(120),
            y: Some(80),
            width: Some(360),
            height: Some(560),
            always_on_top: false,
            notifications_enabled: false,
            ai_alerts_enabled: false,
        };
        save_window_state(&path, &state).unwrap();
        assert_eq!(load_window_state(&path), state);

        let _ = fs::remove_dir_all(&dir);
    }
}
