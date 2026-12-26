use std::sync::atomic::Ordering;
use tauri::menu::{MenuBuilder, MenuItemBuilder, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager};

use crate::instances::{discover_running_instances, launch_profile};
use crate::window_icons::focus_window_for_pid;
use crate::wsl::normalize_win_path;
use crate::AppState;

pub fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

pub fn toggle_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let visible = window.is_visible().unwrap_or(false);
        let minimized = window.is_minimized().unwrap_or(false);
        if visible && !minimized {
            let _ = window.hide();
            return;
        }
    }
    show_main_window(app);
}

pub fn cleanup_tray_and_exit(app: &AppHandle) {
    let state = app.state::<AppState>();
    state.allow_exit.store(true, Ordering::SeqCst);
    if let Some(tray) = app.tray_by_id("main-tray") {
        let _ = tray.set_visible(false);
        let _ = app.remove_tray_by_id("main-tray");
    }
    app.exit(0);
}

pub fn build_tray_menu(app: &AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    let state = app.state::<AppState>();
    let instances = state
        .config
        .lock()
        .map(|c| c.instances.clone())
        .unwrap_or_default();
    let running_map = state
        .running_by_ud
        .lock()
        .map(|r| r.clone())
        .unwrap_or_default();

    let mut builder = MenuBuilder::new(app);
    let show_item = MenuItemBuilder::with_id("tray:show", "显示主窗口").build(app)?;
    builder = builder.item(&show_item);

    if !instances.is_empty() {
        builder = builder.item(&PredefinedMenuItem::separator(app)?);
        for inst in instances {
            let env_label = if inst.preferred_distro.is_empty() {
                "Windows"
            } else {
                inst.preferred_distro.as_str()
            };
            let is_running = running_map.contains_key(&normalize_win_path(&inst.user_data_dir));
            let (item_id, label) = if is_running {
                (
                    format!("focus:{}", inst.id),
                    format!("● 运行中：{} [{}]（切到前台）", inst.name, env_label),
                )
            } else {
                (
                    format!("launch:{}", inst.id),
                    format!("启动：{} [{}]", inst.name, env_label),
                )
            };
            let item = MenuItemBuilder::with_id(item_id, label).build(app)?;
            builder = builder.item(&item);
        }
    }

    builder = builder.item(&PredefinedMenuItem::separator(app)?);
    let exit_item = MenuItemBuilder::with_id("tray:exit", "退出接管（不关闭已运行实例）").build(app)?;
    builder = builder.item(&exit_item);
    builder.build()
}

pub fn setup_tray(app: &AppHandle) -> tauri::Result<()> {
    let menu = build_tray_menu(app)?;
    let mut tray_builder = TrayIconBuilder::with_id("main-tray")
        .menu(&menu)
        .tooltip("Antigravity WSL 环境管理器")
        .on_menu_event(|app, event| {
            let id = event.id().as_ref();
            if id == "tray:show" {
                show_main_window(app);
            } else if id == "tray:exit" {
                cleanup_tray_and_exit(app);
            } else if let Some(inst_id) = id.strip_prefix("focus:") {
                let target = {
                    let state = app.state::<AppState>();
                    state.config.lock().ok().and_then(|cfg| {
                        cfg.instances
                            .iter()
                            .find(|i| i.id == inst_id)
                            .cloned()
                            .map(|profile| (cfg.clone(), profile))
                    })
                };
                if let Some((cfg, profile)) = target {
                    let ud_key = normalize_win_path(&profile.user_data_dir);
                    let mut focused = false;
                    for ri in discover_running_instances() {
                        if normalize_win_path(&ri.user_data_dir) == ud_key
                            && focus_window_for_pid(ri.pid)
                        {
                            focused = true;
                            break;
                        }
                    }
                    if !focused {
                        let _ = launch_profile(&cfg, &profile);
                    }
                }
            } else if let Some(inst_id) = id.strip_prefix("launch:") {
                let launch_target = {
                    let state = app.state::<AppState>();
                    let result = state.config.lock().ok().and_then(|cfg| {
                        cfg.instances
                            .iter()
                            .find(|i| i.id == inst_id)
                            .cloned()
                            .map(|profile| (cfg.clone(), profile))
                    });
                    result
                };
                if let Some((cfg, profile)) = launch_target {
                    let _ = launch_profile(&cfg, &profile);
                }
            }
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                toggle_main_window(tray.app_handle());
            }
        });

    if let Some(icon) = app.default_window_icon() {
        tray_builder = tray_builder.icon(icon.clone());
    }

    tray_builder.build(app)?;
    Ok(())
}

pub fn refresh_tray_menu(app: &AppHandle) {
    if let Some(tray) = app.tray_by_id("main-tray") {
        if let Ok(menu) = build_tray_menu(app) {
            let _ = tray.set_menu(Some(menu));
        }
    }
}
