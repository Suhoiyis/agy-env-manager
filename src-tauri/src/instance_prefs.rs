use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

use serde_json::{Map, Value};

use crate::assets_library::{default_windows_home, resolve_instance_effective_distro};
use crate::config_io::write_json_atomic;
use crate::instances::{resolve_windows_isolation_home, resolve_wsl_isolation_root};
use crate::models::{
    AppConfig, AutoUpdatePolicy, GlobalInstancePrefs, GlobalPrefsState, GlobalPrefsSyncResult,
    InstancePrefsStatus, InstanceProfile, SyncInstancePrefsResult,
};
use crate::wsl::{
    acquire_wsl_lease, normalize_linux_path, normalize_win_path, resolve_wsl_home,
    wsl_ensure_dir, wsl_to_unc_path, WslDistroLease,
};

const KEY_KEEP_AWAKE: &str = "keepComputerAwake";
const KEY_RUN_IN_BG: &str = "runInBackground";
const KEY_AUTO_UPDATE: &str = "autoCheckForUpdates";

const KEY_ENABLE_NOTIFICATIONS: &str = "enableNotificationsForSpecialEvents";
const KEY_ENABLE_SOUNDS: &str = "enableSoundsForSpecialEvents";

const EXCLUDED_USER_SETTINGS_KEYS: &[&str] = &[
    "remoteControlEnabled",
    "remoteControlHostname",
    "cliRemoteControlHostname",
    "enterpriseRemoteControlEnabled",
    "activeProfile",
    "googleConfig",
    "permissionGrantsV2Migrated",
    "sandboxEnabledAtV2Migration",
    "permissionGrantsV2GeCleanupDone",
];

struct ResolvedConfigTarget {
    config_json: PathBuf,
    config_dir_key: String,
    is_wsl: bool,
    distro: String,
    linux_cfg_dir: String,
    _lease: Option<WslDistroLease>,
}

pub fn resolve_primary_instance(config: &AppConfig) -> Option<&InstanceProfile> {
    let explicit = config.global_instance_prefs.primary_instance_id.trim();
    if !explicit.is_empty() {
        if let Some(found) = config.instances.iter().find(|i| i.id == explicit) {
            return Some(found);
        }
    }
    if let Some(found) = config
        .instances
        .iter()
        .find(|i| i.preferred_distro.trim().is_empty() && !i.isolate_home)
    {
        return Some(found);
    }
    if let Some(found) = config
        .instances
        .iter()
        .find(|i| i.preferred_distro.trim().is_empty())
    {
        return Some(found);
    }
    config.instances.first()
}

pub fn expected_auto_update_for(
    prefs: &GlobalInstancePrefs,
    resolved_primary_id: &str,
    instance_id: &str,
) -> bool {
    match prefs.auto_update_policy {
        AutoUpdatePolicy::PrimaryOnly => {
            !resolved_primary_id.is_empty() && instance_id == resolved_primary_id
        }
        AutoUpdatePolicy::AllOn => true,
        AutoUpdatePolicy::AllOff => false,
    }
}

pub fn app_storage_path(user_data_dir: &str) -> PathBuf {
    PathBuf::from(user_data_dir).join("app_storage.json")
}

fn parse_storage_bool(val: Option<&Value>, default: bool) -> bool {
    match val {
        Some(Value::Bool(b)) => *b,
        Some(Value::String(s)) => {
            let clean = s.trim();
            if clean.eq_ignore_ascii_case("true") {
                true
            } else if clean.eq_ignore_ascii_case("false") {
                false
            } else {
                default
            }
        }
        _ => default,
    }
}

fn bool_str_value(v: bool) -> Value {
    Value::String(if v { "true" } else { "false" }.to_string())
}

fn read_json_object(path: &Path) -> Result<Value, String> {
    if !path.exists() {
        return Ok(Value::Object(Map::new()));
    }
    let raw = fs::read_to_string(path)
        .map_err(|e| format!("读取 {} 失败：{e}", path.display()))?;
    let trimmed = raw.trim_start_matches('\u{feff}').trim();
    if trimmed.is_empty() {
        return Ok(Value::Object(Map::new()));
    }
    let parsed: Value = serde_json::from_str(trimmed)
        .map_err(|e| format!("解析 {} 失败：{e}", path.display()))?;
    if parsed.is_object() {
        Ok(parsed)
    } else {
        Ok(Value::Object(Map::new()))
    }
}

pub fn read_app_storage_prefs(path: &Path) -> (bool, bool, bool) {
    let raw = match fs::read_to_string(path) {
        Ok(r) => r,
        Err(_) => return (false, false, true),
    };
    let val: Value = match serde_json::from_str(raw.trim_start_matches('\u{feff}')) {
        Ok(v) => v,
        Err(_) => return (false, false, true),
    };
    let keep_awake = parse_storage_bool(val.get(KEY_KEEP_AWAKE), false);
    let run_in_bg = parse_storage_bool(val.get(KEY_RUN_IN_BG), false);
    let auto_update = parse_storage_bool(val.get(KEY_AUTO_UPDATE), true);
    (keep_awake, run_in_bg, auto_update)
}

pub fn write_app_storage_prefs(
    path: &Path,
    keep_awake: bool,
    run_in_bg: bool,
    auto_update: bool,
) -> Result<(), String> {
    let mut root = read_json_object(path)?;
    let obj = root
        .as_object_mut()
        .ok_or_else(|| "app_storage.json 根节点不是对象".to_string())?;
    obj.insert(KEY_KEEP_AWAKE.to_string(), bool_str_value(keep_awake));
    obj.insert(KEY_RUN_IN_BG.to_string(), bool_str_value(run_in_bg));
    obj.insert(KEY_AUTO_UPDATE.to_string(), bool_str_value(auto_update));
    write_json_atomic(path, &root)
}

pub fn read_notification_prefs(config_json_path: &Path) -> (bool, bool) {
    let raw = match fs::read_to_string(config_json_path) {
        Ok(r) => r,
        Err(_) => return (true, true),
    };
    let val: Value = match serde_json::from_str(raw.trim_start_matches('\u{feff}')) {
        Ok(v) => v,
        Err(_) => return (true, true),
    };
    let us = val.get("userSettings");
    let enable_notifications = us
        .and_then(|u| u.get(KEY_ENABLE_NOTIFICATIONS))
        .and_then(|v| v.as_bool())
        .unwrap_or(true);
    let enable_sounds = us
        .and_then(|u| u.get(KEY_ENABLE_SOUNDS))
        .and_then(|v| v.as_bool())
        .unwrap_or(true);
    (enable_notifications, enable_sounds)
}

pub fn write_notification_prefs(
    config_json_path: &Path,
    enable_notifications: bool,
    enable_sounds: bool,
) -> Result<(), String> {
    let mut root = read_json_object(config_json_path)?;
    let root_obj = root
        .as_object_mut()
        .ok_or_else(|| "config.json 根节点不是对象".to_string())?;
    let us_val = root_obj
        .entry("userSettings".to_string())
        .or_insert_with(|| Value::Object(Map::new()));
    if !us_val.is_object() {
        *us_val = Value::Object(Map::new());
    }
    let us_obj = us_val.as_object_mut().unwrap();
    us_obj.insert(
        KEY_ENABLE_NOTIFICATIONS.to_string(),
        Value::Bool(enable_notifications),
    );
    us_obj.insert(KEY_ENABLE_SOUNDS.to_string(), Value::Bool(enable_sounds));
    write_json_atomic(config_json_path, &root)
}

pub fn inherit_user_settings_from_template(
    source_config_json: &Path,
    target_config_json: &Path,
    cross_platform: bool,
) -> Result<usize, String> {
    let raw_src = match fs::read_to_string(source_config_json) {
        Ok(r) => r,
        Err(_) => return Ok(0),
    };
    let src_val: Value = match serde_json::from_str(raw_src.trim_start_matches('\u{feff}')) {
        Ok(v) => v,
        Err(_) => return Ok(0),
    };
    let Some(src_us) = src_val.get("userSettings").and_then(|v| v.as_object()) else {
        return Ok(0);
    };

    let mut dst_root = read_json_object(target_config_json)?;
    let root_obj = dst_root
        .as_object_mut()
        .ok_or_else(|| "目标 config.json 根节点不是对象".to_string())?;
    let dst_us_val = root_obj
        .entry("userSettings".to_string())
        .or_insert_with(|| Value::Object(Map::new()));
    if !dst_us_val.is_object() {
        *dst_us_val = Value::Object(Map::new());
    }
    let dst_us = dst_us_val.as_object_mut().unwrap();

    let mut copied = 0usize;
    for (k, v) in src_us {
        if EXCLUDED_USER_SETTINGS_KEYS.contains(&k.as_str()) {
            continue;
        }
        if cross_platform && k == "shellSetupScript" {
            continue;
        }
        dst_us.insert(k.clone(), v.clone());
        copied += 1;
    }

    if copied > 0 {
        write_json_atomic(target_config_json, &dst_root)?;
    }
    Ok(copied)
}

fn resolve_instance_config_target(
    profile: &InstanceProfile,
    running_map: &HashMap<String, String>,
) -> ResolvedConfigTarget {
    let ud_key = normalize_win_path(&profile.user_data_dir);
    let run_opt = running_map.get(&ud_key).map(|s| s.as_str());
    let eff_distro = resolve_instance_effective_distro(profile, run_opt);
    let isolated_cfg = profile.isolate_home && profile.isolate_config;

    if eff_distro.is_empty() {
        let home = if isolated_cfg {
            resolve_windows_isolation_home(profile)
        } else {
            default_windows_home()
        };
        let cfg_dir = PathBuf::from(home).join(".gemini").join("config");
        let cfg_key = format!("win:{}", normalize_win_path(&cfg_dir.to_string_lossy()));
        ResolvedConfigTarget {
            config_json: cfg_dir.join("config.json"),
            config_dir_key: cfg_key,
            is_wsl: false,
            distro: String::new(),
            linux_cfg_dir: String::new(),
            _lease: None,
        }
    } else {
        let lease = acquire_wsl_lease(&eff_distro);
        let base_home = resolve_wsl_home(&eff_distro).unwrap_or_else(|_| "/root".to_string());
        let root = if isolated_cfg {
            resolve_wsl_isolation_root(profile, &base_home)
        } else {
            base_home
        };
        let linux_cfg_dir = format!("{}/.gemini/config", root.trim_end_matches('/'));
        let cfg_key = format!(
            "wsl:{}:{}",
            eff_distro.trim().to_lowercase(),
            normalize_linux_path(&linux_cfg_dir)
        );
        let unc_cfg_dir = wsl_to_unc_path(&eff_distro, &linux_cfg_dir);
        ResolvedConfigTarget {
            config_json: PathBuf::from(unc_cfg_dir).join("config.json"),
            config_dir_key: cfg_key,
            is_wsl: true,
            distro: eff_distro,
            linux_cfg_dir,
            _lease: Some(lease),
        }
    }
}

fn ensure_config_dir_ready(target: &ResolvedConfigTarget) -> Result<(), String> {
    if target.is_wsl {
        wsl_ensure_dir(&target.distro, &target.linux_cfg_dir)
    } else if let Some(parent) = target.config_json.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("创建配置目录失败 ({}): {e}", parent.display()))
    } else {
        Ok(())
    }
}

/// Only compares instances on the same OS (and same distro for WSL) so checking
/// one instance never wakes unrelated stopped WSL distros.
fn find_shared_config_peers(
    config: &AppConfig,
    running_map: &HashMap<String, String>,
    self_profile: &InstanceProfile,
    self_target: &ResolvedConfigTarget,
) -> Vec<String> {
    let mut peers = Vec::new();
    for other in &config.instances {
        if other.id == self_profile.id {
            continue;
        }
        let ud_key = normalize_win_path(&other.user_data_dir);
        let run_opt = running_map.get(&ud_key).map(|s| s.as_str());
        let other_distro = resolve_instance_effective_distro(other, run_opt);
        if self_target.is_wsl {
            if !other_distro.eq_ignore_ascii_case(&self_target.distro) {
                continue;
            }
        } else if !other_distro.is_empty() {
            continue;
        }
        let other_target = resolve_instance_config_target(other, running_map);
        if other_target.config_dir_key == self_target.config_dir_key {
            peers.push(other.name.clone());
        }
    }
    peers
}

pub fn ensure_global_prefs_initialized(
    config: &mut AppConfig,
    running_map: &HashMap<String, String>,
) -> bool {
    if config.global_instance_prefs.initialized {
        return false;
    }
    let Some(primary) = resolve_primary_instance(config).cloned() else {
        return false;
    };
    let (keep_awake, run_in_bg, _) =
        read_app_storage_prefs(&app_storage_path(&primary.user_data_dir));
    let target = resolve_instance_config_target(&primary, running_map);
    let (enable_notifications, enable_sounds) = read_notification_prefs(&target.config_json);

    config.global_instance_prefs.initialized = true;
    config.global_instance_prefs.keep_computer_awake = keep_awake;
    config.global_instance_prefs.run_in_background = run_in_bg;
    config.global_instance_prefs.enable_notifications = enable_notifications;
    config.global_instance_prefs.enable_sounds = enable_sounds;
    true
}

pub fn get_global_prefs_state(
    config: &mut AppConfig,
    running_map: &HashMap<String, String>,
) -> (GlobalPrefsState, bool) {
    let dirty = ensure_global_prefs_initialized(config, running_map);
    let (resolved_primary_id, resolved_primary_name) = resolve_primary_instance(config)
        .map(|p| (p.id.clone(), p.name.clone()))
        .unwrap_or_default();
    (
        GlobalPrefsState {
            prefs: config.global_instance_prefs.clone(),
            resolved_primary_id,
            resolved_primary_name,
        },
        dirty,
    )
}

pub fn apply_global_prefs_to_instance(
    config: &AppConfig,
    running_map: &HashMap<String, String>,
    profile: &InstanceProfile,
) -> Result<bool, String> {
    let primary_id = resolve_primary_instance(config)
        .map(|p| p.id.as_str())
        .unwrap_or("");
    let prefs = &config.global_instance_prefs;
    let expected_update = expected_auto_update_for(prefs, primary_id, &profile.id);

    write_app_storage_prefs(
        &app_storage_path(&profile.user_data_dir),
        prefs.keep_computer_awake,
        prefs.run_in_background,
        expected_update,
    )?;

    let target = resolve_instance_config_target(profile, running_map);
    ensure_config_dir_ready(&target)?;
    write_notification_prefs(
        &target.config_json,
        prefs.enable_notifications,
        prefs.enable_sounds,
    )?;

    let is_running = running_map.contains_key(&normalize_win_path(&profile.user_data_dir));
    Ok(is_running)
}

pub fn apply_global_prefs_to_all(
    config: &AppConfig,
    running_map: &HashMap<String, String>,
) -> Result<GlobalPrefsSyncResult, String> {
    let (resolved_primary_id, resolved_primary_name) = resolve_primary_instance(config)
        .map(|p| (p.id.clone(), p.name.clone()))
        .unwrap_or_default();
    let prefs = &config.global_instance_prefs;

    let mut synced_instances = 0usize;
    let mut running_need_restart = Vec::new();
    let mut warnings = Vec::new();
    let mut updated_cfg_keys: HashSet<String> = HashSet::new();

    for inst in &config.instances {
        let mut ok_for_inst = true;
        let expected_update = expected_auto_update_for(prefs, &resolved_primary_id, &inst.id);

        if let Err(e) = write_app_storage_prefs(
            &app_storage_path(&inst.user_data_dir),
            prefs.keep_computer_awake,
            prefs.run_in_background,
            expected_update,
        ) {
            ok_for_inst = false;
            warnings.push(format!("{} app_storage.json 写入失败：{e}", inst.name));
        }

        let target = resolve_instance_config_target(inst, running_map);
        if updated_cfg_keys.insert(target.config_dir_key.clone()) {
            if let Err(e) = ensure_config_dir_ready(&target)
                .and_then(|_| {
                    write_notification_prefs(
                        &target.config_json,
                        prefs.enable_notifications,
                        prefs.enable_sounds,
                    )
                })
            {
                ok_for_inst = false;
                warnings.push(format!("{} config.json 写入失败：{e}", inst.name));
            }
        }

        if ok_for_inst {
            synced_instances += 1;
            if running_map.contains_key(&normalize_win_path(&inst.user_data_dir)) {
                running_need_restart.push(inst.name.clone());
            }
        }
    }

    Ok(GlobalPrefsSyncResult {
        prefs: prefs.clone(),
        resolved_primary_id,
        resolved_primary_name,
        synced_instances,
        running_need_restart,
        warnings,
    })
}

pub fn compute_drift_labels(
    prefs: &GlobalInstancePrefs,
    keep_awake: bool,
    run_in_bg: bool,
    auto_update: bool,
    expected_auto_update: bool,
    enable_notifications: bool,
    enable_sounds: bool,
) -> Vec<String> {
    let mut drift = Vec::new();
    if keep_awake != prefs.keep_computer_awake {
        drift.push("防止休眠".to_string());
    }
    if run_in_bg != prefs.run_in_background {
        drift.push("保留在托盘".to_string());
    }
    if auto_update != expected_auto_update {
        drift.push("自动更新".to_string());
    }
    if enable_notifications != prefs.enable_notifications {
        drift.push("系统通知".to_string());
    }
    if enable_sounds != prefs.enable_sounds {
        drift.push("事件提示音".to_string());
    }
    drift
}

pub fn get_instance_prefs_status(
    config: &AppConfig,
    running_map: &HashMap<String, String>,
    instance_id: &str,
) -> Result<InstancePrefsStatus, String> {
    let profile = config
        .instances
        .iter()
        .find(|i| i.id == instance_id)
        .ok_or_else(|| format!("未找到实例：{instance_id}"))?;
    let primary_id = resolve_primary_instance(config)
        .map(|p| p.id.as_str())
        .unwrap_or("");
    let is_primary = !primary_id.is_empty() && profile.id == primary_id;
    let prefs = &config.global_instance_prefs;
    let expected_auto_update = expected_auto_update_for(prefs, primary_id, &profile.id);

    let (keep_awake, run_in_bg, auto_update) =
        read_app_storage_prefs(&app_storage_path(&profile.user_data_dir));
    let target = resolve_instance_config_target(profile, running_map);
    let (enable_notifications, enable_sounds) = read_notification_prefs(&target.config_json);
    let shared_config_with = find_shared_config_peers(config, running_map, profile, &target);

    let drift_labels = compute_drift_labels(
        prefs,
        keep_awake,
        run_in_bg,
        auto_update,
        expected_auto_update,
        enable_notifications,
        enable_sounds,
    );
    let aligned = drift_labels.is_empty();

    Ok(InstancePrefsStatus {
        keep_computer_awake: keep_awake,
        run_in_background: run_in_bg,
        auto_check_for_updates: auto_update,
        enable_notifications,
        enable_sounds,
        expected_auto_update,
        is_primary,
        aligned,
        drift_labels,
        shared_config_with,
    })
}

fn maybe_inherit_template(
    config: &AppConfig,
    running_map: &HashMap<String, String>,
    target_profile: &InstanceProfile,
    template_instance_id: Option<&str>,
) -> Result<usize, String> {
    let Some(raw_id) = template_instance_id else {
        return Ok(0);
    };
    let clean_id = raw_id.trim();
    if clean_id.is_empty() || clean_id == "__none__" || clean_id == target_profile.id {
        return Ok(0);
    }
    let Some(src_profile) = config.instances.iter().find(|i| i.id == clean_id) else {
        return Ok(0);
    };

    let src_target = resolve_instance_config_target(src_profile, running_map);
    let dst_target = resolve_instance_config_target(target_profile, running_map);
    if src_target.config_dir_key == dst_target.config_dir_key {
        return Ok(0);
    }

    ensure_config_dir_ready(&dst_target)?;
    inherit_user_settings_from_template(
        &src_target.config_json,
        &dst_target.config_json,
        src_target.is_wsl != dst_target.is_wsl,
    )
}

pub fn initialize_new_instance_prefs(
    config: &AppConfig,
    running_map: &HashMap<String, String>,
    new_profile: &InstanceProfile,
    template_instance_id: Option<&str>,
    sync_user_settings: bool,
) -> Result<usize, String> {
    let inherited = if sync_user_settings {
        maybe_inherit_template(config, running_map, new_profile, template_instance_id)?
    } else {
        0
    };
    let _ = apply_global_prefs_to_instance(config, running_map, new_profile)?;
    Ok(inherited)
}

pub fn sync_existing_instance_prefs(
    config: &AppConfig,
    running_map: &HashMap<String, String>,
    instance_id: &str,
    template_instance_id: Option<&str>,
) -> Result<SyncInstancePrefsResult, String> {
    let profile = config
        .instances
        .iter()
        .find(|i| i.id == instance_id)
        .ok_or_else(|| format!("未找到实例：{instance_id}"))?;

    let inherited_keys = maybe_inherit_template(config, running_map, profile, template_instance_id)?;
    let running_need_restart = apply_global_prefs_to_instance(config, running_map, profile)?;
    let status = get_instance_prefs_status(config, running_map, instance_id)?;

    Ok(SyncInstancePrefsResult {
        status,
        running_need_restart,
        inherited_keys,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{EnvPolicy, MountMode};

    fn make_instance(id: &str, name: &str, distro: &str, isolate_home: bool) -> InstanceProfile {
        InstanceProfile {
            id: id.to_string(),
            name: name.to_string(),
            user_data_dir: format!(r"D:\AGY-Profiles\{id}"),
            env_policy: EnvPolicy::AutoFollow,
            preferred_distro: distro.to_string(),
            last_seen_distro: distro.to_string(),
            isolate_home,
            isolate_user_profile: false,
            isolate_config: true,
            isolate_conversations: true,
            home_dir: String::new(),
            wsl_home_dir: String::new(),
            icon_mode: crate::models::IconMode::Auto,
            icon_path: String::new(),
            proxy: crate::models::InstanceProxyConfig::default(),
            created_at: String::new(),
        }
    }

    fn make_config(instances: Vec<InstanceProfile>) -> AppConfig {
        AppConfig {
            schema_version: 1,
            antigravity_exe: String::new(),
            profiles_root: String::new(),
            library_root: String::new(),
            default_wsl_mount_mode: MountMode::Symlink,
            poll_interval_seconds: 3,
            default_isolate_config: true,
            default_isolate_conversations: true,
            default_isolate_user_profile: true,
            global_instance_prefs: GlobalInstancePrefs::default(),
            separate_taskbar_icons: true,
            close_behavior: crate::models::CloseBehavior::Ask,
            language: crate::models::LanguagePref::default(),
            dismissed_guard_warnings: Vec::new(),
            proxy: crate::models::ProxyConfig::default(),
            instances,
        }
    }

    #[test]
    fn writes_app_storage_bools_as_strings_preserving_unrelated_keys() {
        let tmp = std::env::temp_dir().join(format!("agy-app-storage-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&tmp).unwrap();
        let path = tmp.join("app_storage.json");
        fs::write(
            &path,
            r##"{"projectsOrder":"[\"a\"]","hubSurfaceBackgroundColor":"#070708","keepComputerAwake":"false"}"##,
        )
        .unwrap();

        write_app_storage_prefs(&path, true, true, false).unwrap();
        let raw = fs::read_to_string(&path).unwrap();
        let val: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(val["projectsOrder"], r#"["a"]"#);
        assert_eq!(val["hubSurfaceBackgroundColor"], "#070708");
        assert_eq!(val["keepComputerAwake"], Value::String("true".to_string()));
        assert_eq!(val["runInBackground"], Value::String("true".to_string()));
        assert_eq!(val["autoCheckForUpdates"], Value::String("false".to_string()));

        let (awake, bg, upd) = read_app_storage_prefs(&path);
        assert!(awake);
        assert!(bg);
        assert!(!upd);
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn writes_notification_prefs_preserving_remote_control_and_other_keys() {
        let tmp = std::env::temp_dir().join(format!("agy-notif-cfg-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&tmp).unwrap();
        let path = tmp.join("config.json");
        fs::write(
            &path,
            r#"{"plugins":{"github":{"enabled":true}},"userSettings":{"remoteControlEnabled":true,"remoteControlHostname":"host-1","themeMode":"DARK"}}"#,
        )
        .unwrap();

        write_notification_prefs(&path, false, true).unwrap();
        let raw = fs::read_to_string(&path).unwrap();
        let val: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(val["plugins"]["github"]["enabled"], true);
        assert_eq!(val["userSettings"]["remoteControlEnabled"], true);
        assert_eq!(val["userSettings"]["remoteControlHostname"], "host-1");
        assert_eq!(val["userSettings"]["themeMode"], "DARK");
        assert_eq!(
            val["userSettings"]["enableNotificationsForSpecialEvents"],
            false
        );
        assert_eq!(val["userSettings"]["enableSoundsForSpecialEvents"], true);

        let (notif, sound) = read_notification_prefs(&path);
        assert!(!notif);
        assert!(sound);
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn inherits_template_user_settings_and_strips_instance_specific_fields() {
        let tmp = std::env::temp_dir().join(format!("agy-inherit-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&tmp).unwrap();
        let src = tmp.join("src.json");
        let dst = tmp.join("dst.json");

        fs::write(
            &src,
            r#"{
              "installationUuid": "src-uuid",
              "sidebarWorkspaces": {"a": {}},
              "userSettings": {
                "themeMode": "DARK",
                "responseLanguage": "zh-CN",
                "enableTerminalSandbox": true,
                "shellSetupScript": "echo hi",
                "remoteControlEnabled": true,
                "remoteControlHostname": "win-host",
                "cliRemoteControlHostname": "cli-host",
                "enterpriseRemoteControlEnabled": true,
                "activeProfile": "work",
                "googleConfig": {"foo": 1},
                "permissionGrantsV2Migrated": true,
                "sandboxEnabledAtV2Migration": true,
                "permissionGrantsV2GeCleanupDone": true
              }
            }"#,
        )
        .unwrap();

        fs::write(
            &dst,
            r#"{
              "installationUuid": "dst-uuid",
              "userSettings": {
                "remoteControlEnabled": false,
                "remoteControlHostname": "wsl-host"
              }
            }"#,
        )
        .unwrap();

        // Cross-platform skips shellSetupScript
        let copied_cross = inherit_user_settings_from_template(&src, &dst, true).unwrap();
        assert_eq!(copied_cross, 3);
        let val: Value = serde_json::from_str(&fs::read_to_string(&dst).unwrap()).unwrap();
        assert_eq!(val["installationUuid"], "dst-uuid");
        assert!(val.get("sidebarWorkspaces").is_none());
        assert_eq!(val["userSettings"]["themeMode"], "DARK");
        assert_eq!(val["userSettings"]["responseLanguage"], "zh-CN");
        assert_eq!(val["userSettings"]["enableTerminalSandbox"], true);
        assert!(val["userSettings"].get("shellSetupScript").is_none());
        assert_eq!(val["userSettings"]["remoteControlEnabled"], false);
        assert_eq!(val["userSettings"]["remoteControlHostname"], "wsl-host");
        assert!(val["userSettings"].get("activeProfile").is_none());
        assert!(val["userSettings"].get("googleConfig").is_none());

        // Same-platform copies shellSetupScript
        let copied_same = inherit_user_settings_from_template(&src, &dst, false).unwrap();
        assert_eq!(copied_same, 4);
        let val2: Value = serde_json::from_str(&fs::read_to_string(&dst).unwrap()).unwrap();
        assert_eq!(val2["userSettings"]["shellSetupScript"], "echo hi");
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn resolves_primary_instance_with_expected_priority() {
        let mut cfg = make_config(vec![
            make_instance("wsl1", "WSL-1", "archlinux", false),
            make_instance("win-iso", "Win-Iso", "", true),
            make_instance("win-main", "Win-Main", "", false),
        ]);
        assert_eq!(resolve_primary_instance(&cfg).unwrap().id, "win-main");

        cfg.global_instance_prefs.primary_instance_id = "wsl1".to_string();
        assert_eq!(resolve_primary_instance(&cfg).unwrap().id, "wsl1");

        cfg.global_instance_prefs.primary_instance_id = "missing".to_string();
        assert_eq!(resolve_primary_instance(&cfg).unwrap().id, "win-main");
    }

    #[test]
    fn detects_drift_against_global_baseline() {
        let prefs = GlobalInstancePrefs {
            initialized: true,
            keep_computer_awake: true,
            run_in_background: true,
            enable_notifications: true,
            enable_sounds: false,
            auto_update_policy: AutoUpdatePolicy::PrimaryOnly,
            primary_instance_id: String::new(),
        };
        let aligned = compute_drift_labels(&prefs, true, true, true, true, true, false);
        assert!(aligned.is_empty());

        let drifted = compute_drift_labels(&prefs, false, true, true, false, false, false);
        assert_eq!(drifted, vec!["防止休眠", "自动更新", "系统通知"]);
    }
}
