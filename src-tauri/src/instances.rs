use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use notify::{Event, RecommendedWatcher, RecursiveMode, Watcher};
use serde::Deserialize;
use tauri::{AppHandle, Emitter};

use crate::config_io::save_app_config;
use crate::models::{
    AppConfig, EnvPolicy, EnvSwitchedEvent, InstanceProfile, InstanceViewItem, InstancesSnapshot,
    RunningInstance,
};
use crate::wsl::{hidden_command, list_wsl_distros, normalize_win_path};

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

pub fn discover_running_instances() -> Vec<RunningInstance> {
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
        if is_sidecar_or_helper_cmdline(&cmd) {
            continue;
        }
        let ud = extract_cli_arg(&cmd, "--user-data-dir")
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| default_ud.clone());
        let distro_flag = extract_cli_arg(&cmd, "--wsl-distro");
        let has_distro_flag = distro_flag.is_some();
        let state_distro = read_wsl_state_distro(&ud);
        let distro = if has_distro_flag {
            distro_flag.unwrap_or_default()
        } else {
            state_distro.clone()
        };

        results.push(RunningInstance {
            pid: row.process_id,
            cdp_port: read_cdp_port(&ud),
            user_data_dir: ud,
            distro,
            state_distro,
            has_distro_flag,
            start_time: row.creation_date.unwrap_or_default(),
        });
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

pub fn launch_profile(config: &AppConfig, profile: &InstanceProfile) -> Result<(), String> {
    let exe = Path::new(&config.antigravity_exe);
    if !exe.exists() {
        return Err(format!("未找到 Antigravity.exe：{}", config.antigravity_exe));
    }
    fs::create_dir_all(&profile.user_data_dir)
        .map_err(|e| format!("创建 User Data 目录失败：{e}"))?;

    let target_distro = match profile.env_policy {
        EnvPolicy::Locked => &profile.preferred_distro,
        EnvPolicy::AutoFollow => {
            if !profile.last_seen_distro.is_empty() {
                &profile.last_seen_distro
            } else {
                &profile.preferred_distro
            }
        }
    };

    let mut cmd = std::process::Command::new(&config.antigravity_exe);
    cmd.arg("--remote-debugging-port=0");
    cmd.arg(format!("--user-data-dir={}", profile.user_data_dir));
    if target_distro.is_empty() {
        cmd.arg("--wsl-distro=");
    } else {
        cmd.arg(format!("--wsl-distro={target_distro}"));
    }
    if let Some(parent) = exe.parent() {
        cmd.current_dir(parent);
    }
    // Always inject ANTIGRAVITY_USER_DATA_DIR so Powertools Sidecar attaches cleanly.
    cmd.env("ANTIGRAVITY_USER_DATA_DIR", &profile.user_data_dir);
    if profile.isolate_home && !profile.home_dir.trim().is_empty() {
        fs::create_dir_all(&profile.home_dir)
            .map_err(|e| format!("创建隔离 Home 目录失败：{e}"))?;
        cmd.env("HOME", &profile.home_dir);
        if profile.isolate_user_profile {
            cmd.env("USERPROFILE", &profile.home_dir);
        }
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

pub fn start_background_monitor(app: AppHandle, config_state: Arc<Mutex<AppConfig>>) {
    std::thread::spawn(move || {
        let (tx, rx) = std::sync::mpsc::channel::<notify::Result<Event>>();
        let mut watcher: Option<RecommendedWatcher> = notify::recommended_watcher(tx).ok();
        let mut watched_dirs: HashSet<PathBuf> = HashSet::new();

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

            // Wait either for wsl_state.json filesystem event or polling interval.
            let _ = rx.recv_timeout(Duration::from_secs(sleep_secs));
            while rx.try_recv().is_ok() {}

            let (running, distros, wsl_err) = collect_live_environment();
            let (snapshot, events, cfg_to_save) = {
                let mut cfg = config_state.lock().unwrap_or_else(|e| e.into_inner());
                let (snap, evts, dirty) = reconcile_instances(&mut cfg, running, distros, wsl_err);
                let save_opt = if dirty { Some(cfg.clone()) } else { None };
                (snap, evts, save_opt)
            };

            if let Some(cfg) = cfg_to_save {
                let _ = save_app_config(&cfg);
            }
            for evt in events {
                let _ = app.emit("env-switched", evt);
            }
            let _ = app.emit("instances-updated", snapshot);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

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
                    home_dir: String::new(),
                    icon_path: String::new(),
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
                    home_dir: String::new(),
                    icon_path: String::new(),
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
}
