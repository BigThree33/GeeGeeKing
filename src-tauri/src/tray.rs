use std::sync::atomic::Ordering;
use tauri::{
    menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Manager,
};
use tauri_plugin_autostart::ManagerExt;

use crate::{
    ai_attention::{tray_tooltip_text, AiAlertSwitch},
    focus_main_window, open_ai_config_in_window, persist_managed_window_state,
    reminder::ReminderController,
    storage::Todo,
    AppQuitting, ManagedWindowState,
};

const TRAY_ID: &str = "main-tray";
const MENU_SHOW: &str = "tray_show";
const MENU_QUICK_ADD: &str = "tray_quick_add";
const MENU_AI_CONFIG: &str = "tray_ai_config";
const MENU_NOTIFY: &str = "tray_notify";
const MENU_AI_ALERTS: &str = "tray_ai_alerts";
const MENU_AUTOSTART: &str = "tray_autostart";
const MENU_QUIT: &str = "tray_quit";

/// 按当前 AI 待处理 / 待验收数量刷新托盘悬浮提示。
pub fn refresh_tray_tooltip(app: &AppHandle, todos: &[Todo]) {
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        let _ = tray.set_tooltip(Some(tray_tooltip_text(todos)));
    }
}

pub fn setup_tray(app: &AppHandle) -> tauri::Result<()> {
    let show_item = MenuItem::with_id(app, MENU_SHOW, "显示主窗口", true, None::<&str>)?;
    let quick_add_item =
        MenuItem::with_id(app, MENU_QUICK_ADD, "快速新增待办", true, None::<&str>)?;
    let ai_config_item = MenuItem::with_id(
        app,
        MENU_AI_CONFIG,
        "复制 AI 接入配置…",
        true,
        None::<&str>,
    )?;
    let notify_enabled = app.state::<ReminderController>().is_enabled();
    let notify_item = CheckMenuItem::with_id(
        app,
        MENU_NOTIFY,
        "20分钟内到期提醒",
        true,
        notify_enabled,
        None::<&str>,
    )?;
    let ai_alerts_enabled = app.state::<AiAlertSwitch>().is_enabled();
    let ai_alerts_item = CheckMenuItem::with_id(
        app,
        MENU_AI_ALERTS,
        "AI 待你处理/待验收提醒",
        true,
        ai_alerts_enabled,
        None::<&str>,
    )?;
    let autostart_enabled = app.autolaunch().is_enabled().unwrap_or(false);
    let autostart_item = CheckMenuItem::with_id(
        app,
        MENU_AUTOSTART,
        "开机自启",
        true,
        autostart_enabled,
        None::<&str>,
    )?;
    let quit_item = MenuItem::with_id(app, MENU_QUIT, "退出 GeeGeeKing", true, None::<&str>)?;

    let sep1 = PredefinedMenuItem::separator(app)?;
    let sep2 = PredefinedMenuItem::separator(app)?;

    let menu = Menu::with_items(
        app,
        &[
            &show_item,
            &quick_add_item,
            &ai_config_item,
            &sep1,
            &notify_item,
            &ai_alerts_item,
            &autostart_item,
            &sep2,
            &quit_item,
        ],
    )?;

    let notify_for_event = notify_item.clone();
    let ai_alerts_for_event = ai_alerts_item.clone();
    let autostart_for_event = autostart_item.clone();
    let mut builder = TrayIconBuilder::with_id(TRAY_ID)
        .tooltip("GeeGeeKing · 待办木堆")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(move |app, event| match event.id().as_ref() {
            MENU_SHOW => focus_main_window(app, false),
            MENU_QUICK_ADD => focus_main_window(app, true),
            MENU_AI_CONFIG => open_ai_config_in_window(app),
            MENU_NOTIFY => {
                let controller = app.state::<ReminderController>();
                let next_enabled = !controller.is_enabled();
                controller.set_enabled(next_enabled);
                let managed = app.state::<ManagedWindowState>();
                if let Ok(mut guard) = managed.state.lock() {
                    guard.notifications_enabled = next_enabled;
                }
                persist_managed_window_state(&managed);
                let _ = notify_for_event.set_checked(next_enabled);
            }
            MENU_AI_ALERTS => {
                let switch = app.state::<AiAlertSwitch>();
                let next_enabled = !switch.is_enabled();
                switch.set_enabled(next_enabled);
                let managed = app.state::<ManagedWindowState>();
                if let Ok(mut guard) = managed.state.lock() {
                    guard.ai_alerts_enabled = next_enabled;
                }
                persist_managed_window_state(&managed);
                let _ = ai_alerts_for_event.set_checked(next_enabled);
            }
            MENU_AUTOSTART => {
                let manager = app.autolaunch();
                let currently_enabled = manager.is_enabled().unwrap_or(false);
                let result = if currently_enabled {
                    manager.disable()
                } else {
                    manager.enable()
                };
                if result.is_ok() {
                    let _ = autostart_for_event.set_checked(!currently_enabled);
                } else {
                    let _ = autostart_for_event.set_checked(currently_enabled);
                }
            }
            MENU_QUIT => {
                let managed = app.state::<ManagedWindowState>();
                persist_managed_window_state(&managed);
                app.state::<AppQuitting>().0.store(true, Ordering::Relaxed);
                app.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                focus_main_window(tray.app_handle(), false);
            }
        });

    if let Some(icon) = app.default_window_icon().cloned() {
        builder = builder.icon(icon);
    }

    builder.build(app)?;
    Ok(())
}
