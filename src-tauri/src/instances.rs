use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use notify::{Event, RecommendedWatcher, RecursiveMode, Watcher};
use serde::Deserialize;
use tauri::{AppHandle, Emitter};

use crate::config_io::save_app_config;
use crate::models::{
    AppConfig, EnvPolicy, EnvSwitchedEvent, InstanceProfile, InstanceViewItem, InstancesSnapshot,
    RunningInstance,
};
use crate::proxy::{build_launch_proxy_plan, LaunchProxyPlan};
use crate::wsl::{
    append_wslenv, hidden_command, list_wsl_distros, mark_wsl_distro_keep_alive,
    normalize_win_path, resolve_wsl_home, set_active_instance_distros, strip_wslenv_keys,
    wsl_ensure_dir,
};

pub fn default_user_data_dir() -> String {
    dirs::config_dir()
        .map(|p| p.join("Antigravity").to_string_lossy().to_string())
        .unwrap_or_default()
}

pub fn read_wsl_state_distro(user_data_dir: &str) -> String {
    let path = Path::new(user_data_dir).join("wsl_state.json");
    let raw = match fs::read_to_string(path) {
        Ok(r) => r,
        Err(_) => return String::new(),
    };
    let val: serde_json::Value = match serde_json::from_str(raw.trim_start_matches('\u{feff}')) {
        Ok(v) => v,
        Err(_) => return String::new(),
    };
    val.get("distro")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string()
}

pub fn read_cdp_port(user_data_dir: &str) -> String {
    let path = Path::new(user_data_dir).join("DevToolsActivePort");
    let raw = match fs::read_to_string(path) {
        Ok(r) => r,
        Err(_) => return String::new(),
    };
    raw.lines().next().unwrap_or("").trim().to_string()
}

pub fn extract_cli_arg(cmd: &str, key: &str) -> Option<String> {
    let needle = format!("{key}=");
    let lower_cmd = cmd.to_lowercase();
    let lower_needle = needle.to_lowercase();
    let idx = lower_cmd.find(&lower_needle)?;
    let rest = &cmd[idx + needle.len()..];
    if let Some(after_quote) = rest.strip_prefix('"') {
        let end = after_quote.find('"')?;
        return Some(after_quote[..end].to_string());
    }
    let end = rest.find(char::is_whitespace).unwrap_or(rest.len());
    Some(rest[..end].to_string())
}

#[derive(Deserialize)]
struct PsProcRow {
    #[serde(rename = "ProcessId")]
    process_id: u32,
    #[serde(rename = "CommandLine")]
    command_line: Option<String>,
    #[serde(rename = "CreationDate")]
    creation_date: Option<String>,
}

pub fn is_sidecar_or_helper_cmdline(cmd: &str) -> bool {
    let lower = cmd.to_lowercase();
    lower.contains("--type=")
        || lower.contains("--import=")
        || lower.contains("register_loader.js")
        || lower.contains("sidecar_sdk")
}

fn build_running_instance_entry(
    pid: u32,
    cmd: String,
    start_time: String,
    default_ud: &str,
) -> Option<RunningInstance> {
    if cmd.is_empty() || is_sidecar_or_helper_cmdline(&cmd) {
        return None;
    }
    let ud = extract_cli_arg(&cmd, "--user-data-dir")
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| default_ud.to_string());
    let distro_flag = extract_cli_arg(&cmd, "--wsl-distro");
    let has_distro_flag = distro_flag.is_some();
    let state_distro = read_wsl_state_distro(&ud);
    let distro = if has_distro_flag {
        distro_flag.unwrap_or_default()
    } else {
        state_distro.clone()
    };

    Some(RunningInstance {
        pid,
        cdp_port: read_cdp_port(&ud),
        user_data_dir: ud,
        distro,
        state_distro,
        has_distro_flag,
        start_time,
    })
}

pub fn discover_running_instances() -> Vec<RunningInstance> {
    if let Ok(procs) = crate::win_proc::enumerate_processes() {
        let default_ud = default_user_data_dir();
        let mut results = Vec::new();
        for p in procs {
            if !p.name.eq_ignore_ascii_case("Antigravity.exe") {
                continue;
            }
            let details = crate::win_proc::query_process_details(p.pid, false);
            let cmd = details.command_line.unwrap_or_default();
            if let Some(entry) =
                build_running_instance_entry(p.pid, cmd, details.creation_date, &default_ud)
            {
                results.push(entry);
            }
        }
        return results;
    }

    discover_running_instances_powershell_fallback()
}

fn discover_running_instances_powershell_fallback() -> Vec<RunningInstance> {
    let script = r#"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$ErrorActionPreference='SilentlyContinue'
$rows = @(Get-CimInstance Win32_Process -Filter "Name='Antigravity.exe'" |
  Where-Object {
    $_.CommandLine -and
    $_.CommandLine -notmatch '--type=' -and
    $_.CommandLine -notmatch '--import=' -and
    $_.CommandLine -notmatch 'register_loader\.js' -and
    $_.CommandLine -notmatch 'sidecar_sdk'
  } |
  Select-Object ProcessId, CommandLine, @{N='CreationDate';E={if($_.CreationDate){([datetime]$_.CreationDate).ToString('yyyy-MM-dd HH:mm:ss')}else{''}}})
$rows | ConvertTo-Json -Compress -Depth 3
"#;

    let output = match hidden_command("powershell")
        .args(["-NoProfile", "-Command", script])
        .output()
    {
        Ok(o) if o.status.success() => o,
        _ => return Vec::new(),
    };

    let raw = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if raw.is_empty() || raw == "null" {
        return Vec::new();
    }

    let rows: Vec<PsProcRow> = if raw.starts_with('[') {
        serde_json::from_str(&raw).unwrap_or_default()
    } else {
        serde_json::from_str::<PsProcRow>(&raw)
            .map(|r| vec![r])
            .unwrap_or_default()
    };

    let default_ud = default_user_data_dir();
    let mut results = Vec::new();
    for row in rows {
        let cmd = row.command_line.unwrap_or_default();
        if let Some(entry) = build_running_instance_entry(
            row.process_id,
            cmd,
            row.creation_date.unwrap_or_default(),
            &default_ud,
        ) {
            results.push(entry);
        }
    }
    results
}

pub fn reconcile_instances(
    config: &mut AppConfig,
    running: Vec<RunningInstance>,
    wsl_distros: Vec<String>,
    wsl_error: Option<String>,
) -> (InstancesSnapshot, Vec<EnvSwitchedEvent>, bool) {
    let mut by_ud: HashMap<String, RunningInstance> = HashMap::new();
    for ri in &running {
        let key = normalize_win_path(&ri.user_data_dir);
        by_ud.entry(key).or_insert_with(|| ri.clone());
    }

    let mut managed_keys = HashSet::new();
    let mut managed_views = Vec::with_capacity(config.instances.len());
    let mut events = Vec::new();
    let mut dirty = false;

    for profile in &mut config.instances {
        let key = normalize_win_path(&profile.user_data_dir);
        managed_keys.insert(key.clone());
        let ri_opt = by_ud.get(&key);
        let disk_state = read_wsl_state_distro(&profile.user_data_dir);
        let live_distro = if let Some(ri) = ri_opt {
            if !ri.state_distro.is_empty() {
                ri.state_distro.clone()
            } else {
                ri.distro.clone()
            }
        } else if !disk_state.is_empty() {
            disk_state
        } else {
            profile.last_seen_distro.clone()
        };

        let mut env_mismatch = false;
        if let Some(ri) = ri_opt {
            let prev = profile.last_seen_distro.clone();
            if prev != live_distro {
                profile.last_seen_distro = live_distro.clone();
                dirty = true;
                events.push(EnvSwitchedEvent {
                    instance_id: profile.id.clone(),
                    instance_name: profile.name.clone(),
                    previous_distro: prev,
                    new_distro: live_distro.clone(),
                    policy: profile.env_policy.clone(),
                });
            }
            if profile.env_policy == EnvPolicy::AutoFollow {
                if profile.preferred_distro != live_distro {
                    profile.preferred_distro = live_distro.clone();
                    dirty = true;
                }
            } else if profile.preferred_distro != live_distro {
                env_mismatch = true;
            }
            managed_views.push(InstanceViewItem {
                profile: profile.clone(),
                running: true,
                pid: Some(ri.pid),
                cdp_port: ri.cdp_port.clone(),
                live_distro,
                env_mismatch,
            });
        } else {
            managed_views.push(InstanceViewItem {
                profile: profile.clone(),
                running: false,
                pid: None,
                cdp_port: String::new(),
                live_distro,
                env_mismatch: false,
            });
        }
    }

    let mut seen_unmanaged: HashSet<String> = HashSet::new();
    let mut unmanaged: Vec<RunningInstance> = Vec::new();
    for ri in running {
        let key = normalize_win_path(&ri.user_data_dir);
        if managed_keys.contains(&key) {
            continue;
        }
        if seen_unmanaged.insert(key) {
            unmanaged.push(ri);
        }
    }

    let mut active_distros: HashSet<String> = HashSet::new();
    for item in &managed_views {
        if item.running && !item.live_distro.trim().is_empty() {
            active_distros.insert(item.live_distro.trim().to_string());
        }
    }
    for ri in &unmanaged {
        let d = if !ri.state_distro.trim().is_empty() {
            ri.state_distro.trim()
        } else {
            ri.distro.trim()
        };
        if !d.is_empty() {
            active_distros.insert(d.to_string());
        }
    }
    set_active_instance_distros(active_distros);

    (
        InstancesSnapshot {
            wsl_distros,
            wsl_error,
            managed: managed_views,
            unmanaged,
        },
        events,
        dirty,
    )
}

pub fn collect_live_environment() -> (Vec<RunningInstance>, Vec<String>, Option<String>) {
    let (distros, wsl_err) = list_wsl_distros();
    let running = discover_running_instances();
    (running, distros, wsl_err)
}

#[allow(dead_code)]
pub fn build_snapshot(config: &mut AppConfig) -> (InstancesSnapshot, Vec<EnvSwitchedEvent>, bool) {
    let (running, distros, wsl_err) = collect_live_environment();
    reconcile_instances(config, running, distros, wsl_err)
}

pub fn resolve_target_distro(profile: &InstanceProfile) -> String {
    match profile.env_policy {
        EnvPolicy::Locked => profile.preferred_distro.trim().to_string(),
        EnvPolicy::AutoFollow => {
            if !profile.last_seen_distro.trim().is_empty() {
                profile.last_seen_distro.trim().to_string()
            } else {
                profile.preferred_distro.trim().to_string()
            }
        }
    }
}

pub fn resolve_windows_isolation_home(profile: &InstanceProfile) -> String {
    if !profile.home_dir.trim().is_empty() {
        profile.home_dir.trim().to_string()
    } else {
        format!(r"{}\Home", profile.user_data_dir.trim_end_matches(['\\', '/']))
    }
}

pub fn resolve_wsl_isolation_root(profile: &InstanceProfile, resolved_wsl_home: &str) -> String {
    if !profile.wsl_home_dir.trim().is_empty() {
        profile.wsl_home_dir.trim().trim_end_matches('/').to_string()
    } else {
        format!(
            "{}/.agy-instances/{}",
            resolved_wsl_home.trim_end_matches('/'),
            profile.id
        )
    }
}

#[cfg(test)]
pub fn build_launch_env_overrides(
    profile: &InstanceProfile,
    target_distro: &str,
    default_win_home: &str,
    resolved_wsl_home: Option<&str>,
    existing_wslenv: Option<&str>,
) -> Vec<(String, String)> {
    build_launch_env_overrides_with_proxy(
        profile,
        target_distro,
        default_win_home,
        resolved_wsl_home,
        existing_wslenv,
        None,
    )
}

pub fn build_launch_env_overrides_with_proxy(
    profile: &InstanceProfile,
    target_distro: &str,
    default_win_home: &str,
    resolved_wsl_home: Option<&str>,
    existing_wslenv: Option<&str>,
    proxy_plan: Option<&LaunchProxyPlan>,
) -> Vec<(String, String)> {
    let mut envs = Vec::new();
    // Always inject ANTIGRAVITY_USER_DATA_DIR so Powertools Sidecar attaches cleanly.
    envs.push((
        "ANTIGRAVITY_USER_DATA_DIR".to_string(),
        profile.user_data_dir.clone(),
    ));
    let mut wslenv_keys = vec!["ANTIGRAVITY_USER_DATA_DIR/p"];

    let iso_cfg = profile.isolate_home && profile.isolate_config;
    let iso_conv = profile.isolate_home && profile.isolate_conversations;

    if iso_cfg || iso_conv {
        if target_distro.trim().is_empty() {
            let iso_home = resolve_windows_isolation_home(profile);
            let iso_gemini = format!(r"{}\.gemini", iso_home.trim_end_matches(['\\', '/']));
            let iso_app_data = format!(r"{iso_gemini}\antigravity");
            if iso_cfg && iso_conv {
                envs.push(("HOME".to_string(), iso_home.clone()));
                envs.push(("ANTIGRAVITY_GEMINI_DIR".to_string(), iso_gemini));
                envs.push(("ANTIGRAVITY_APP_DATA_DIR".to_string(), iso_app_data));
                if profile.isolate_user_profile {
                    envs.push(("USERPROFILE".to_string(), iso_home));
                }
            } else if iso_cfg {
                envs.push(("ANTIGRAVITY_GEMINI_DIR".to_string(), iso_gemini));
                if !default_win_home.trim().is_empty() {
                    let def_app_data = format!(
                        r"{}\.gemini\antigravity",
                        default_win_home.trim_end_matches(['\\', '/'])
                    );
                    envs.push(("ANTIGRAVITY_APP_DATA_DIR".to_string(), def_app_data));
                }
            } else {
                envs.push(("ANTIGRAVITY_APP_DATA_DIR".to_string(), iso_app_data));
            }
        } else {
            let base_home = resolved_wsl_home.unwrap_or("/root").trim_end_matches('/');
            let wsl_root = resolve_wsl_isolation_root(profile, base_home);
            if iso_cfg && iso_conv {
                envs.push((
                    "ANTIGRAVITY_GEMINI_DIR".to_string(),
                    format!("{wsl_root}/.gemini"),
                ));
                envs.push((
                    "ANTIGRAVITY_APP_DATA_DIR".to_string(),
                    format!("{wsl_root}/.gemini/antigravity"),
                ));
                wslenv_keys.push("ANTIGRAVITY_GEMINI_DIR/u");
                wslenv_keys.push("ANTIGRAVITY_APP_DATA_DIR/u");
            } else if iso_cfg {
                envs.push((
                    "ANTIGRAVITY_GEMINI_DIR".to_string(),
                    format!("{wsl_root}/.gemini"),
                ));
                envs.push((
                    "ANTIGRAVITY_APP_DATA_DIR".to_string(),
                    format!("{base_home}/.gemini/antigravity"),
                ));
                wslenv_keys.push("ANTIGRAVITY_GEMINI_DIR/u");
                wslenv_keys.push("ANTIGRAVITY_APP_DATA_DIR/u");
            } else {
                envs.push((
                    "ANTIGRAVITY_APP_DATA_DIR".to_string(),
                    format!("{wsl_root}/.gemini/antigravity"),
                ));
                wslenv_keys.push("ANTIGRAVITY_APP_DATA_DIR/u");
            }
        }
    }

    let base_wslenv = if let Some(plan) = proxy_plan {
        if !plan.wslenv_strip.is_empty() {
            let strip_refs: Vec<&str> = plan.wslenv_strip.iter().map(String::as_str).collect();
            Some(strip_wslenv_keys(existing_wslenv, &strip_refs))
        } else {
            existing_wslenv.map(str::to_string)
        }
    } else {
        existing_wslenv.map(str::to_string)
    };

    if let Some(plan) = proxy_plan {
        for (k, v) in &plan.env_set {
            envs.push((k.clone(), v.clone()));
        }
        for k in &plan.wslenv_add {
            wslenv_keys.push(k.as_str());
        }
    }

    let next_wslenv = append_wslenv(base_wslenv.as_deref(), &wslenv_keys);
    envs.push(("WSLENV".to_string(), next_wslenv));
    envs
}

pub fn launch_profile(config: &AppConfig, profile: &InstanceProfile) -> Result<(), String> {
    let exe = Path::new(&config.antigravity_exe);
    if !exe.exists() {
        return Err(format!("未找到 Antigravity.exe：{}", config.antigravity_exe));
    }
    fs::create_dir_all(&profile.user_data_dir)
        .map_err(|e| format!("创建 User Data 目录失败：{e}"))?;

    let target_distro = resolve_target_distro(profile);
    let default_win_home = crate::assets_library::default_windows_home();
    let mut resolved_wsl_home: Option<String> = None;

    let iso_cfg = profile.isolate_home && profile.isolate_config;
    let iso_conv = profile.isolate_home && profile.isolate_conversations;

    if !target_distro.is_empty() {
        // Prevent any active lease reaper from terminating the distro we are launching into.
        mark_wsl_distro_keep_alive(&target_distro);
        if iso_cfg || iso_conv {
            let need_base_home = profile.wsl_home_dir.trim().is_empty() || (iso_cfg && !iso_conv);
            let base_home = if need_base_home {
                resolve_wsl_home(&target_distro).unwrap_or_else(|_| "/root".to_string())
            } else {
                String::new()
            };
            let wsl_root = resolve_wsl_isolation_root(profile, &base_home);
            if iso_cfg {
                let _ = wsl_ensure_dir(&target_distro, &format!("{wsl_root}/.gemini/config"));
            }
            if iso_conv {
                let _ = wsl_ensure_dir(&target_distro, &format!("{wsl_root}/.gemini/antigravity"));
            }
            resolved_wsl_home = Some(base_home);
        }
    } else if iso_cfg || iso_conv {
        let home = resolve_windows_isolation_home(profile);
        if iso_cfg {
            let _ = fs::create_dir_all(Path::new(&home).join(".gemini").join("config"));
        }
        if iso_conv {
            let _ = fs::create_dir_all(Path::new(&home).join(".gemini").join("antigravity"));
        }
    }

    let proxy_plan = build_launch_proxy_plan(&config.proxy, &profile.proxy, &target_distro);

    let mut cmd = std::process::Command::new(&config.antigravity_exe);
    cmd.arg("--remote-debugging-port=0");
    cmd.arg(format!("--user-data-dir={}", profile.user_data_dir));
    if target_distro.is_empty() {
        cmd.arg("--wsl-distro=");
    } else {
        cmd.arg(format!("--wsl-distro={target_distro}"));
    }
    cmd.args(&proxy_plan.cli_args);
    if let Some(parent) = exe.parent() {
        cmd.current_dir(parent);
    }

    for key in &proxy_plan.env_remove {
        cmd.env_remove(key);
    }

    let existing_wslenv = std::env::var("WSLENV").ok();
    for (k, v) in build_launch_env_overrides_with_proxy(
        profile,
        &target_distro,
        &default_win_home,
        resolved_wsl_home.as_deref(),
        existing_wslenv.as_deref(),
        Some(&proxy_plan),
    ) {
        cmd.env(k, v);
    }

    cmd.spawn().map_err(|e| format!("启动实例失败：{e}"))?;
    Ok(())
}

pub fn stop_profile(user_data_dir: &str) -> Result<(), String> {
    let key = normalize_win_path(user_data_dir);
    let running = discover_running_instances();
    for ri in running {
        if normalize_win_path(&ri.user_data_dir) == key {
            let pid_str = ri.pid.to_string();
            let status = hidden_command("taskkill")
                .args(["/PID", &pid_str])
                .status();
            if status.map(|s| !s.success()).unwrap_or(true) {
                let _ = hidden_command("taskkill")
                    .args(["/F", "/PID", &pid_str])
                    .status();
            }
        }
    }
    Ok(())
}

fn is_relevant_monitor_event(event: &Event) -> bool {
    event.paths.iter().any(|path| {
        path.file_name()
            .and_then(|n| n.to_str())
            .map(|name| {
                name.eq_ignore_ascii_case("wsl_state.json")
                    || name.eq_ignore_ascii_case("devtoolsactiveport")
            })
            .unwrap_or(false)
    })
}

pub fn start_background_monitor(
    app: AppHandle,
    config_state: Arc<Mutex<AppConfig>>,
    running_state: Arc<Mutex<HashMap<String, String>>>,
) {
    std::thread::spawn(move || {
        let (tx, rx) = std::sync::mpsc::channel::<notify::Result<Event>>();
        let mut watcher: Option<RecommendedWatcher> = notify::recommended_watcher(tx).ok();
        let mut watched_dirs: HashSet<PathBuf> = HashSet::new();
        let mut prev_running_keys: Vec<String> = Vec::new();
        let mut prev_snapshot_json: Option<String> = None;
        let mut prev_had_running = false;

        loop {
            let sleep_secs = {
                let cfg = config_state.lock().unwrap_or_else(|e| e.into_inner());
                if let Some(w) = watcher.as_mut() {
                    for p in &cfg.instances {
                        let dir = PathBuf::from(&p.user_data_dir);
                        if dir.exists() && watched_dirs.insert(dir.clone()) {
                            let _ = w.watch(&dir, RecursiveMode::NonRecursive);
                        }
                    }
                }
                cfg.poll_interval_seconds.max(1)
            };

            // Wake early only for wsl_state.json / DevToolsActivePort changes; ignore Chromium noise.
            let deadline = Instant::now() + Duration::from_secs(sleep_secs);
            loop {
                let now = Instant::now();
                if now >= deadline {
                    break;
                }
                match rx.recv_timeout(deadline - now) {
                    Ok(Ok(ev)) if is_relevant_monitor_event(&ev) => {
                        while rx.recv_timeout(Duration::from_millis(150)).is_ok() {}
                        break;
                    }
                    Ok(_) => continue,
                    Err(_) => break,
                }
            }

            let (running, distros, wsl_err) = collect_live_environment();
            let (snapshot, events, cfg_snapshot, cfg_to_save) = {
                let mut cfg = config_state.lock().unwrap_or_else(|e| e.into_inner());
                let (snap, evts, dirty) = reconcile_instances(&mut cfg, running, distros, wsl_err);
                let cloned = cfg.clone();
                let save_opt = if dirty { Some(cloned.clone()) } else { None };
                (snap, evts, cloned, save_opt)
            };

            let mut cur_running_keys: Vec<String> = Vec::new();
            {
                let mut map = HashMap::new();
                for item in &snapshot.managed {
                    if item.running {
                        let key = normalize_win_path(&item.profile.user_data_dir);
                        cur_running_keys.push(key.clone());
                        map.insert(key, item.live_distro.clone());
                    }
                }
                if let Ok(mut guard) = running_state.lock() {
                    *guard = map;
                }
            }
            cur_running_keys.sort();
            let has_running = !cur_running_keys.is_empty();
            if cur_running_keys != prev_running_keys {
                prev_running_keys = cur_running_keys;
                crate::tray::refresh_tray_menu(&app);
            }

            if has_running || prev_had_running {
                crate::window_icons::sync_running_window_icons(&cfg_snapshot, &snapshot);
            }
            prev_had_running = has_running;

            if let Some(cfg) = cfg_to_save {
                let _ = save_app_config(&cfg);
            }
            for evt in events {
                let _ = app.emit("env-switched", evt);
            }
            let next_json = serde_json::to_string(&snapshot).ok();
            if next_json != prev_snapshot_json {
                prev_snapshot_json = next_json;
                let _ = app.emit("instances-updated", &snapshot);
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn filters_relevant_monitor_events() {
        let relevant_state = Event {
            kind: notify::EventKind::Modify(notify::event::ModifyKind::Data(
                notify::event::DataChange::Content,
            )),
            paths: vec![PathBuf::from(r"D:\AGY\wsl_state.json")],
            attrs: Default::default(),
        };
        assert!(is_relevant_monitor_event(&relevant_state));

        let relevant_port = Event {
            kind: notify::EventKind::Create(notify::event::CreateKind::File),
            paths: vec![PathBuf::from(r"D:\AGY\DevToolsActivePort")],
            attrs: Default::default(),
        };
        assert!(is_relevant_monitor_event(&relevant_port));

        let ignored = Event {
            kind: notify::EventKind::Modify(notify::event::ModifyKind::Any),
            paths: vec![
                PathBuf::from(r"D:\AGY\Local State"),
                PathBuf::from(r"D:\AGY\Preferences"),
                PathBuf::from(r"D:\AGY\LOCK"),
            ],
            attrs: Default::default(),
        };
        assert!(!is_relevant_monitor_event(&ignored));
    }

    #[test]
    fn extracts_quoted_and_unquoted_cli_args() {
        let cmd = r#""C:\Antigravity.exe" --remote-debugging-port=0 --user-data-dir="D:\AGY Profiles\U1" --wsl-distro=Ubuntu"#;
        assert_eq!(
            extract_cli_arg(cmd, "--user-data-dir"),
            Some(r"D:\AGY Profiles\U1".to_string())
        );
        assert_eq!(extract_cli_arg(cmd, "--wsl-distro"), Some("Ubuntu".to_string()));
        assert_eq!(extract_cli_arg(cmd, "--missing"), None);
    }

    #[test]
    fn applies_auto_follow_and_locked_policies() {
        let mut cfg = AppConfig {
            schema_version: 1,
            antigravity_exe: String::new(),
            profiles_root: String::new(),
            library_root: String::new(),
            default_wsl_mount_mode: crate::models::MountMode::Symlink,
            poll_interval_seconds: 3,
            default_isolate_config: true,
            default_isolate_conversations: true,
            default_isolate_user_profile: true,
            global_instance_prefs: crate::models::GlobalInstancePrefs::default(),
            separate_taskbar_icons: true,
            close_behavior: crate::models::CloseBehavior::Ask,
            language: crate::models::LanguagePref::default(),
            dismissed_guard_warnings: Vec::new(),
            proxy: crate::models::ProxyConfig::default(),
            instances: vec![
                InstanceProfile {
                    id: "1".into(),
                    name: "Auto".into(),
                    user_data_dir: r"D:\P1".into(),
                    env_policy: EnvPolicy::AutoFollow,
                    preferred_distro: "Ubuntu".into(),
                    last_seen_distro: "Ubuntu".into(),
                    isolate_home: false,
                    isolate_user_profile: false,
                    isolate_config: true,
                    isolate_conversations: true,
                    home_dir: String::new(),
                    wsl_home_dir: String::new(),
                    icon_mode: crate::models::IconMode::Auto,
                    icon_path: String::new(),
                    proxy: crate::models::InstanceProxyConfig::default(),
                    created_at: String::new(),
                },
                InstanceProfile {
                    id: "2".into(),
                    name: "Lock".into(),
                    user_data_dir: r"D:\P2".into(),
                    env_policy: EnvPolicy::Locked,
                    preferred_distro: "Ubuntu".into(),
                    last_seen_distro: "Ubuntu".into(),
                    isolate_home: false,
                    isolate_user_profile: false,
                    isolate_config: true,
                    isolate_conversations: true,
                    home_dir: String::new(),
                    wsl_home_dir: String::new(),
                    icon_mode: crate::models::IconMode::Auto,
                    icon_path: String::new(),
                    proxy: crate::models::InstanceProxyConfig::default(),
                    created_at: String::new(),
                },
            ],
        };

        let running = vec![
            RunningInstance {
                pid: 100,
                user_data_dir: r"D:\P1".into(),
                distro: "archlinux".into(),
                state_distro: "archlinux".into(),
                has_distro_flag: true,
                cdp_port: "1111".into(),
                start_time: String::new(),
            },
            RunningInstance {
                pid: 200,
                user_data_dir: r"D:\P2".into(),
                distro: "archlinux".into(),
                state_distro: "archlinux".into(),
                has_distro_flag: true,
                cdp_port: "2222".into(),
                start_time: String::new(),
            },
        ];

        let (snap, events, dirty) = reconcile_instances(&mut cfg, running, vec!["Ubuntu".into(), "archlinux".into()], None);
        assert!(dirty);
        assert_eq!(events.len(), 2);
        assert_eq!(snap.managed[0].profile.preferred_distro, "archlinux");
        assert!(!snap.managed[0].env_mismatch);
        assert_eq!(snap.managed[1].profile.preferred_distro, "Ubuntu");
        assert!(snap.managed[1].env_mismatch);
    }

    #[test]
    fn deduplicates_unmanaged_instances_and_filters_sidecars() {
        assert!(is_sidecar_or_helper_cmdline(
            r#""C:\Antigravity.exe" --import=file:///C:/Users/demo/.gemini/antigravity/lib/node_modules/sidecar_sdk/register_loader.js main.mjs"#
        ));
        assert!(is_sidecar_or_helper_cmdline(r#""C:\Antigravity.exe" --type=renderer"#));
        assert!(!is_sidecar_or_helper_cmdline(r#""C:\Antigravity.exe" --remote-debugging-port=0"#));

        let mut cfg = AppConfig {
            schema_version: 1,
            antigravity_exe: String::new(),
            profiles_root: String::new(),
            library_root: String::new(),
            default_wsl_mount_mode: crate::models::MountMode::Symlink,
            poll_interval_seconds: 3,
            default_isolate_config: true,
            default_isolate_conversations: true,
            default_isolate_user_profile: true,
            global_instance_prefs: crate::models::GlobalInstancePrefs::default(),
            separate_taskbar_icons: true,
            close_behavior: crate::models::CloseBehavior::Ask,
            language: crate::models::LanguagePref::default(),
            dismissed_guard_warnings: Vec::new(),
            proxy: crate::models::ProxyConfig::default(),
            instances: Vec::new(),
        };
        let running = vec![
            RunningInstance {
                pid: 1001,
                user_data_dir: r"C:\Users\demo\AppData\Roaming\Antigravity".into(),
                distro: String::new(),
                state_distro: String::new(),
                has_distro_flag: false,
                cdp_port: "10743".into(),
                start_time: String::new(),
            },
            RunningInstance {
                pid: 1002,
                user_data_dir: "c:/users/demo/appdata/roaming/antigravity/".into(),
                distro: String::new(),
                state_distro: String::new(),
                has_distro_flag: false,
                cdp_port: "10743".into(),
                start_time: String::new(),
            },
        ];

        let (snap, _, _) = reconcile_instances(&mut cfg, running, vec!["Ubuntu".into()], None);
        assert_eq!(snap.unmanaged.len(), 1);
        assert_eq!(snap.unmanaged[0].pid, 1001);
    }

    #[test]
    fn builds_launch_env_overrides_for_windows_and_wsl_isolation() {
        let win_iso = InstanceProfile {
            id: "w1".into(),
            name: "Win-Iso".into(),
            user_data_dir: r"D:\AGY-Profiles\Win1".into(),
            env_policy: EnvPolicy::Locked,
            preferred_distro: String::new(),
            last_seen_distro: String::new(),
            isolate_home: true,
            isolate_user_profile: true,
            isolate_config: true,
            isolate_conversations: true,
            home_dir: r"D:\AGY-Profiles\Win1\Home".into(),
            wsl_home_dir: String::new(),
            icon_mode: crate::models::IconMode::Auto,
            icon_path: String::new(),
            proxy: crate::models::InstanceProxyConfig::default(),
            created_at: String::new(),
        };
        let win_env: HashMap<String, String> =
            build_launch_env_overrides(&win_iso, "", r"C:\Users\demo", None, Some("EXISTING/u"))
                .into_iter()
                .collect();
        assert_eq!(win_env["ANTIGRAVITY_USER_DATA_DIR"], r"D:\AGY-Profiles\Win1");
        assert_eq!(win_env["HOME"], r"D:\AGY-Profiles\Win1\Home");
        assert_eq!(win_env["USERPROFILE"], r"D:\AGY-Profiles\Win1\Home");
        assert_eq!(win_env["ANTIGRAVITY_GEMINI_DIR"], r"D:\AGY-Profiles\Win1\Home\.gemini");
        assert_eq!(
            win_env["ANTIGRAVITY_APP_DATA_DIR"],
            r"D:\AGY-Profiles\Win1\Home\.gemini\antigravity"
        );
        assert_eq!(win_env["WSLENV"], "EXISTING/u:ANTIGRAVITY_USER_DATA_DIR/p");

        let win_cfg_only = InstanceProfile {
            isolate_conversations: false,
            ..win_iso.clone()
        };
        let win_cfg_env: HashMap<String, String> =
            build_launch_env_overrides(&win_cfg_only, "", r"C:\Users\demo", None, None)
                .into_iter()
                .collect();
        assert_eq!(
            win_cfg_env["ANTIGRAVITY_GEMINI_DIR"],
            r"D:\AGY-Profiles\Win1\Home\.gemini"
        );
        assert_eq!(
            win_cfg_env["ANTIGRAVITY_APP_DATA_DIR"],
            r"C:\Users\demo\.gemini\antigravity"
        );
        assert!(!win_cfg_env.contains_key("USERPROFILE"));

        let win_conv_only = InstanceProfile {
            isolate_config: false,
            isolate_conversations: true,
            ..win_iso.clone()
        };
        let win_conv_env: HashMap<String, String> =
            build_launch_env_overrides(&win_conv_only, "", r"C:\Users\demo", None, None)
                .into_iter()
                .collect();
        assert!(!win_conv_env.contains_key("ANTIGRAVITY_GEMINI_DIR"));
        assert_eq!(
            win_conv_env["ANTIGRAVITY_APP_DATA_DIR"],
            r"D:\AGY-Profiles\Win1\Home\.gemini\antigravity"
        );

        let wsl_plain = InstanceProfile {
            id: "u1".into(),
            preferred_distro: "Ubuntu".into(),
            last_seen_distro: "Ubuntu".into(),
            isolate_home: false,
            isolate_user_profile: false,
            isolate_config: true,
            isolate_conversations: true,
            home_dir: String::new(),
            ..win_iso.clone()
        };
        let wsl_plain_env: HashMap<String, String> =
            build_launch_env_overrides(&wsl_plain, "Ubuntu", r"C:\Users\demo", Some("/home/ikun"), None)
                .into_iter()
                .collect();
        assert!(!wsl_plain_env.contains_key("ANTIGRAVITY_GEMINI_DIR"));
        assert_eq!(wsl_plain_env["WSLENV"], "ANTIGRAVITY_USER_DATA_DIR/p");

        let wsl_iso = InstanceProfile {
            id: "u2".into(),
            isolate_home: true,
            ..wsl_plain.clone()
        };
        let wsl_iso_env: HashMap<String, String> =
            build_launch_env_overrides(&wsl_iso, "Ubuntu", r"C:\Users\demo", Some("/home/ikun"), None)
                .into_iter()
                .collect();
        assert_eq!(
            wsl_iso_env["ANTIGRAVITY_GEMINI_DIR"],
            "/home/ikun/.agy-instances/u2/.gemini"
        );
        assert_eq!(
            wsl_iso_env["ANTIGRAVITY_APP_DATA_DIR"],
            "/home/ikun/.agy-instances/u2/.gemini/antigravity"
        );
        assert_eq!(
            wsl_iso_env["WSLENV"],
            "ANTIGRAVITY_USER_DATA_DIR/p:ANTIGRAVITY_GEMINI_DIR/u:ANTIGRAVITY_APP_DATA_DIR/u"
        );

        let wsl_cfg_only = InstanceProfile {
            isolate_conversations: false,
            ..wsl_iso.clone()
        };
        let wsl_cfg_env: HashMap<String, String> =
            build_launch_env_overrides(&wsl_cfg_only, "Ubuntu", r"C:\Users\demo", Some("/home/ikun"), None)
                .into_iter()
                .collect();
        assert_eq!(
            wsl_cfg_env["ANTIGRAVITY_GEMINI_DIR"],
            "/home/ikun/.agy-instances/u2/.gemini"
        );
        assert_eq!(
            wsl_cfg_env["ANTIGRAVITY_APP_DATA_DIR"],
            "/home/ikun/.gemini/antigravity"
        );

        let wsl_conv_only = InstanceProfile {
            isolate_config: false,
            isolate_conversations: true,
            ..wsl_iso
        };
        let wsl_conv_env: HashMap<String, String> =
            build_launch_env_overrides(&wsl_conv_only, "Ubuntu", r"C:\Users\demo", Some("/home/ikun"), None)
                .into_iter()
                .collect();
        assert!(!wsl_conv_env.contains_key("ANTIGRAVITY_GEMINI_DIR"));
        assert_eq!(
            wsl_conv_env["ANTIGRAVITY_APP_DATA_DIR"],
            "/home/ikun/.agy-instances/u2/.gemini/antigravity"
        );
        assert_eq!(
            wsl_conv_env["WSLENV"],
            "ANTIGRAVITY_USER_DATA_DIR/p:ANTIGRAVITY_APP_DATA_DIR/u"
        );
    }

    #[test]
    fn merges_proxy_plan_into_launch_env_overrides() {
        let wsl_profile = InstanceProfile {
            id: "p1".into(),
            name: "Arch".into(),
            user_data_dir: r"D:\AGY-Profiles\Arch".into(),
            env_policy: EnvPolicy::AutoFollow,
            preferred_distro: "archlinux".into(),
            last_seen_distro: "archlinux".into(),
            isolate_home: false,
            isolate_user_profile: false,
            isolate_config: true,
            isolate_conversations: true,
            home_dir: String::new(),
            wsl_home_dir: String::new(),
            icon_mode: crate::models::IconMode::Auto,
            icon_path: String::new(),
            proxy: crate::models::InstanceProxyConfig::default(),
            created_at: String::new(),
        };
        let plan = crate::proxy::resolve_launch_proxy(
            &crate::proxy::ResolvedProxyPolicy {
                mode: crate::models::ProxyMode::System,
                url: String::new(),
                no_proxy: "localhost,127.0.0.1,::1".into(),
                auto_adapt_wsl_nat: true,
            },
            "archlinux",
            "http://127.0.0.1:7897",
            crate::proxy::WslNetworkingMode::Nat,
            Some("172.17.48.1"),
        );
        let env: HashMap<String, String> = build_launch_env_overrides_with_proxy(
            &wsl_profile,
            "archlinux",
            r"C:\Users\demo",
            Some("/home/yua"),
            Some("FOO/u:http_proxy/u:no_proxy/u"),
            Some(&plan),
        )
        .into_iter()
        .collect();
        assert_eq!(env["HTTPS_PROXY"], "http://172.17.48.1:7897");
        assert_eq!(env["NO_PROXY"], "localhost,127.0.0.1,::1");
        assert!(!env.contains_key("http_proxy"));
        assert_eq!(
            env["WSLENV"],
            "FOO/u:ANTIGRAVITY_USER_DATA_DIR/p:HTTP_PROXY/u:HTTPS_PROXY/u:NO_PROXY/u"
        );

        let direct_plan = crate::proxy::resolve_launch_proxy(
            &crate::proxy::ResolvedProxyPolicy {
                mode: crate::models::ProxyMode::Direct,
                url: String::new(),
                no_proxy: String::new(),
                auto_adapt_wsl_nat: true,
            },
            "archlinux",
            "http://127.0.0.1:7897",
            crate::proxy::WslNetworkingMode::Nat,
            Some("172.17.48.1"),
        );
        let direct_env: HashMap<String, String> = build_launch_env_overrides_with_proxy(
            &wsl_profile,
            "archlinux",
            r"C:\Users\demo",
            Some("/home/yua"),
            Some("FOO/u:HTTPS_PROXY/u:http_proxy/u"),
            Some(&direct_plan),
        )
        .into_iter()
        .collect();
        assert_eq!(direct_env["WSLENV"], "FOO/u:ANTIGRAVITY_USER_DATA_DIR/p");
    }
}
