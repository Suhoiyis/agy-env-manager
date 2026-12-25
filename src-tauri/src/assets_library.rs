use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

use serde_json::{Map, Value};

use crate::config_io::{copy_dir_recursive, save_library_manifest, write_json_atomic};
use crate::instances::{resolve_windows_isolation_home, resolve_wsl_isolation_root};
use crate::models::{
    AppConfig, AssetCellState, AssetKind, AssetMatrixRow, AssetOrigin, AssetsMatrix,
    BatchToggleAssetsRequest, EnvBinding, EnvPolicy, EnvTarget, InstanceProfile, LibraryItem,
    LibraryManifest, MountMode, RemoteControlSettings, SyncTargetAssetsRequest, ToggleAssetRequest,
    UpdateRemoteControlRequest,
};
use crate::wsl::{
    acquire_wsl_lease, list_wsl_distros, normalize_linux_path, normalize_win_path,
    resolve_wsl_home, windows_to_wsl_path, wsl_batch_toggle_skills, wsl_check_node_version,
    wsl_copy_dir, wsl_inspect_skills_dir, wsl_to_unc_path, WslDistroLease, WslSkillBatchOp,
};

pub fn default_windows_home() -> String {
    dirs::home_dir()
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_default()
}

pub fn resolve_instance_effective_distro(
    profile: &InstanceProfile,
    running_distro: Option<&str>,
) -> String {
    if let Some(live) = running_distro {
        return live.trim().to_string();
    }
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

fn make_config_dir_key(kind: &str, distro: &str, home_dir: &str) -> (String, String) {
    if kind == "wsl" {
        let linux_cfg = format!("{}/.gemini/config", home_dir.trim_end_matches('/'));
        let key = format!(
            "wsl:{}:{}",
            distro.trim().to_lowercase(),
            normalize_linux_path(&linux_cfg)
        );
        let unc = wsl_to_unc_path(distro, &linux_cfg);
        (key, unc)
    } else {
        let cfg = PathBuf::from(home_dir)
            .join(".gemini")
            .join("config")
            .to_string_lossy()
            .to_string();
        let key = format!("win:{}", normalize_win_path(&cfg));
        (key, cfg)
    }
}

fn populate_shared_with(targets: &mut [EnvTarget]) {
    let mut by_key: HashMap<String, Vec<String>> = HashMap::new();
    for t in targets.iter() {
        by_key
            .entry(t.config_dir_key.clone())
            .or_default()
            .push(t.label.clone());
    }
    for t in targets.iter_mut() {
        let mut peers: Vec<String> = Vec::new();
        if let Some(names) = by_key.get(&t.config_dir_key) {
            let mut skipped_self = false;
            for name in names {
                if !skipped_self && name == &t.label {
                    skipped_self = true;
                    continue;
                }
                peers.push(name.clone());
            }
        }
        t.shared_with = peers;
    }
}

fn acquire_leases_for_distros(distros: impl IntoIterator<Item = String>) -> Vec<WslDistroLease> {
    let mut seen: HashSet<String> = HashSet::new();
    let mut leases = Vec::new();
    for d in distros {
        let clean = d.trim().to_string();
        if clean.is_empty() {
            continue;
        }
        if seen.insert(clean.to_lowercase()) {
            leases.push(acquire_wsl_lease(&clean));
        }
    }
    leases
}

pub fn discover_targets(
    config: &AppConfig,
    running_map: &HashMap<String, String>,
) -> Vec<EnvTarget> {
    let (wsl_distros, _) = list_wsl_distros();
    let mut lease_distros = wsl_distros.clone();
    for inst in &config.instances {
        let run_d = running_map
            .get(&normalize_win_path(&inst.user_data_dir))
            .map(|s| s.as_str());
        let eff = resolve_instance_effective_distro(inst, run_d);
        if !eff.is_empty() {
            lease_distros.push(eff);
        }
    }
    let _leases = acquire_leases_for_distros(lease_distros);

    let mut targets = Vec::new();
    let win_home = default_windows_home();
    let mut covered_default_keys: HashSet<String> = HashSet::new();

    // 1. Instance-first targets
    for inst in &config.instances {
        let ud_key = normalize_win_path(&inst.user_data_dir);
        let run_opt = running_map.get(&ud_key).map(|s| s.as_str());
        let running = run_opt.is_some();
        let eff_distro = resolve_instance_effective_distro(inst, run_opt);

        let isolated_cfg = inst.isolate_home && inst.isolate_config;
        if eff_distro.is_empty() {
            if isolated_cfg {
                let home = resolve_windows_isolation_home(inst);
                let (cfg_key, cfg_path) = make_config_dir_key("isolated-home", "", &home);
                targets.push(EnvTarget {
                    key: format!("inst:{}", inst.id),
                    label: inst.name.clone(),
                    kind: "isolated-home".to_string(),
                    target_type: "instance".to_string(),
                    instance_id: Some(inst.id.clone()),
                    distro: String::new(),
                    home_dir: home,
                    isolated: true,
                    running,
                    config_dir_key: cfg_key,
                    shared_with: Vec::new(),
                    config_path: cfg_path,
                });
            } else {
                let (cfg_key, cfg_path) = make_config_dir_key("windows", "", &win_home);
                covered_default_keys.insert(cfg_key.clone());
                targets.push(EnvTarget {
                    key: format!("inst:{}", inst.id),
                    label: inst.name.clone(),
                    kind: "windows".to_string(),
                    target_type: "instance".to_string(),
                    instance_id: Some(inst.id.clone()),
                    distro: String::new(),
                    home_dir: win_home.clone(),
                    isolated: false,
                    running,
                    config_dir_key: cfg_key,
                    shared_with: Vec::new(),
                    config_path: cfg_path,
                });
            }
        } else {
            let base_home = resolve_wsl_home(&eff_distro).unwrap_or_else(|_| "/root".to_string());
            if isolated_cfg {
                let wsl_root = resolve_wsl_isolation_root(inst, &base_home);
                let (cfg_key, cfg_path) = make_config_dir_key("wsl", &eff_distro, &wsl_root);
                targets.push(EnvTarget {
                    key: format!("inst:{}", inst.id),
                    label: inst.name.clone(),
                    kind: "wsl".to_string(),
                    target_type: "instance".to_string(),
                    instance_id: Some(inst.id.clone()),
                    distro: eff_distro,
                    home_dir: wsl_root,
                    isolated: true,
                    running,
                    config_dir_key: cfg_key,
                    shared_with: Vec::new(),
                    config_path: cfg_path,
                });
            } else {
                let (cfg_key, cfg_path) = make_config_dir_key("wsl", &eff_distro, &base_home);
                covered_default_keys.insert(cfg_key.clone());
                targets.push(EnvTarget {
                    key: format!("inst:{}", inst.id),
                    label: inst.name.clone(),
                    kind: "wsl".to_string(),
                    target_type: "instance".to_string(),
                    instance_id: Some(inst.id.clone()),
                    distro: eff_distro,
                    home_dir: base_home,
                    isolated: false,
                    running,
                    config_dir_key: cfg_key,
                    shared_with: Vec::new(),
                    config_path: cfg_path,
                });
            }
        }
    }

    // 2. Fallback environment targets not yet covered by any non-isolated instance
    if !win_home.is_empty() {
        let (cfg_key, cfg_path) = make_config_dir_key("windows", "", &win_home);
        if !covered_default_keys.contains(&cfg_key) {
            targets.push(EnvTarget {
                key: "windows".to_string(),
                label: "Windows".to_string(),
                kind: "windows".to_string(),
                target_type: "environment".to_string(),
                instance_id: None,
                distro: String::new(),
                home_dir: win_home,
                isolated: false,
                running: false,
                config_dir_key: cfg_key,
                shared_with: Vec::new(),
                config_path: cfg_path,
            });
        }
    }

    for distro in wsl_distros {
        let home = resolve_wsl_home(&distro).unwrap_or_else(|_| "/root".to_string());
        let (cfg_key, cfg_path) = make_config_dir_key("wsl", &distro, &home);
        if !covered_default_keys.contains(&cfg_key) {
            targets.push(EnvTarget {
                key: format!("wsl:{distro}"),
                label: distro.clone(),
                kind: "wsl".to_string(),
                target_type: "environment".to_string(),
                instance_id: None,
                distro,
                home_dir: home,
                isolated: false,
                running: false,
                config_dir_key: cfg_key,
                shared_with: Vec::new(),
                config_path: cfg_path,
            });
        }
    }

    populate_shared_with(&mut targets);
    targets
}

/// Deduplicated conversation targets honoring per-instance `isolate_conversations`.
/// Shared default environments use `windows` / `wsl:<distro>` labels so shared chats are
/// clearly attributed to the environment rather than one arbitrary instance.
pub fn discover_conversation_targets(config: &AppConfig) -> Vec<EnvTarget> {
    let (wsl_distros, _) = list_wsl_distros();
    let mut lease_distros = wsl_distros.clone();
    for inst in &config.instances {
        let eff = resolve_instance_effective_distro(inst, None);
        if !eff.is_empty() {
            lease_distros.push(eff);
        }
    }
    let _leases = acquire_leases_for_distros(lease_distros);

    let mut targets = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    let win_home = default_windows_home();

    // 1. Default shared environments first so shared conversations show environment names.
    if !win_home.is_empty() {
        let (cfg_key, cfg_path) = make_config_dir_key("windows", "", &win_home);
        if seen.insert(cfg_key.clone()) {
            targets.push(EnvTarget {
                key: "windows".to_string(),
                label: "Windows".to_string(),
                kind: "windows".to_string(),
                target_type: "environment".to_string(),
                instance_id: None,
                distro: String::new(),
                home_dir: win_home.clone(),
                isolated: false,
                running: false,
                config_dir_key: cfg_key,
                shared_with: Vec::new(),
                config_path: cfg_path,
            });
        }
    }

    for distro in wsl_distros {
        let home = resolve_wsl_home(&distro).unwrap_or_else(|_| "/root".to_string());
        let (cfg_key, cfg_path) = make_config_dir_key("wsl", &distro, &home);
        if seen.insert(cfg_key.clone()) {
            targets.push(EnvTarget {
                key: format!("wsl:{distro}"),
                label: distro.clone(),
                kind: "wsl".to_string(),
                target_type: "environment".to_string(),
                instance_id: None,
                distro,
                home_dir: home,
                isolated: false,
                running: false,
                config_dir_key: cfg_key,
                shared_with: Vec::new(),
                config_path: cfg_path,
            });
        }
    }

    // 2. Instances with independent conversation storage.
    for inst in &config.instances {
        if !(inst.isolate_home && inst.isolate_conversations) {
            continue;
        }
        let eff_distro = resolve_instance_effective_distro(inst, None);
        if eff_distro.is_empty() {
            let home = resolve_windows_isolation_home(inst);
            let (cfg_key, cfg_path) = make_config_dir_key("isolated-home", "", &home);
            if seen.insert(cfg_key.clone()) {
                targets.push(EnvTarget {
                    key: format!("inst:{}", inst.id),
                    label: inst.name.clone(),
                    kind: "isolated-home".to_string(),
                    target_type: "instance".to_string(),
                    instance_id: Some(inst.id.clone()),
                    distro: String::new(),
                    home_dir: home,
                    isolated: true,
                    running: false,
                    config_dir_key: cfg_key,
                    shared_with: Vec::new(),
                    config_path: cfg_path,
                });
            }
        } else {
            let base_home = resolve_wsl_home(&eff_distro).unwrap_or_else(|_| "/root".to_string());
            let wsl_root = resolve_wsl_isolation_root(inst, &base_home);
            let (cfg_key, cfg_path) = make_config_dir_key("wsl", &eff_distro, &wsl_root);
            if seen.insert(cfg_key.clone()) {
                targets.push(EnvTarget {
                    key: format!("inst:{}", inst.id),
                    label: inst.name.clone(),
                    kind: "wsl".to_string(),
                    target_type: "instance".to_string(),
                    instance_id: Some(inst.id.clone()),
                    distro: eff_distro,
                    home_dir: wsl_root,
                    isolated: true,
                    running: false,
                    config_dir_key: cfg_key,
                    shared_with: Vec::new(),
                    config_path: cfg_path,
                });
            }
        }
    }

    targets
}

pub fn env_gemini_config_dir(env: &EnvTarget) -> PathBuf {
    if env.kind == "wsl" {
        let linux_cfg = format!("{}/.gemini/config", env.home_dir.trim_end_matches('/'));
        PathBuf::from(wsl_to_unc_path(&env.distro, &linux_cfg))
    } else {
        PathBuf::from(&env.home_dir).join(".gemini").join("config")
    }
}

fn read_plugin_version(plugin_dir: &Path) -> String {
    let pj = plugin_dir.join("plugin.json");
    let raw = match fs::read_to_string(pj) {
        Ok(r) => r,
        Err(_) => return String::new(),
    };
    serde_json::from_str::<Value>(raw.trim_start_matches('\u{feff}'))
        .ok()
        .and_then(|v| v.get("version").and_then(|s| s.as_str()).map(|s| s.to_string()))
        .unwrap_or_default()
}

fn read_plugin_enabled_map(config_json_path: &Path) -> HashMap<String, bool> {
    let mut map = HashMap::new();
    let raw = match fs::read_to_string(config_json_path) {
        Ok(r) => r,
        Err(_) => return map,
    };
    let val: Value = match serde_json::from_str(raw.trim_start_matches('\u{feff}')) {
        Ok(v) => v,
        Err(_) => return map,
    };
    if let Some(plugins) = val.get("plugins").and_then(|v| v.as_object()) {
        for (name, entry) in plugins {
            if let Some(enabled) = entry.get("enabled").and_then(|v| v.as_bool()) {
                map.insert(name.clone(), enabled);
            }
        }
    }
    map
}

fn read_auto_synced_plugins(sync_state_path: &Path) -> HashSet<String> {
    let mut set = HashSet::new();
    let raw = match fs::read_to_string(sync_state_path) {
        Ok(r) => r,
        Err(_) => return set,
    };
    let val: Value = match serde_json::from_str(raw.trim_start_matches('\u{feff}')) {
        Ok(v) => v,
        Err(_) => return set,
    };
    if let Some(plugins) = val.get("plugins").and_then(|v| v.as_object()) {
        for key in plugins.keys() {
            set.insert(key.clone());
        }
        return set;
    }
    if let Some(obj) = val.as_object() {
        for key in obj.keys() {
            if matches!(
                key.as_str(),
                "userScope" | "bootstrapped" | "syncTime" | "unmatched" | "matchEpoch"
            ) {
                continue;
            }
            set.insert(key.clone());
        }
    }
    set
}

/// Updates multiple `plugins.<name>.enabled` entries in target config.json in a single read/write,
/// preserving all unrelated keys.
pub fn update_plugins_enabled_in_config(
    config_json_path: &Path,
    updates: &[(String, bool)],
) -> Result<(), String> {
    if updates.is_empty() {
        return Ok(());
    }
    let mut root: Value = if config_json_path.exists() {
        let raw = fs::read_to_string(config_json_path)
            .map_err(|e| format!("读取 config.json 失败：{e}"))?;
        serde_json::from_str(raw.trim_start_matches('\u{feff}'))
            .unwrap_or_else(|_| Value::Object(Map::new()))
    } else {
        Value::Object(Map::new())
    };

    if !root.is_object() {
        root = Value::Object(Map::new());
    }
    let root_obj = root.as_object_mut().unwrap();
    let plugins_val = root_obj
        .entry("plugins".to_string())
        .or_insert_with(|| Value::Object(Map::new()));
    if !plugins_val.is_object() {
        *plugins_val = Value::Object(Map::new());
    }
    let plugins_obj = plugins_val.as_object_mut().unwrap();
    for (plugin_name, enabled) in updates {
        let entry_val = plugins_obj
            .entry(plugin_name.clone())
            .or_insert_with(|| Value::Object(Map::new()));
        if !entry_val.is_object() {
            *entry_val = Value::Object(Map::new());
        }
        entry_val
            .as_object_mut()
            .unwrap()
            .insert("enabled".to_string(), Value::Bool(*enabled));
    }

    write_json_atomic(config_json_path, &root)
}

#[allow(dead_code)]
pub fn update_plugin_enabled_in_config(
    config_json_path: &Path,
    plugin_name: &str,
    enabled: bool,
) -> Result<(), String> {
    update_plugins_enabled_in_config(config_json_path, &[(plugin_name.to_string(), enabled)])
}

fn is_windows_symlink(path: &Path) -> (bool, String) {
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.file_type().is_symlink() => {
            let target = fs::read_link(path)
                .map(|p| p.to_string_lossy().to_string())
                .unwrap_or_default();
            (true, target)
        }
        _ => (false, String::new()),
    }
}

struct ScannedSkill {
    name: String,
    source_path: String,
    is_symlink: bool,
    symlink_target: String,
}

struct ScannedPlugin {
    name: String,
    source_path: String,
    version: String,
    is_auto: bool,
    enabled: bool,
}

struct ScannedEnvAssets {
    active_skills: Vec<ScannedSkill>,
    disabled_skills: Vec<(String, String)>,
    plugins: Vec<ScannedPlugin>,
}

fn scan_env_assets(env: &EnvTarget) -> ScannedEnvAssets {
    let cfg_dir = env_gemini_config_dir(env);
    let skills_dir = cfg_dir.join("skills");
    let disabled_dir = cfg_dir.join(".skills-disabled");
    let plugins_dir = cfg_dir.join("plugins");
    let enabled_map = read_plugin_enabled_map(&cfg_dir.join("config.json"));
    let auto_synced = read_auto_synced_plugins(&cfg_dir.join("remote_plugin_sync_state.json"));

    let wsl_skill_links = if env.kind == "wsl" {
        let linux_skills = format!("{}/.gemini/config/skills", env.home_dir.trim_end_matches('/'));
        Some(wsl_inspect_skills_dir(&env.distro, &linux_skills))
    } else {
        None
    };

    let mut active_skills = Vec::new();
    if let Ok(entries) = fs::read_dir(&skills_dir) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            let path = entry.path();
            let (is_link, target) = if let Some(ref link_map) = wsl_skill_links {
                link_map.get(&name).cloned().unwrap_or((false, String::new()))
            } else {
                is_windows_symlink(&path)
            };
            active_skills.push(ScannedSkill {
                name,
                source_path: path.to_string_lossy().to_string(),
                is_symlink: is_link,
                symlink_target: target,
            });
        }
    }

    let mut disabled_skills = Vec::new();
    if let Ok(entries) = fs::read_dir(&disabled_dir) {
        for entry in entries.flatten() {
            disabled_skills.push((
                entry.file_name().to_string_lossy().to_string(),
                entry.path().to_string_lossy().to_string(),
            ));
        }
    }

    let mut plugins = Vec::new();
    if let Ok(entries) = fs::read_dir(&plugins_dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_dir() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().to_string();
            let is_auto = auto_synced.contains(&name);
            let version = read_plugin_version(&path);
            let enabled = *enabled_map.get(&name).unwrap_or(&true);
            plugins.push(ScannedPlugin {
                name,
                source_path: path.to_string_lossy().to_string(),
                version,
                is_auto,
                enabled,
            });
        }
    }

    ScannedEnvAssets {
        active_skills,
        disabled_skills,
        plugins,
    }
}

pub fn build_assets_matrix(
    config: &AppConfig,
    manifest: &LibraryManifest,
    running_map: &HashMap<String, String>,
) -> AssetsMatrix {
    let environments = discover_targets(config, running_map);
    let _leases = acquire_leases_for_distros(
        environments
            .iter()
            .filter(|e| e.kind == "wsl")
            .map(|e| e.distro.clone()),
    );

    let mut rows_map: BTreeMap<String, AssetMatrixRow> = BTreeMap::new();

    // 1. Seed rows from library manifest
    for item in &manifest.items {
        rows_map.insert(
            item.id.clone(),
            AssetMatrixRow {
                id: item.id.clone(),
                kind: item.kind.clone(),
                name: item.name.clone(),
                origin: item.origin.clone(),
                version: item.version.clone(),
                source_path: item.source_path.clone(),
                windows_only: false,
                cells: HashMap::new(),
            },
        );
    }

    // 2. Scan library directory on disk for newly added skills/plugins
    let lib_root = Path::new(&config.library_root);
    for (folder, kind) in [("skills", AssetKind::Skill), ("plugins", AssetKind::Plugin)] {
        let dir = lib_root.join(folder);
        if let Ok(entries) = fs::read_dir(&dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                if !path.is_dir() {
                    continue;
                }
                let name = entry.file_name().to_string_lossy().to_string();
                let prefix = if kind == AssetKind::Skill { "skill" } else { "plugin" };
                let id = format!("{prefix}:{name}");
                rows_map.entry(id.clone()).or_insert_with(|| AssetMatrixRow {
                    id,
                    kind: kind.clone(),
                    version: if kind == AssetKind::Plugin {
                        read_plugin_version(&path)
                    } else {
                        String::new()
                    },
                    windows_only: false,
                    name,
                    origin: AssetOrigin::Library,
                    source_path: path.to_string_lossy().to_string(),
                    cells: HashMap::new(),
                });
            }
        }
    }

    // 3. Scan each unique physical config directory once and map to every target referencing it
    let mut scan_cache: HashMap<String, ScannedEnvAssets> = HashMap::new();
    for env in &environments {
        if !scan_cache.contains_key(&env.config_dir_key) {
            scan_cache.insert(env.config_dir_key.clone(), scan_env_assets(env));
        }
        let scanned = &scan_cache[&env.config_dir_key];

        for skill in &scanned.active_skills {
            let id = format!("skill:{}", skill.name);
            let managed_by_external = !rows_map
                .get(&id)
                .map(|r| r.origin == AssetOrigin::Library)
                .unwrap_or(false);
            let row = rows_map.entry(id.clone()).or_insert_with(|| AssetMatrixRow {
                id,
                kind: AssetKind::Skill,
                name: skill.name.clone(),
                origin: AssetOrigin::External,
                version: String::new(),
                source_path: skill.source_path.clone(),
                windows_only: false,
                cells: HashMap::new(),
            });
            let mount_mode = if skill.is_symlink {
                MountMode::Symlink
            } else {
                MountMode::Copy
            };
            row.cells.insert(
                env.key.clone(),
                AssetCellState {
                    enabled: true,
                    present: true,
                    disabled_staged: false,
                    mount_mode,
                    is_symlink: skill.is_symlink,
                    symlink_target: skill.symlink_target.clone(),
                    managed_by_external,
                    blocked_reason: None,
                },
            );
        }

        for (name, path) in &scanned.disabled_skills {
            let id = format!("skill:{name}");
            let row = rows_map.entry(id.clone()).or_insert_with(|| AssetMatrixRow {
                id,
                kind: AssetKind::Skill,
                name: name.clone(),
                origin: AssetOrigin::External,
                version: String::new(),
                source_path: path.clone(),
                windows_only: false,
                cells: HashMap::new(),
            });
            row.cells.entry(env.key.clone()).or_insert(AssetCellState {
                enabled: false,
                present: false,
                disabled_staged: true,
                mount_mode: MountMode::Copy,
                is_symlink: false,
                symlink_target: String::new(),
                managed_by_external: row.origin != AssetOrigin::Library,
                blocked_reason: None,
            });
        }

        for plugin in &scanned.plugins {
            let id = format!("plugin:{}", plugin.name);
            let row = rows_map.entry(id.clone()).or_insert_with(|| AssetMatrixRow {
                id,
                kind: AssetKind::Plugin,
                name: plugin.name.clone(),
                origin: if plugin.is_auto {
                    AssetOrigin::AutoSync
                } else {
                    AssetOrigin::External
                },
                version: plugin.version.clone(),
                source_path: plugin.source_path.clone(),
                windows_only: false,
                cells: HashMap::new(),
            });
            if row.version.is_empty() && !plugin.version.is_empty() {
                row.version = plugin.version.clone();
            }
            row.cells.insert(
                env.key.clone(),
                AssetCellState {
                    enabled: plugin.enabled,
                    present: true,
                    disabled_staged: false,
                    mount_mode: MountMode::Copy,
                    is_symlink: false,
                    symlink_target: String::new(),
                    managed_by_external: row.origin == AssetOrigin::External,
                    blocked_reason: None,
                },
            );
        }
    }

    // 4. Fill missing cells with defaults and manifest binding preferences
    let binding_lookup: HashMap<&str, &HashMap<String, EnvBinding>> = manifest
        .items
        .iter()
        .map(|i| (i.id.as_str(), &i.env_bindings))
        .collect();

    for row in rows_map.values_mut() {
        for env in &environments {
            let preferred_mode = binding_lookup
                .get(row.id.as_str())
                .and_then(|m| m.get(&env.key))
                .map(|b| b.mount_mode.clone())
                .unwrap_or_else(|| {
                    if env.kind == "wsl" && row.kind == AssetKind::Skill {
                        config.default_wsl_mount_mode.clone()
                    } else {
                        MountMode::Copy
                    }
                });
            row.cells.entry(env.key.clone()).or_insert(AssetCellState {
                enabled: false,
                present: false,
                disabled_staged: false,
                mount_mode: preferred_mode,
                is_symlink: false,
                symlink_target: String::new(),
                managed_by_external: row.origin == AssetOrigin::External,
                blocked_reason: None,
            });
        }
    }

    AssetsMatrix {
        environments,
        rows: rows_map.into_values().collect(),
        warnings: Vec::new(),
    }
}

pub fn toggle_skill_in_windows_dir(
    cfg_dir: &Path,
    skill_name: &str,
    source_path: &Path,
    enabled: bool,
) -> Result<(), String> {
    let skills_dir = cfg_dir.join("skills");
    let disabled_dir = cfg_dir.join(".skills-disabled");
    let active_path = skills_dir.join(skill_name);
    let staged_path = disabled_dir.join(skill_name);

    if enabled {
        fs::create_dir_all(&skills_dir).map_err(|e| format!("创建 skills 目录失败：{e}"))?;
        if active_path.exists() {
            return Ok(());
        }
        if staged_path.exists() {
            fs::rename(&staged_path, &active_path)
                .map_err(|e| format!("恢复已暂存 Skill 失败：{e}"))?;
            return Ok(());
        }
        if source_path.exists() {
            copy_dir_recursive(source_path, &active_path)?;
            return Ok(());
        }
        return Err(format!("找不到 Skill 源目录：{}", source_path.display()));
    }

    if let Ok(meta) = fs::symlink_metadata(&active_path) {
        if meta.file_type().is_symlink() {
            fs::remove_dir(&active_path)
                .or_else(|_| fs::remove_file(&active_path))
                .map_err(|e| format!("卸载软链失败：{e}"))?;
        } else {
            fs::create_dir_all(&disabled_dir)
                .map_err(|e| format!("创建 .skills-disabled 目录失败：{e}"))?;
            if staged_path.exists() {
                fs::remove_dir_all(&staged_path)
                    .map_err(|e| format!("清理旧暂存目录失败：{e}"))?;
            }
            fs::rename(&active_path, &staged_path)
                .map_err(|e| format!("无损暂存 Skill 失败：{e}"))?;
        }
    }
    Ok(())
}

fn copy_plugin_into_target(
    env: &EnvTarget,
    plugin_name: &str,
    source_path: &str,
) -> Result<(), String> {
    let cfg_dir = env_gemini_config_dir(env);
    let target_plugin_dir = cfg_dir.join("plugins").join(plugin_name);
    if target_plugin_dir.exists() {
        return Ok(());
    }
    let src = Path::new(source_path);
    if !src.exists() {
        return Ok(());
    }
    if env.kind == "wsl" {
        if let Some(wsl_src) = windows_to_wsl_path(source_path) {
            let linux_dst = format!(
                "{}/.gemini/config/plugins/{}",
                env.home_dir.trim_end_matches('/'),
                plugin_name
            );
            return wsl_copy_dir(&env.distro, &wsl_src, &linux_dst);
        }
    }
    copy_dir_recursive(src, &target_plugin_dir)
}

fn check_powertools_wsl_warning(env: &EnvTarget) -> Option<String> {
    if env.kind != "wsl" {
        return None;
    }
    match wsl_check_node_version(&env.distro) {
        None => Some(format!(
            "WSL {} 未在 /usr/local/bin、/usr/bin 或 /bin 检测到 node；agy-powertools 需 Node.js >= 22.13 才能正常挂载",
            env.distro
        )),
        Some((major, minor, raw)) if (major, minor) < (22, 13) => Some(format!(
            "WSL {} 当前 Node.js 版本为 {}，agy-powertools 需要 >= 22.13",
            env.distro, raw
        )),
        Some(_) => None,
    }
}

fn apply_manifest_binding(
    manifest: &mut LibraryManifest,
    row: &AssetMatrixRow,
    env_key: &str,
    enabled: bool,
    mode: MountMode,
) {
    if let Some(item) = manifest.items.iter_mut().find(|i| i.id == row.id) {
        item.env_bindings.insert(
            env_key.to_string(),
            EnvBinding {
                enabled,
                mount_mode: mode,
            },
        );
    } else {
        let mut bindings = HashMap::new();
        bindings.insert(
            env_key.to_string(),
            EnvBinding {
                enabled,
                mount_mode: mode,
            },
        );
        manifest.items.push(LibraryItem {
            id: row.id.clone(),
            kind: row.kind.clone(),
            name: row.name.clone(),
            origin: row.origin.clone(),
            source_path: row.source_path.clone(),
            version: row.version.clone(),
            env_bindings: bindings,
        });
    }
}

pub fn toggle_asset_env(
    config: &AppConfig,
    manifest: &mut LibraryManifest,
    running_map: &HashMap<String, String>,
    req: &ToggleAssetRequest,
) -> Result<AssetsMatrix, String> {
    let batch_req = BatchToggleAssetsRequest {
        env_key: req.env_key.clone(),
        asset_ids: vec![req.asset_id.clone()],
        enabled: req.enabled,
        mount_mode: req.mount_mode.clone(),
    };
    batch_toggle_assets(config, manifest, running_map, &batch_req)
}

pub fn batch_toggle_assets(
    config: &AppConfig,
    manifest: &mut LibraryManifest,
    running_map: &HashMap<String, String>,
    req: &BatchToggleAssetsRequest,
) -> Result<AssetsMatrix, String> {
    let matrix = build_assets_matrix(config, manifest, running_map);
    let env = matrix
        .environments
        .iter()
        .find(|e| e.key == req.env_key)
        .ok_or_else(|| format!("未找到目标：{}" , req.env_key))?;
    let _lease = if env.kind == "wsl" {
        Some(acquire_wsl_lease(&env.distro))
    } else {
        None
    };

    let cfg_dir = env_gemini_config_dir(env);
    let mut wsl_skill_ops: Vec<WslSkillBatchOp> = Vec::new();
    let mut plugin_updates: Vec<(String, bool)> = Vec::new();
    let mut touched_rows: Vec<(AssetMatrixRow, MountMode)> = Vec::new();
    let mut warnings: Vec<String> = Vec::new();

    for asset_id in &req.asset_ids {
        let Some(row) = matrix.rows.iter().find(|r| r.id == *asset_id) else {
            continue;
        };
        let mode = req
            .mount_mode
            .clone()
            .or_else(|| row.cells.get(&env.key).map(|c| c.mount_mode.clone()))
            .unwrap_or_else(|| {
                if env.kind == "wsl" && row.kind == AssetKind::Skill {
                    config.default_wsl_mount_mode.clone()
                } else {
                    MountMode::Copy
                }
            });

        match row.kind {
            AssetKind::Skill => {
                if env.kind == "wsl" {
                    let src_wsl = if req.enabled {
                        windows_to_wsl_path(&row.source_path)
                    } else {
                        None
                    };
                    if req.enabled && mode == MountMode::Symlink && src_wsl.is_none() {
                        warnings.push(format!(
                            "Skill {} 源路径不在 Windows 盘符下，无法创建 /mnt/ 软链",
                            row.name
                        ));
                        continue;
                    }
                    wsl_skill_ops.push(WslSkillBatchOp {
                        name: row.name.clone(),
                        enabled: req.enabled,
                        mode: mode.clone(),
                        src_wsl_path: src_wsl,
                    });
                } else {
                    toggle_skill_in_windows_dir(
                        &cfg_dir,
                        &row.name,
                        Path::new(&row.source_path),
                        req.enabled,
                    )?;
                }
            }
            AssetKind::Plugin => {
                if req.enabled {
                    if row.origin != AssetOrigin::AutoSync {
                        copy_plugin_into_target(env, &row.name, &row.source_path)?;
                    }
                    if row.name == "agy-powertools" {
                        if let Some(w) = check_powertools_wsl_warning(env) {
                            warnings.push(w);
                        }
                    }
                }
                plugin_updates.push((row.name.clone(), req.enabled));
            }
        }
        touched_rows.push((row.clone(), mode));
    }

    if env.kind == "wsl" && !wsl_skill_ops.is_empty() {
        let linux_skills = format!("{}/.gemini/config/skills", env.home_dir.trim_end_matches('/'));
        let linux_disabled = format!(
            "{}/.gemini/config/.skills-disabled",
            env.home_dir.trim_end_matches('/')
        );
        wsl_batch_toggle_skills(&env.distro, &linux_skills, &linux_disabled, &wsl_skill_ops)?;
    }

    if !plugin_updates.is_empty() {
        update_plugins_enabled_in_config(&cfg_dir.join("config.json"), &plugin_updates)?;
    }

    if !touched_rows.is_empty() {
        for (row, mode) in &touched_rows {
            apply_manifest_binding(manifest, row, &env.key, req.enabled, mode.clone());
        }
        save_library_manifest(&config.library_root, manifest)?;
    }

    let mut next_matrix = build_assets_matrix(config, manifest, running_map);
    next_matrix.warnings = warnings;
    Ok(next_matrix)
}

pub fn sync_target_assets(
    config: &AppConfig,
    manifest: &mut LibraryManifest,
    running_map: &HashMap<String, String>,
    req: &SyncTargetAssetsRequest,
) -> Result<AssetsMatrix, String> {
    if req.source_env_key == req.target_env_key {
        return Ok(build_assets_matrix(config, manifest, running_map));
    }
    let matrix = build_assets_matrix(config, manifest, running_map);
    let src_env = matrix
        .environments
        .iter()
        .find(|e| e.key == req.source_env_key)
        .ok_or_else(|| format!("未找到源目标：{}", req.source_env_key))?;
    let dst_env = matrix
        .environments
        .iter()
        .find(|e| e.key == req.target_env_key)
        .ok_or_else(|| format!("未找到目标：{}", req.target_env_key))?;

    let _leases = acquire_leases_for_distros([
        if src_env.kind == "wsl" {
            src_env.distro.clone()
        } else {
            String::new()
        },
        if dst_env.kind == "wsl" {
            dst_env.distro.clone()
        } else {
            String::new()
        },
    ]);

    let mut enable_symlink_ids = Vec::new();
    let mut enable_copy_ids = Vec::new();
    let mut disable_ids = Vec::new();

    for row in &matrix.rows {
        if let Some(ref kind_filter) = req.kind_filter {
            if row.kind != *kind_filter {
                continue;
            }
        }
        let Some(src_cell) = row.cells.get(&src_env.key) else {
            continue;
        };
        let dst_enabled = row.cells.get(&dst_env.key).map(|c| c.enabled).unwrap_or(false);
        if src_cell.enabled == dst_enabled {
            continue;
        }
        if src_cell.enabled {
            let mode = if dst_env.kind == "wsl" && row.kind == AssetKind::Skill {
                config.default_wsl_mount_mode.clone()
            } else {
                MountMode::Copy
            };
            if mode == MountMode::Symlink {
                enable_symlink_ids.push(row.id.clone());
            } else {
                enable_copy_ids.push(row.id.clone());
            }
        } else {
            disable_ids.push(row.id.clone());
        }
    }

    let mut warnings = Vec::new();
    for (ids, enabled, mode) in [
        (enable_symlink_ids, true, Some(MountMode::Symlink)),
        (enable_copy_ids, true, Some(MountMode::Copy)),
        (disable_ids, false, None),
    ] {
        if ids.is_empty() {
            continue;
        }
        let res = batch_toggle_assets(
            config,
            manifest,
            running_map,
            &BatchToggleAssetsRequest {
                env_key: req.target_env_key.clone(),
                asset_ids: ids,
                enabled,
                mount_mode: mode,
            },
        )?;
        warnings.extend(res.warnings);
    }

    let mut final_matrix = build_assets_matrix(config, manifest, running_map);
    final_matrix.warnings = warnings;
    Ok(final_matrix)
}

pub fn ingest_asset_to_library(
    config: &AppConfig,
    manifest: &mut LibraryManifest,
    running_map: &HashMap<String, String>,
    asset_id: &str,
) -> Result<AssetsMatrix, String> {
    let matrix = build_assets_matrix(config, manifest, running_map);
    let row = matrix
        .rows
        .iter()
        .find(|r| r.id == asset_id)
        .ok_or_else(|| format!("未找到资产：{asset_id}"))?;

    let src = Path::new(&row.source_path);
    if !src.exists() {
        return Err(format!("源目录不存在：{}", src.display()));
    }
    let folder = if row.kind == AssetKind::Skill { "skills" } else { "plugins" };
    let dst = PathBuf::from(&config.library_root).join(folder).join(&row.name);
    copy_dir_recursive(src, &dst)?;

    let dst_str = dst.to_string_lossy().to_string();
    if let Some(item) = manifest.items.iter_mut().find(|i| i.id == row.id) {
        item.origin = AssetOrigin::Library;
        item.source_path = dst_str;
    } else {
        manifest.items.push(LibraryItem {
            id: row.id.clone(),
            kind: row.kind.clone(),
            name: row.name.clone(),
            origin: AssetOrigin::Library,
            source_path: dst_str,
            version: row.version.clone(),
            env_bindings: HashMap::new(),
        });
    }
    save_library_manifest(&config.library_root, manifest)?;

    Ok(build_assets_matrix(config, manifest, running_map))
}

/// Updates only `userSettings.remoteControlEnabled` and (when non-empty)
/// `userSettings.remoteControlHostname` in target config.json, preserving all unrelated keys.
pub fn read_remote_control_from_config(config_json_path: &Path) -> (bool, String) {
    let raw = match fs::read_to_string(config_json_path) {
        Ok(r) => r,
        Err(_) => return (false, String::new()),
    };
    let val: Value = match serde_json::from_str(raw.trim_start_matches('\u{feff}')) {
        Ok(v) => v,
        Err(_) => return (false, String::new()),
    };
    let us = val.get("userSettings");
    let enabled = us
        .and_then(|u| u.get("remoteControlEnabled"))
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let hostname = us
        .and_then(|u| u.get("remoteControlHostname"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    (enabled, hostname)
}

pub fn update_remote_control_in_config(
    config_json_path: &Path,
    enabled: bool,
    hostname: &str,
) -> Result<(), String> {
    let mut root: Value = if config_json_path.exists() {
        let raw = fs::read_to_string(config_json_path)
            .map_err(|e| format!("读取 config.json 失败：{e}"))?;
        serde_json::from_str(raw.trim_start_matches('\u{feff}'))
            .unwrap_or_else(|_| Value::Object(Map::new()))
    } else {
        Value::Object(Map::new())
    };

    if !root.is_object() {
        root = Value::Object(Map::new());
    }
    let root_obj = root.as_object_mut().unwrap();
    let us_val = root_obj
        .entry("userSettings".to_string())
        .or_insert_with(|| Value::Object(Map::new()));
    if !us_val.is_object() {
        *us_val = Value::Object(Map::new());
    }
    let us_obj = us_val.as_object_mut().unwrap();
    us_obj.insert("remoteControlEnabled".to_string(), Value::Bool(enabled));
    let trimmed_host = hostname.trim();
    if !trimmed_host.is_empty() {
        us_obj.insert(
            "remoteControlHostname".to_string(),
            Value::String(trimmed_host.to_string()),
        );
    }

    write_json_atomic(config_json_path, &root)
}

pub fn get_instance_remote_control(
    config: &AppConfig,
    running_map: &HashMap<String, String>,
    instance_id: &str,
) -> Result<RemoteControlSettings, String> {
    let targets = discover_targets(config, running_map);
    let key = format!("inst:{instance_id}");
    let env = targets
        .into_iter()
        .find(|t| t.key == key)
        .ok_or_else(|| format!("未找到实例：{instance_id}"))?;
    let _lease = if env.kind == "wsl" {
        Some(acquire_wsl_lease(&env.distro))
    } else {
        None
    };
    let cfg_json = env_gemini_config_dir(&env).join("config.json");
    let (enabled, hostname) = read_remote_control_from_config(&cfg_json);
    Ok(RemoteControlSettings {
        enabled,
        hostname,
        config_path: cfg_json.to_string_lossy().to_string(),
        shared_with: env.shared_with,
    })
}

pub fn update_instance_remote_control(
    config: &AppConfig,
    running_map: &HashMap<String, String>,
    req: &UpdateRemoteControlRequest,
) -> Result<RemoteControlSettings, String> {
    let targets = discover_targets(config, running_map);
    let key = format!("inst:{}", req.instance_id);
    let env = targets
        .into_iter()
        .find(|t| t.key == key)
        .ok_or_else(|| format!("未找到实例：{}", req.instance_id))?;
    let _lease = if env.kind == "wsl" {
        Some(acquire_wsl_lease(&env.distro))
    } else {
        None
    };
    let cfg_json = env_gemini_config_dir(&env).join("config.json");
    update_remote_control_in_config(&cfg_json, req.enabled, &req.hostname)?;
    let (enabled, hostname) = read_remote_control_from_config(&cfg_json);
    Ok(RemoteControlSettings {
        enabled,
        hostname,
        config_path: cfg_json.to_string_lossy().to_string(),
        shared_with: env.shared_with,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preserves_unrelated_keys_when_toggling_plugin_enabled() {
        let tmp = std::env::temp_dir().join(format!("agy-plugin-cfg-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&tmp).unwrap();
        let cfg_path = tmp.join("config.json");
        fs::write(
            &cfg_path,
            r#"{"theme":"dark","plugins":{"other":{"enabled":true,"custom":42}}}"#,
        )
        .unwrap();

        update_plugin_enabled_in_config(&cfg_path, "github", false).unwrap();
        update_plugins_enabled_in_config(
            &cfg_path,
            &[("alpha".into(), true), ("beta".into(), false)],
        )
        .unwrap();
        let raw = fs::read_to_string(&cfg_path).unwrap();
        let val: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(val["theme"], "dark");
        assert_eq!(val["plugins"]["other"]["custom"], 42);
        assert_eq!(val["plugins"]["github"]["enabled"], false);
        assert_eq!(val["plugins"]["alpha"]["enabled"], true);
        assert_eq!(val["plugins"]["beta"]["enabled"], false);
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn disables_physical_skill_non_destructively_to_staging_dir() {
        let tmp = std::env::temp_dir().join(format!("agy-skill-stage-{}", uuid::Uuid::new_v4()));
        let skill = tmp.join("skills").join("demo");
        fs::create_dir_all(&skill).unwrap();
        fs::write(skill.join("SKILL.md"), "hello").unwrap();

        toggle_skill_in_windows_dir(&tmp, "demo", &skill, false).unwrap();
        assert!(!skill.exists());
        assert!(tmp.join(".skills-disabled").join("demo").join("SKILL.md").exists());

        toggle_skill_in_windows_dir(&tmp, "demo", &skill, true).unwrap();
        assert!(skill.join("SKILL.md").exists());
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn reads_nested_plugins_from_remote_sync_state() {
        let tmp = std::env::temp_dir().join(format!("agy-sync-state-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&tmp).unwrap();
        let sync_path = tmp.join("remote_plugin_sync_state.json");
        fs::write(
            &sync_path,
            r#"{"userScope":"u1","bootstrapped":true,"syncTime":"2026-12-25","plugins":{"github":{"version":"1.0"},"superpowers":{"version":"2.0"}},"unmatched":{},"matchEpoch":1}"#,
        )
        .unwrap();

        let synced = read_auto_synced_plugins(&sync_path);
        assert!(synced.contains("github"));
        assert!(synced.contains("superpowers"));
        assert!(!synced.contains("userScope"));
        assert!(!synced.contains("bootstrapped"));
        assert_eq!(synced.len(), 2);
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn updates_remote_control_settings_preserving_unrelated_keys() {
        let tmp = std::env::temp_dir().join(format!("agy-rc-cfg-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&tmp).unwrap();
        let cfg_path = tmp.join("config.json");
        fs::write(
            &cfg_path,
            r#"{"plugins":{"github":{"enabled":true}},"sidecars":{"x":1},"userSettings":{"enableTerminalSandbox":true,"remoteControlEnabled":true,"remoteControlHostname":"old-name"}}"#,
        )
        .unwrap();

        update_remote_control_in_config(&cfg_path, false, "WSL-Arch").unwrap();
        let (enabled, hostname) = read_remote_control_from_config(&cfg_path);
        assert!(!enabled);
        assert_eq!(hostname, "WSL-Arch");

        let raw = fs::read_to_string(&cfg_path).unwrap();
        let val: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(val["plugins"]["github"]["enabled"], true);
        assert_eq!(val["sidecars"]["x"], 1);
        assert_eq!(val["userSettings"]["enableTerminalSandbox"], true);

        // Blank hostname preserves existing value
        update_remote_control_in_config(&cfg_path, true, "   ").unwrap();
        let (enabled2, hostname2) = read_remote_control_from_config(&cfg_path);
        assert!(enabled2);
        assert_eq!(hostname2, "WSL-Arch");
        let _ = fs::remove_dir_all(&tmp);
    }
}
