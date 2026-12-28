mod app_info;
mod assets_library;
mod autostart;
mod config_io;
mod conversations;
mod instance_prefs;
mod instances;
mod models;
mod process_explorer;
mod proxy;
mod tray;
mod win_proc;
mod window_icons;
mod wsl;

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use chrono::Local;
use tauri::{AppHandle, Emitter, Manager, State, WindowEvent};
use uuid::Uuid;

use crate::config_io::{
    export_bundle, import_bundle, load_app_config, load_library_manifest, save_app_config,
    save_library_manifest, validate_instance_conflicts,
};
use crate::instances::{
    collect_live_environment, launch_profile, reconcile_instances, start_background_monitor,
    stop_profile,
};
use crate::models::{
    AppConfig, AppMetaInfo, AppSettingsPatch, AssetKind, AssetOrigin, AssetsMatrix,
    BatchToggleAssetsRequest, BootstrapState, BundleResult, CloseBehavior, ConversationDetail,
    ConversationSummary, EnvPolicy, GlobalInstancePrefs, GlobalPrefsState, GlobalPrefsSyncResult,
    IconMode, InstancePrefsStatus, InstanceProfile, InstanceProxyConfig, InstanceProxyMode,
    InstancesSnapshot, LibraryManifest, NewInstanceSyncOptions, ProcessExplorerSnapshot,
    ProxyDiagnostics, ProxyMode, ProxyTestResult, RemoteControlSettings, RunningInstance,
    ShortcutStatus, SyncInstancePrefsResult, SyncMode, SyncTargetAssetsRequest, TestProxyRequest,
    ToggleAssetRequest, UpdateRemoteControlRequest,
};
use crate::wsl::normalize_win_path;

pub struct AppState {
    pub config: Arc<Mutex<AppConfig>>,
    pub manifest: Arc<Mutex<LibraryManifest>>,
    pub running_by_ud: Arc<Mutex<HashMap<String, String>>>,
    pub allow_exit: AtomicBool,
}

fn update_running_map_from_snapshot(
    running_arc: &Arc<Mutex<HashMap<String, String>>>,
    snapshot: &InstancesSnapshot,
) {
    let mut map = HashMap::new();
    for item in &snapshot.managed {
        if item.running {
            map.insert(
                normalize_win_path(&item.profile.user_data_dir),
                item.live_distro.clone(),
            );
        }
    }
    if let Ok(mut guard) = running_arc.lock() {
        *guard = map;
    }
}

async fn run_blocking<T, F>(f: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| format!("后台任务执行失败：{e}"))?
}

fn refresh_snapshot_with_config(
    cfg_arc: &Arc<Mutex<AppConfig>>,
    running_arc: &Arc<Mutex<HashMap<String, String>>>,
) -> Result<InstancesSnapshot, String> {
    let (running, distros, wsl_err) = collect_live_environment();
    let (snapshot, dirty_cfg) = {
        let mut cfg = cfg_arc.lock().map_err(|e| e.to_string())?;
        let (snap, _, dirty) = reconcile_instances(&mut cfg, running, distros, wsl_err);
        (snap, if dirty { Some(cfg.clone()) } else { None })
    };
    update_running_map_from_snapshot(running_arc, &snapshot);
    if let Some(c) = dirty_cfg {
        let _ = save_app_config(&c);
    }
    Ok(snapshot)
}

#[tauri::command]
async fn get_bootstrap_state(state: State<'_, AppState>) -> Result<BootstrapState, String> {
    let cfg_arc = Arc::clone(&state.config);
    let running_arc = Arc::clone(&state.running_by_ud);
    run_blocking(move || {
        let (running, distros, wsl_err) = collect_live_environment();
        let (snapshot, cfg_clone, dirty) = {
            let mut cfg = cfg_arc.lock().map_err(|e| e.to_string())?;
            let (snap, _, dirty) = reconcile_instances(&mut cfg, running, distros, wsl_err);
            (snap, cfg.clone(), dirty)
        };
        update_running_map_from_snapshot(&running_arc, &snapshot);
        if dirty {
            let _ = save_app_config(&cfg_clone);
        }
        Ok(BootstrapState {
            config: cfg_clone,
            instances: snapshot,
            is_preview_mode: false,
        })
    })
    .await
}

#[tauri::command]
async fn refresh_instances(state: State<'_, AppState>) -> Result<InstancesSnapshot, String> {
    let cfg_arc = Arc::clone(&state.config);
    let running_arc = Arc::clone(&state.running_by_ud);
    run_blocking(move || {
        wsl::invalidate_wsl_cache();
        refresh_snapshot_with_config(&cfg_arc, &running_arc)
    })
    .await
}

#[tauri::command]
async fn save_instance(
    app: AppHandle,
    state: State<'_, AppState>,
    mut profile: InstanceProfile,
    template_instance_id: Option<String>,
    sync_options: Option<NewInstanceSyncOptions>,
    create_desktop_shortcut: Option<bool>,
    create_start_menu_shortcut: Option<bool>,
) -> Result<InstancesSnapshot, String> {
    let cfg_arc = Arc::clone(&state.config);
    let manifest_arc = Arc::clone(&state.manifest);
    let running_arc = Arc::clone(&state.running_by_ud);
    let snapshot = run_blocking(move || {
        let saved_id = profile.id.clone();
        if profile.proxy.mode == InstanceProxyMode::Custom {
            profile.proxy.url = proxy::normalize_proxy_url(&profile.proxy.url)?;
        }
        let (created_for_init, updated_for_icon) = {
            let mut cfg = cfg_arc.lock().map_err(|e| e.to_string())?;
            let sys_home = assets_library::default_windows_home();
            let is_existing =
                !profile.id.is_empty() && cfg.instances.iter().any(|i| i.id == profile.id);
            validate_instance_conflicts(
                &cfg.instances,
                &profile,
                if is_existing {
                    Some(profile.id.as_str())
                } else {
                    None
                },
                &sys_home,
            )?;

            let (created, updated) = if is_existing {
                let cloned = profile.clone();
                if let Some(slot) = cfg.instances.iter_mut().find(|i| i.id == profile.id) {
                    *slot = profile;
                }
                (None, Some(cloned))
            } else {
                profile.id = Uuid::new_v4().simple().to_string()[..8].to_string();
                if profile.created_at.is_empty() {
                    profile.created_at = Local::now().to_rfc3339();
                }
                let cloned = profile.clone();
                cfg.instances.push(profile);
                (Some(cloned), None)
            };

            save_app_config(&cfg)?;
            (created.map(|p| (cfg.clone(), p)), updated.map(|p| (cfg.clone(), p)))
        };

        let running_snapshot = running_arc.lock().map_err(|e| e.to_string())?.clone();
        if let Some((cfg_snapshot, new_profile)) = created_for_init {
            let opts = sync_options.unwrap_or(NewInstanceSyncOptions {
                sync_user_settings: true,
                sync_skills: false,
                sync_plugins: false,
                sync_rules: false,
                sync_mcp: false,
                sync_hooks: false,
            });
            let _ = instance_prefs::initialize_new_instance_prefs(
                &cfg_snapshot,
                &running_snapshot,
                &new_profile,
                template_instance_id.as_deref(),
                opts.sync_user_settings,
            );

            let mut kinds = Vec::new();
            if opts.sync_skills {
                kinds.push(AssetKind::Skill);
            }
            if opts.sync_plugins {
                kinds.push(AssetKind::Plugin);
            }
            if opts.sync_rules {
                kinds.push(AssetKind::Rule);
            }
            if opts.sync_mcp {
                kinds.push(AssetKind::Mcp);
            }
            if opts.sync_hooks {
                kinds.push(AssetKind::Hook);
            }
            if !kinds.is_empty() {
                if let Some(tpl_id) = template_instance_id
                    .as_deref()
                    .map(|s| s.trim())
                    .filter(|s| !s.is_empty() && *s != "__none__" && *s != new_profile.id)
                {
                    if let Ok(mut manifest) = manifest_arc.lock() {
                        let _ = assets_library::sync_target_assets(
                            &cfg_snapshot,
                            &mut manifest,
                            &running_snapshot,
                            &SyncTargetAssetsRequest {
                                source_env_key: format!("inst:{tpl_id}"),
                                target_env_key: format!("inst:{}", new_profile.id),
                                kind_filter: None,
                                kinds: Some(kinds),
                                mode: Some(SyncMode::Merge),
                                overwrite_existing: Some(false),
                            },
                        );
                    }
                }
            }

            let live_distro = assets_library::resolve_instance_effective_distro(&new_profile, None);
            if create_desktop_shortcut.unwrap_or(false) {
                let _ = window_icons::create_instance_shortcut(
                    &cfg_snapshot,
                    &new_profile,
                    &live_distro,
                    "desktop",
                );
            }
            if create_start_menu_shortcut.unwrap_or(false) {
                let _ = window_icons::create_instance_shortcut(
                    &cfg_snapshot,
                    &new_profile,
                    &live_distro,
                    "start-menu",
                );
            }
        } else if let Some((cfg_snapshot, upd_profile)) = updated_for_icon {
            let ud_key = normalize_win_path(&upd_profile.user_data_dir);
            let live_opt = running_snapshot.get(&ud_key).map(|s| s.as_str());
            let live_distro = assets_library::resolve_instance_effective_distro(&upd_profile, live_opt);
            window_icons::refresh_existing_shortcuts(&cfg_snapshot, &upd_profile, &live_distro);
        }

        let snap = refresh_snapshot_with_config(&cfg_arc, &running_arc)?;
        if !saved_id.is_empty() {
            if let Ok(cfg_guard) = cfg_arc.lock() {
                window_icons::sync_running_window_icons(&cfg_guard, &snap);
            }
        }
        Ok(snap)
    })
    .await?;
    tray::refresh_tray_menu(&app);
    Ok(snapshot)
}

#[tauri::command]
async fn delete_instance(
    app: AppHandle,
    state: State<'_, AppState>,
    instance_id: String,
    delete_data: bool,
) -> Result<InstancesSnapshot, String> {
    let cfg_arc = Arc::clone(&state.config);
    let running_arc = Arc::clone(&state.running_by_ud);
    let snapshot = run_blocking(move || {
        let target = {
            let mut cfg = cfg_arc.lock().map_err(|e| e.to_string())?;
            let target = cfg
                .instances
                .iter()
                .find(|i| i.id == instance_id)
                .cloned()
                .ok_or_else(|| "未找到目标实例".to_string())?;

            cfg.instances.retain(|i| i.id != instance_id);
            save_app_config(&cfg)?;
            target
        };

        if delete_data {
            let mut errors = Vec::new();
            if !target.user_data_dir.is_empty() && Path::new(&target.user_data_dir).exists() {
                if let Err(e) = fs::remove_dir_all(&target.user_data_dir) {
                    errors.push(format!("{}：{e}", target.user_data_dir));
                }
            }
            let sys_home = normalize_win_path(&assets_library::default_windows_home());
            let ud_norm = normalize_win_path(&target.user_data_dir);
            let home_norm = normalize_win_path(&target.home_dir);
            let has_external_home = target.isolate_home
                && !home_norm.is_empty()
                && home_norm != ud_norm
                && !home_norm.starts_with(&format!("{ud_norm}\\"))
                && home_norm != sys_home;
            if has_external_home && Path::new(&target.home_dir).exists() {
                if let Err(e) = fs::remove_dir_all(&target.home_dir) {
                    errors.push(format!("{}：{e}", target.home_dir));
                }
            }
            if !errors.is_empty() {
                return Err(format!(
                    "配置已移除，但部分目录删除失败：\n{}",
                    errors.join("\n")
                ));
            }
        }

        refresh_snapshot_with_config(&cfg_arc, &running_arc)
    })
    .await?;
    tray::refresh_tray_menu(&app);
    Ok(snapshot)
}

#[tauri::command]
async fn adopt_instance(
    app: AppHandle,
    state: State<'_, AppState>,
    running: RunningInstance,
) -> Result<InstancesSnapshot, String> {
    let cfg_arc = Arc::clone(&state.config);
    let running_arc = Arc::clone(&state.running_by_ud);
    let snapshot = run_blocking(move || {
        {
            let mut cfg = cfg_arc.lock().map_err(|e| e.to_string())?;
            let name = if running.distro.is_empty() {
                "Windows-Instance".to_string()
            } else {
                format!("WSL-{}", running.distro)
            };
            let profile = InstanceProfile {
                id: Uuid::new_v4().simple().to_string()[..8].to_string(),
                name,
                user_data_dir: running.user_data_dir,
                env_policy: EnvPolicy::AutoFollow,
                preferred_distro: running.distro.clone(),
                last_seen_distro: if !running.state_distro.is_empty() {
                    running.state_distro
                } else {
                    running.distro
                },
                isolate_home: false,
                isolate_user_profile: false,
                isolate_config: cfg.default_isolate_config,
                isolate_conversations: cfg.default_isolate_conversations,
                home_dir: String::new(),
                wsl_home_dir: String::new(),
                icon_mode: crate::models::IconMode::Auto,
                icon_path: String::new(),
                proxy: InstanceProxyConfig::default(),
                created_at: Local::now().to_rfc3339(),
            };
            let sys_home = assets_library::default_windows_home();
            validate_instance_conflicts(&cfg.instances, &profile, None, &sys_home)?;
            cfg.instances.push(profile);
            save_app_config(&cfg)?;
        }
        refresh_snapshot_with_config(&cfg_arc, &running_arc)
    })
    .await?;
    tray::refresh_tray_menu(&app);
    Ok(snapshot)
}

fn spawn_apply_icon_after_launch(cfg_snapshot: AppConfig, profile: InstanceProfile) {
    std::thread::spawn(move || {
        for delay_ms in [1800u64, 3000u64] {
            std::thread::sleep(std::time::Duration::from_millis(delay_ms));
            let live_distro = assets_library::resolve_instance_effective_distro(&profile, None);
            if let Ok(ico_path) =
                window_icons::compose_instance_ico(&cfg_snapshot, &profile, &live_distro)
            {
                let ud_key = normalize_win_path(&profile.user_data_dir);
                for ri in instances::discover_running_instances() {
                    if normalize_win_path(&ri.user_data_dir) == ud_key {
                        window_icons::apply_window_identity_for_pid(
                            ri.pid,
                            &profile.id,
                            &ico_path,
                            cfg_snapshot.separate_taskbar_icons,
                        );
                    }
                }
            }
        }
    });
}

#[tauri::command]
async fn launch_instance(
    app: AppHandle,
    state: State<'_, AppState>,
    instance_id: String,
) -> Result<InstancesSnapshot, String> {
    let cfg_arc = Arc::clone(&state.config);
    let running_arc = Arc::clone(&state.running_by_ud);
    let snapshot = run_blocking(move || {
        let (cfg_snapshot, profile) = {
            let cfg = cfg_arc.lock().map_err(|e| e.to_string())?;
            let profile = cfg
                .instances
                .iter()
                .find(|i| i.id == instance_id)
                .cloned()
                .ok_or_else(|| "未找到目标实例".to_string())?;
            (cfg.clone(), profile)
        };
        launch_profile(&cfg_snapshot, &profile)?;
        spawn_apply_icon_after_launch(cfg_snapshot, profile);
        refresh_snapshot_with_config(&cfg_arc, &running_arc)
    })
    .await?;
    tray::refresh_tray_menu(&app);
    Ok(snapshot)
}

#[tauri::command]
async fn focus_instance(
    state: State<'_, AppState>,
    instance_id: String,
) -> Result<bool, String> {
    let cfg_arc = Arc::clone(&state.config);
    run_blocking(move || {
        let user_data_dir = {
            let cfg = cfg_arc.lock().map_err(|e| e.to_string())?;
            cfg.instances
                .iter()
                .find(|i| i.id == instance_id)
                .map(|i| i.user_data_dir.clone())
                .ok_or_else(|| "未找到目标实例".to_string())?
        };
        let ud_key = normalize_win_path(&user_data_dir);
        let matches: Vec<_> = instances::discover_running_instances()
            .into_iter()
            .filter(|ri| normalize_win_path(&ri.user_data_dir) == ud_key)
            .collect();
        if matches.is_empty() {
            return Err("该实例当前未运行".to_string());
        }
        for ri in matches {
            if window_icons::focus_window_for_pid(ri.pid) {
                return Ok(true);
            }
        }
        Ok(false)
    })
    .await
}

#[tauri::command]
async fn restart_instance(
    app: AppHandle,
    state: State<'_, AppState>,
    instance_id: String,
) -> Result<InstancesSnapshot, String> {
    let cfg_arc = Arc::clone(&state.config);
    let running_arc = Arc::clone(&state.running_by_ud);
    let snapshot = run_blocking(move || {
        let (cfg_snapshot, profile) = {
            let cfg = cfg_arc.lock().map_err(|e| e.to_string())?;
            let profile = cfg
                .instances
                .iter()
                .find(|i| i.id == instance_id)
                .cloned()
                .ok_or_else(|| "未找到目标实例".to_string())?;
            (cfg.clone(), profile)
        };
        let _ = stop_profile(&profile.user_data_dir);
        std::thread::sleep(std::time::Duration::from_millis(700));
        launch_profile(&cfg_snapshot, &profile)?;
        spawn_apply_icon_after_launch(cfg_snapshot, profile);
        refresh_snapshot_with_config(&cfg_arc, &running_arc)
    })
    .await?;
    tray::refresh_tray_menu(&app);
    Ok(snapshot)
}

#[tauri::command]
async fn stop_instance(
    app: AppHandle,
    state: State<'_, AppState>,
    instance_id: String,
) -> Result<InstancesSnapshot, String> {
    let cfg_arc = Arc::clone(&state.config);
    let running_arc = Arc::clone(&state.running_by_ud);
    let snapshot = run_blocking(move || {
        let user_data_dir = {
            let cfg = cfg_arc.lock().map_err(|e| e.to_string())?;
            cfg.instances
                .iter()
                .find(|i| i.id == instance_id)
                .map(|i| i.user_data_dir.clone())
                .ok_or_else(|| "未找到目标实例".to_string())?
        };
        stop_profile(&user_data_dir)?;
        refresh_snapshot_with_config(&cfg_arc, &running_arc)
    })
    .await?;
    tray::refresh_tray_menu(&app);
    Ok(snapshot)
}

#[tauri::command]
async fn sync_instance_env(
    app: AppHandle,
    state: State<'_, AppState>,
    instance_id: String,
    action: String,
) -> Result<InstancesSnapshot, String> {
    let cfg_arc = Arc::clone(&state.config);
    let running_arc = Arc::clone(&state.running_by_ud);
    let snapshot = run_blocking(move || {
        let restart_target = {
            let mut cfg = cfg_arc.lock().map_err(|e| e.to_string())?;
            let idx = cfg
                .instances
                .iter()
                .position(|i| i.id == instance_id)
                .ok_or_else(|| "未找到目标实例".to_string())?;

            if action == "adopt-live" {
                let live = cfg.instances[idx].last_seen_distro.clone();
                cfg.instances[idx].preferred_distro = live;
                save_app_config(&cfg)?;
                None
            } else if action == "restart-locked" {
                Some((cfg.clone(), cfg.instances[idx].clone()))
            } else {
                return Err(format!("未知的同步动作：{action}"));
            }
        };

        if let Some((cfg_snapshot, profile)) = restart_target {
            stop_profile(&profile.user_data_dir)?;
            std::thread::sleep(std::time::Duration::from_millis(700));
            launch_profile(&cfg_snapshot, &profile)?;
        }

        refresh_snapshot_with_config(&cfg_arc, &running_arc)
    })
    .await?;
    tray::refresh_tray_menu(&app);
    Ok(snapshot)
}

#[tauri::command]
async fn get_assets_matrix(state: State<'_, AppState>) -> Result<AssetsMatrix, String> {
    let cfg_arc = Arc::clone(&state.config);
    let manifest_arc = Arc::clone(&state.manifest);
    let running_arc = Arc::clone(&state.running_by_ud);
    run_blocking(move || {
        let cfg_clone = cfg_arc.lock().map_err(|e| e.to_string())?.clone();
        let manifest_clone = manifest_arc.lock().map_err(|e| e.to_string())?.clone();
        let running_clone = running_arc.lock().map_err(|e| e.to_string())?.clone();
        Ok(assets_library::build_assets_matrix(
            &cfg_clone,
            &manifest_clone,
            &running_clone,
        ))
    })
    .await
}

#[tauri::command]
async fn toggle_asset_env(
    state: State<'_, AppState>,
    request: ToggleAssetRequest,
) -> Result<AssetsMatrix, String> {
    let cfg_arc = Arc::clone(&state.config);
    let manifest_arc = Arc::clone(&state.manifest);
    let running_arc = Arc::clone(&state.running_by_ud);
    run_blocking(move || {
        let cfg_clone = cfg_arc.lock().map_err(|e| e.to_string())?.clone();
        let running_clone = running_arc.lock().map_err(|e| e.to_string())?.clone();
        let mut manifest = manifest_arc.lock().map_err(|e| e.to_string())?;
        assets_library::toggle_asset_env(&cfg_clone, &mut manifest, &running_clone, &request)
    })
    .await
}

#[tauri::command]
async fn batch_toggle_assets(
    state: State<'_, AppState>,
    request: BatchToggleAssetsRequest,
) -> Result<AssetsMatrix, String> {
    let cfg_arc = Arc::clone(&state.config);
    let manifest_arc = Arc::clone(&state.manifest);
    let running_arc = Arc::clone(&state.running_by_ud);
    run_blocking(move || {
        let cfg_clone = cfg_arc.lock().map_err(|e| e.to_string())?.clone();
        let running_clone = running_arc.lock().map_err(|e| e.to_string())?.clone();
        let mut manifest = manifest_arc.lock().map_err(|e| e.to_string())?;
        assets_library::batch_toggle_assets(&cfg_clone, &mut manifest, &running_clone, &request)
    })
    .await
}

#[tauri::command]
async fn sync_target_assets(
    state: State<'_, AppState>,
    request: SyncTargetAssetsRequest,
) -> Result<AssetsMatrix, String> {
    let cfg_arc = Arc::clone(&state.config);
    let manifest_arc = Arc::clone(&state.manifest);
    let running_arc = Arc::clone(&state.running_by_ud);
    run_blocking(move || {
        let cfg_clone = cfg_arc.lock().map_err(|e| e.to_string())?.clone();
        let running_clone = running_arc.lock().map_err(|e| e.to_string())?.clone();
        let mut manifest = manifest_arc.lock().map_err(|e| e.to_string())?;
        assets_library::sync_target_assets(&cfg_clone, &mut manifest, &running_clone, &request)
    })
    .await
}

#[tauri::command]
async fn get_instance_remote_control(
    state: State<'_, AppState>,
    instance_id: String,
) -> Result<RemoteControlSettings, String> {
    let cfg_arc = Arc::clone(&state.config);
    let running_arc = Arc::clone(&state.running_by_ud);
    run_blocking(move || {
        let cfg_clone = cfg_arc.lock().map_err(|e| e.to_string())?.clone();
        let running_clone = running_arc.lock().map_err(|e| e.to_string())?.clone();
        assets_library::get_instance_remote_control(&cfg_clone, &running_clone, &instance_id)
    })
    .await
}

#[tauri::command]
async fn update_instance_remote_control(
    state: State<'_, AppState>,
    request: UpdateRemoteControlRequest,
) -> Result<RemoteControlSettings, String> {
    let cfg_arc = Arc::clone(&state.config);
    let running_arc = Arc::clone(&state.running_by_ud);
    run_blocking(move || {
        let cfg_clone = cfg_arc.lock().map_err(|e| e.to_string())?.clone();
        let running_clone = running_arc.lock().map_err(|e| e.to_string())?.clone();
        assets_library::update_instance_remote_control(&cfg_clone, &running_clone, &request)
    })
    .await
}

#[tauri::command]
async fn get_global_instance_prefs(
    state: State<'_, AppState>,
) -> Result<GlobalPrefsState, String> {
    let cfg_arc = Arc::clone(&state.config);
    let running_arc = Arc::clone(&state.running_by_ud);
    run_blocking(move || {
        let running_clone = running_arc.lock().map_err(|e| e.to_string())?.clone();
        let (result, dirty_cfg) = {
            let mut cfg = cfg_arc.lock().map_err(|e| e.to_string())?;
            let (st, dirty) = instance_prefs::get_global_prefs_state(&mut cfg, &running_clone);
            (st, if dirty { Some(cfg.clone()) } else { None })
        };
        if let Some(c) = dirty_cfg {
            let _ = save_app_config(&c);
        }
        Ok(result)
    })
    .await
}

#[tauri::command]
async fn save_global_instance_prefs(
    state: State<'_, AppState>,
    mut prefs: GlobalInstancePrefs,
) -> Result<GlobalPrefsSyncResult, String> {
    let cfg_arc = Arc::clone(&state.config);
    let running_arc = Arc::clone(&state.running_by_ud);
    run_blocking(move || {
        prefs.initialized = true;
        let cfg_clone = {
            let mut cfg = cfg_arc.lock().map_err(|e| e.to_string())?;
            cfg.global_instance_prefs = prefs;
            save_app_config(&cfg)?;
            cfg.clone()
        };
        let running_clone = running_arc.lock().map_err(|e| e.to_string())?.clone();
        instance_prefs::apply_global_prefs_to_all(&cfg_clone, &running_clone)
    })
    .await
}

#[tauri::command]
async fn get_instance_prefs_status(
    state: State<'_, AppState>,
    instance_id: String,
) -> Result<InstancePrefsStatus, String> {
    let cfg_arc = Arc::clone(&state.config);
    let running_arc = Arc::clone(&state.running_by_ud);
    run_blocking(move || {
        let cfg_clone = cfg_arc.lock().map_err(|e| e.to_string())?.clone();
        let running_clone = running_arc.lock().map_err(|e| e.to_string())?.clone();
        instance_prefs::get_instance_prefs_status(&cfg_clone, &running_clone, &instance_id)
    })
    .await
}

#[tauri::command]
async fn sync_instance_prefs(
    state: State<'_, AppState>,
    instance_id: String,
    template_instance_id: Option<String>,
) -> Result<SyncInstancePrefsResult, String> {
    let cfg_arc = Arc::clone(&state.config);
    let running_arc = Arc::clone(&state.running_by_ud);
    run_blocking(move || {
        let cfg_clone = cfg_arc.lock().map_err(|e| e.to_string())?.clone();
        let running_clone = running_arc.lock().map_err(|e| e.to_string())?.clone();
        instance_prefs::sync_existing_instance_prefs(
            &cfg_clone,
            &running_clone,
            &instance_id,
            template_instance_id.as_deref(),
        )
    })
    .await
}

#[tauri::command]
async fn ingest_asset_to_library(
    state: State<'_, AppState>,
    asset_id: String,
    source_env_key: Option<String>,
) -> Result<AssetsMatrix, String> {
    let cfg_arc = Arc::clone(&state.config);
    let manifest_arc = Arc::clone(&state.manifest);
    let running_arc = Arc::clone(&state.running_by_ud);
    run_blocking(move || {
        let cfg_clone = cfg_arc.lock().map_err(|e| e.to_string())?.clone();
        let running_clone = running_arc.lock().map_err(|e| e.to_string())?.clone();
        let mut manifest = manifest_arc.lock().map_err(|e| e.to_string())?;
        assets_library::ingest_asset_to_library(
            &cfg_clone,
            &mut manifest,
            &running_clone,
            &asset_id,
            source_env_key.as_deref(),
        )
    })
    .await
}

#[tauri::command]
async fn ingest_all_external_to_library(
    state: State<'_, AppState>,
) -> Result<AssetsMatrix, String> {
    let cfg_arc = Arc::clone(&state.config);
    let manifest_arc = Arc::clone(&state.manifest);
    let running_arc = Arc::clone(&state.running_by_ud);
    run_blocking(move || {
        let cfg_clone = cfg_arc.lock().map_err(|e| e.to_string())?.clone();
        let running_clone = running_arc.lock().map_err(|e| e.to_string())?.clone();
        let mut manifest = manifest_arc.lock().map_err(|e| e.to_string())?;
        assets_library::ingest_all_external_to_library(&cfg_clone, &mut manifest, &running_clone)
    })
    .await
}

#[tauri::command]
async fn list_conversations(
    state: State<'_, AppState>,
    env_key: Option<String>,
    query: Option<String>,
) -> Result<Vec<ConversationSummary>, String> {
    let cfg_arc = Arc::clone(&state.config);
    run_blocking(move || {
        let cfg_clone = cfg_arc.lock().map_err(|e| e.to_string())?.clone();
        Ok(conversations::list_conversations(
            &cfg_clone,
            env_key.as_deref(),
            query.as_deref(),
        ))
    })
    .await
}

#[tauri::command]
async fn get_conversation_detail(
    state: State<'_, AppState>,
    env_key: String,
    conversation_id: String,
) -> Result<ConversationDetail, String> {
    let cfg_arc = Arc::clone(&state.config);
    run_blocking(move || {
        let cfg_clone = cfg_arc.lock().map_err(|e| e.to_string())?.clone();
        conversations::get_conversation_detail(&cfg_clone, &env_key, &conversation_id)
    })
    .await
}

#[tauri::command]
async fn export_conversation_markdown(
    state: State<'_, AppState>,
    env_key: String,
    conversation_id: String,
    target_path: String,
) -> Result<String, String> {
    let cfg_arc = Arc::clone(&state.config);
    run_blocking(move || {
        let cfg_clone = cfg_arc.lock().map_err(|e| e.to_string())?.clone();
        conversations::export_conversation_markdown(
            &cfg_clone,
            &env_key,
            &conversation_id,
            &target_path,
        )
    })
    .await
}

#[tauri::command]
async fn get_proxy_diagnostics(
    state: State<'_, AppState>,
    distro: Option<String>,
) -> Result<ProxyDiagnostics, String> {
    let cfg_arc = Arc::clone(&state.config);
    run_blocking(move || {
        let proxy_cfg = {
            let cfg = cfg_arc.lock().map_err(|e| e.to_string())?;
            cfg.proxy.clone()
        };
        Ok(proxy::get_proxy_diagnostics(&proxy_cfg, distro.as_deref()))
    })
    .await
}

#[tauri::command]
async fn test_proxy_connection(request: TestProxyRequest) -> Result<ProxyTestResult, String> {
    run_blocking(move || proxy::test_proxy_connection(&request)).await
}

#[tauri::command]
fn open_path_in_explorer(path: String) -> Result<(), String> {
    let target = Path::new(&path);
    if !target.exists() {
        return Err(format!("目录尚不存在：{path}"));
    }
    std::process::Command::new("explorer.exe")
        .arg(&path)
        .spawn()
        .map_err(|e| format!("无法打开目录：{e}"))?;
    Ok(())
}

#[tauri::command]
fn update_settings(
    app: AppHandle,
    state: State<'_, AppState>,
    patch: AppSettingsPatch,
) -> Result<AppConfig, String> {
    let (updated, language_changed) = {
        let mut cfg = state.config.lock().map_err(|e| e.to_string())?;
        let mut language_changed = false;
        if let Some(v) = patch.antigravity_exe {
            cfg.antigravity_exe = v;
        }
        if let Some(v) = patch.profiles_root {
            cfg.profiles_root = v;
        }
        if let Some(v) = patch.library_root {
            cfg.library_root = v;
        }
        if let Some(v) = patch.default_wsl_mount_mode {
            cfg.default_wsl_mount_mode = v;
        }
        if let Some(v) = patch.poll_interval_seconds {
            cfg.poll_interval_seconds = v.max(1);
        }
        if let Some(v) = patch.default_isolate_config {
            cfg.default_isolate_config = v;
        }
        if let Some(v) = patch.default_isolate_conversations {
            cfg.default_isolate_conversations = v;
        }
        if let Some(v) = patch.default_isolate_user_profile {
            cfg.default_isolate_user_profile = v;
        }
        if let Some(v) = patch.separate_taskbar_icons {
            cfg.separate_taskbar_icons = v;
        }
        if let Some(v) = patch.close_behavior {
            cfg.close_behavior = v;
        }
        if let Some(v) = patch.language {
            cfg.language = v;
            language_changed = true;
        }
        if let Some(mut v) = patch.proxy {
            if v.mode == ProxyMode::Custom {
                v.url = proxy::normalize_proxy_url(&v.url)?;
            } else {
                v.url = v.url.trim().to_string();
            }
            if v.no_proxy.trim().is_empty() {
                v.no_proxy = crate::models::default_no_proxy();
            }
            cfg.proxy = v;
        }
        save_app_config(&cfg)?;
        (cfg.clone(), language_changed)
    };
    if language_changed {
        tray::apply_window_and_tray_locale(&app);
    }
    Ok(updated)
}

#[tauri::command]
async fn get_instance_shortcuts(
    state: State<'_, AppState>,
    instance_id: String,
) -> Result<ShortcutStatus, String> {
    let cfg_arc = Arc::clone(&state.config);
    run_blocking(move || {
        let cfg = cfg_arc.lock().map_err(|e| e.to_string())?;
        let profile = cfg
            .instances
            .iter()
            .find(|i| i.id == instance_id)
            .ok_or_else(|| format!("未找到实例：{instance_id}"))?;
        Ok(window_icons::get_instance_shortcuts(profile))
    })
    .await
}

#[tauri::command]
async fn create_instance_shortcut(
    state: State<'_, AppState>,
    instance_id: String,
    target: String,
) -> Result<ShortcutStatus, String> {
    let cfg_arc = Arc::clone(&state.config);
    let running_arc = Arc::clone(&state.running_by_ud);
    run_blocking(move || {
        let (cfg_clone, profile) = {
            let cfg = cfg_arc.lock().map_err(|e| e.to_string())?;
            let p = cfg
                .instances
                .iter()
                .find(|i| i.id == instance_id)
                .cloned()
                .ok_or_else(|| format!("未找到实例：{instance_id}"))?;
            (cfg.clone(), p)
        };
        let running = running_arc.lock().map_err(|e| e.to_string())?.clone();
        let ud_key = normalize_win_path(&profile.user_data_dir);
        let live_opt = running.get(&ud_key).map(|s| s.as_str());
        let live_distro = assets_library::resolve_instance_effective_distro(&profile, live_opt);
        window_icons::create_instance_shortcut(&cfg_clone, &profile, &live_distro, &target)
    })
    .await
}

#[tauri::command]
async fn remove_instance_shortcut(
    state: State<'_, AppState>,
    instance_id: String,
    target: String,
) -> Result<ShortcutStatus, String> {
    let cfg_arc = Arc::clone(&state.config);
    run_blocking(move || {
        let cfg = cfg_arc.lock().map_err(|e| e.to_string())?;
        let profile = cfg
            .instances
            .iter()
            .find(|i| i.id == instance_id)
            .ok_or_else(|| format!("未找到实例：{instance_id}"))?;
        window_icons::remove_instance_shortcut(profile, &target)
    })
    .await
}

#[tauri::command]
async fn preview_instance_icon(
    state: State<'_, AppState>,
    icon_mode: IconMode,
    icon_path: String,
    distro: String,
) -> Result<String, String> {
    let cfg_arc = Arc::clone(&state.config);
    run_blocking(move || {
        let cfg = cfg_arc.lock().map_err(|e| e.to_string())?.clone();
        window_icons::render_icon_preview_data_url(&cfg, &icon_mode, &icon_path, &distro)
    })
    .await
}

#[tauri::command]
fn get_autostart_enabled() -> Result<bool, String> {
    Ok(autostart::is_autostart_enabled())
}

#[tauri::command]
fn set_autostart_enabled(enabled: bool) -> Result<bool, String> {
    autostart::set_autostart_enabled(enabled)
}

#[tauri::command]
async fn dismiss_guard_warning(
    state: State<'_, AppState>,
    instance_id: String,
) -> Result<AssetsMatrix, String> {
    let cfg_arc = Arc::clone(&state.config);
    let manifest_arc = Arc::clone(&state.manifest);
    let running_arc = Arc::clone(&state.running_by_ud);
    run_blocking(move || {
        let cfg_clone = {
            let mut cfg = cfg_arc.lock().map_err(|e| e.to_string())?;
            if !cfg.dismissed_guard_warnings.iter().any(|id| id == &instance_id) {
                cfg.dismissed_guard_warnings.push(instance_id);
                save_app_config(&cfg)?;
            }
            cfg.clone()
        };
        let manifest_clone = manifest_arc.lock().map_err(|e| e.to_string())?.clone();
        let running_clone = running_arc.lock().map_err(|e| e.to_string())?.clone();
        Ok(assets_library::build_assets_matrix(
            &cfg_clone,
            &manifest_clone,
            &running_clone,
        ))
    })
    .await
}

#[tauri::command]
async fn export_config_bundle(
    state: State<'_, AppState>,
    target_path: String,
    include_library_assets: bool,
) -> Result<BundleResult, String> {
    let cfg_arc = Arc::clone(&state.config);
    let manifest_arc = Arc::clone(&state.manifest);
    run_blocking(move || {
        let cfg_clone = cfg_arc.lock().map_err(|e| e.to_string())?.clone();
        let manifest_clone = manifest_arc.lock().map_err(|e| e.to_string())?.clone();
        export_bundle(&cfg_clone, &manifest_clone, &target_path, include_library_assets)
    })
    .await
}

#[tauri::command]
async fn import_config_bundle(
    app: AppHandle,
    state: State<'_, AppState>,
    source_path: String,
) -> Result<BootstrapState, String> {
    let cfg_arc = Arc::clone(&state.config);
    let manifest_arc = Arc::clone(&state.manifest);
    let running_arc = Arc::clone(&state.running_by_ud);
    let boot = run_blocking(move || {
        let cloned = {
            let mut cfg = cfg_arc.lock().map_err(|e| e.to_string())?;
            let mut manifest = manifest_arc.lock().map_err(|e| e.to_string())?;
            let imported = import_bundle(&source_path, &cfg.library_root)?;
            let lib_root = cfg.library_root.clone();
            *cfg = imported.config;
            cfg.library_root = lib_root;
            let mut next_manifest = imported.library_manifest;
            for item in &mut next_manifest.items {
                if item.origin == AssetOrigin::Library {
                    item.source_path = match item.kind {
                        AssetKind::Skill => PathBuf::from(&cfg.library_root)
                            .join("skills")
                            .join(&item.name)
                            .to_string_lossy()
                            .to_string(),
                        AssetKind::Plugin => PathBuf::from(&cfg.library_root)
                            .join("plugins")
                            .join(&item.name)
                            .to_string_lossy()
                            .to_string(),
                        AssetKind::Mcp => PathBuf::from(&cfg.library_root)
                            .join("mcp")
                            .join(format!("{}.json", item.name))
                            .to_string_lossy()
                            .to_string(),
                        AssetKind::Rule => {
                            let base = PathBuf::from(&cfg.library_root).join("rules");
                            if let Some(f) = item.name.strip_prefix("rules/") {
                                base.join("rules").join(f)
                            } else {
                                base.join(&item.name)
                            }
                            .to_string_lossy()
                            .to_string()
                        }
                        AssetKind::Hook => PathBuf::from(&cfg.library_root)
                            .join("hooks")
                            .join(format!("{}.json", item.name))
                            .to_string_lossy()
                            .to_string(),
                    };
                }
            }
            *manifest = next_manifest;
            save_app_config(&cfg)?;
            save_library_manifest(&cfg.library_root, &manifest)?;
            cfg.clone()
        };
        let (running, distros, wsl_err) = collect_live_environment();
        let (snapshot, final_cfg, dirty) = {
            let mut cfg = cfg_arc.lock().map_err(|e| e.to_string())?;
            let (snap, _, dirty) = reconcile_instances(&mut cfg, running, distros, wsl_err);
            (snap, cfg.clone(), dirty)
        };
        update_running_map_from_snapshot(&running_arc, &snapshot);
        if dirty {
            let _ = save_app_config(&final_cfg);
        }
        Ok(BootstrapState {
            config: if dirty { final_cfg } else { cloned },
            instances: snapshot,
            is_preview_mode: false,
        })
    })
    .await?;
    tray::refresh_tray_menu(&app);
    Ok(boot)
}

#[tauri::command]
async fn get_app_meta_info(state: State<'_, AppState>) -> Result<AppMetaInfo, String> {
    let cfg_arc = Arc::clone(&state.config);
    run_blocking(move || {
        let cfg = cfg_arc.lock().map_err(|e| e.to_string())?.clone();
        Ok(app_info::collect_app_meta_info(&cfg))
    })
    .await
}

#[tauri::command]
fn open_external_url(url: String) -> Result<(), String> {
    app_info::open_external_url(&url)
}

#[tauri::command]
async fn get_process_explorer(
    state: State<'_, AppState>,
) -> Result<ProcessExplorerSnapshot, String> {
    let cfg_arc = Arc::clone(&state.config);
    run_blocking(move || {
        let cfg = cfg_arc.lock().map_err(|e| e.to_string())?.clone();
        process_explorer::collect_process_explorer(&cfg)
    })
    .await
}

#[tauri::command]
fn resolve_close_request(
    app: AppHandle,
    state: State<'_, AppState>,
    action: String,
    remember: bool,
) -> Result<AppConfig, String> {
    let chosen = match action.as_str() {
        "minimize-to-tray" => CloseBehavior::MinimizeToTray,
        "exit" => CloseBehavior::Exit,
        _ => return Err(format!("未知的关闭动作：{action}")),
    };
    let updated_cfg = {
        let mut cfg = state.config.lock().map_err(|e| e.to_string())?;
        if remember {
            cfg.close_behavior = chosen.clone();
            save_app_config(&cfg)?;
        }
        cfg.clone()
    };
    match chosen {
        CloseBehavior::MinimizeToTray => {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.hide();
            }
        }
        CloseBehavior::Exit => {
            tray::cleanup_tray_and_exit(&app);
        }
        CloseBehavior::Ask => {}
    }
    Ok(updated_cfg)
}

#[tauri::command]
fn exit_manager(app: AppHandle) {
    tray::cleanup_tray_and_exit(&app);
}

fn parse_launch_instance_arg() -> Option<String> {
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        if arg == "--launch-instance" {
            return args.next().filter(|s| !s.trim().is_empty());
        }
        if let Some(rest) = arg.strip_prefix("--launch-instance=") {
            if !rest.trim().is_empty() {
                return Some(rest.trim().to_string());
            }
        }
    }
    None
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    if let Some(instance_id) = parse_launch_instance_arg() {
        let cfg = load_app_config();
        if let Some(profile) = cfg.instances.iter().find(|i| i.id == instance_id).cloned() {
            let ud_key = normalize_win_path(&profile.user_data_dir);
            let live_distro = assets_library::resolve_instance_effective_distro(&profile, None);
            let ico_opt = window_icons::compose_instance_ico(&cfg, &profile, &live_distro).ok();
            for ri in instances::discover_running_instances() {
                if normalize_win_path(&ri.user_data_dir) == ud_key
                    && window_icons::focus_window_for_pid(ri.pid)
                {
                    if let Some(ref ico_path) = ico_opt {
                        window_icons::apply_window_identity_for_pid(
                            ri.pid,
                            &profile.id,
                            ico_path,
                            cfg.separate_taskbar_icons,
                        );
                    }
                    return;
                }
            }
            if launch_profile(&cfg, &profile).is_ok() {
                if let Some(ico_path) = ico_opt {
                    for _ in 0..12 {
                        std::thread::sleep(std::time::Duration::from_millis(500));
                        let mut applied = false;
                        for ri in instances::discover_running_instances() {
                            if normalize_win_path(&ri.user_data_dir) == ud_key {
                                window_icons::apply_window_identity_for_pid(
                                    ri.pid,
                                    &profile.id,
                                    &ico_path,
                                    cfg.separate_taskbar_icons,
                                );
                                applied = true;
                            }
                        }
                        if applied {
                            std::thread::sleep(std::time::Duration::from_millis(1200));
                            break;
                        }
                    }
                }
            }
        }
        return;
    }

    let start_minimized = std::env::args().any(|a| a == "--minimized");

    let initial_cfg = load_app_config();
    let initial_manifest = load_library_manifest(&initial_cfg.library_root);
    let shared_cfg = Arc::new(Mutex::new(initial_cfg));
    let shared_manifest = Arc::new(Mutex::new(initial_manifest));
    let shared_running = Arc::new(Mutex::new(HashMap::new()));
    let monitor_cfg = Arc::clone(&shared_cfg);
    let monitor_running = Arc::clone(&shared_running);

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(AppState {
            config: shared_cfg,
            manifest: shared_manifest,
            running_by_ud: shared_running,
            allow_exit: AtomicBool::new(false),
        })
        .setup(move |app| {
            let handle = app.handle().clone();
            tray::setup_tray(&handle)?;
            tray::apply_window_and_tray_locale(&handle);
            if start_minimized {
                if let Some(w) = handle.get_webview_window("main") {
                    let _ = w.hide();
                }
            }
            start_background_monitor(handle, monitor_cfg, monitor_running);
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                let state = window.state::<AppState>();
                if state.allow_exit.load(Ordering::SeqCst) {
                    return;
                }
                let behavior = state
                    .config
                    .lock()
                    .map(|c| c.close_behavior.clone())
                    .unwrap_or(CloseBehavior::Ask);
                api.prevent_close();
                match behavior {
                    CloseBehavior::MinimizeToTray => {
                        let _ = window.hide();
                    }
                    CloseBehavior::Exit => {
                        tray::cleanup_tray_and_exit(window.app_handle());
                    }
                    CloseBehavior::Ask => {
                        let _ = window.show();
                        let _ = window.unminimize();
                        let _ = window.set_focus();
                        let _ = window.emit("app://close-requested", ());
                    }
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_bootstrap_state,
            refresh_instances,
            save_instance,
            delete_instance,
            adopt_instance,
            launch_instance,
            focus_instance,
            restart_instance,
            stop_instance,
            sync_instance_env,
            get_assets_matrix,
            toggle_asset_env,
            batch_toggle_assets,
            sync_target_assets,
            get_instance_remote_control,
            update_instance_remote_control,
            get_global_instance_prefs,
            save_global_instance_prefs,
            get_instance_prefs_status,
            sync_instance_prefs,
            ingest_asset_to_library,
            ingest_all_external_to_library,
            list_conversations,
            get_conversation_detail,
            export_conversation_markdown,
            open_path_in_explorer,
            update_settings,
            get_proxy_diagnostics,
            test_proxy_connection,
            export_config_bundle,
            import_config_bundle,
            get_instance_shortcuts,
            create_instance_shortcut,
            remove_instance_shortcut,
            preview_instance_icon,
            get_autostart_enabled,
            set_autostart_enabled,
            dismiss_guard_warning,
            get_app_meta_info,
            open_external_url,
            get_process_explorer,
            resolve_close_request,
            exit_manager,
        ])
        .run(tauri::generate_context!())
        .expect("启动 Tauri 应用失败");
}
