use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

use serde_json::{Map, Value};

use crate::config_io::{copy_dir_recursive, save_library_manifest, write_json_atomic};
use crate::instances::{resolve_windows_isolation_home, resolve_wsl_isolation_root};
use crate::models::{
    AppConfig, AssetCellState, AssetKind, AssetMatrixRow, AssetOrigin, AssetsMatrix,
    BatchToggleAssetsRequest, EnvBinding, EnvPolicy, EnvTarget, GuardHealthItem, GuardHealthReport,
    HookMetadata, InstanceProfile, LibraryItem, LibraryManifest, McpMetadata, MountMode,
    PluginBundleMeta, RemoteControlSettings, RuleMetadata, SyncMode, SyncTargetAssetsRequest,
    ToggleAssetRequest, UpdateRemoteControlRequest,
};
use crate::wsl::{
    acquire_wsl_lease, list_wsl_distros, normalize_linux_path, normalize_win_path,
    resolve_wsl_home, windows_to_wsl_path, wsl_batch_toggle_skills, wsl_check_node_version,
    wsl_copy_dir, wsl_ensure_dir, wsl_inspect_skills_dir, wsl_to_unc_path, WslDistroLease,
    WslSkillBatchOp,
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
    content_hash: String,
}

struct ScannedPlugin {
    name: String,
    source_path: String,
    version: String,
    is_auto: bool,
    enabled: bool,
    bundle_meta: PluginBundleMeta,
    content_hash: String,
}

struct ScannedMcp {
    name: String,
    source_path: String,
    enabled: bool,
    meta: McpMetadata,
    content_hash: String,
}

struct ScannedRule {
    name: String,
    source_path: String,
    enabled: bool,
    disabled_staged: bool,
    meta: RuleMetadata,
    content_hash: String,
}

struct ScannedHook {
    name: String,
    source_path: String,
    enabled: bool,
    meta: HookMetadata,
    content_hash: String,
}

struct ScannedEnvAssets {
    active_skills: Vec<ScannedSkill>,
    disabled_skills: Vec<(String, String)>,
    plugins: Vec<ScannedPlugin>,
    mcps: Vec<ScannedMcp>,
    rules: Vec<ScannedRule>,
    hooks: Vec<ScannedHook>,
}

fn fnv1a_64_hex(bytes: &[u8]) -> String {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for &b in bytes {
        hash ^= b as u64;
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    format!("{hash:016x}")
}

fn hash_text_normalized(text: &str) -> String {
    let normalized = text.trim_start_matches('\u{feff}').replace("\r\n", "\n");
    fnv1a_64_hex(normalized.as_bytes())
}

fn canonicalize_json(val: &Value) -> Value {
    match val {
        Value::Object(map) => {
            let mut keys: Vec<&String> = map.keys().collect();
            keys.sort();
            let mut out = Map::new();
            for k in keys {
                out.insert(k.clone(), canonicalize_json(&map[k]));
            }
            Value::Object(out)
        }
        Value::Array(arr) => Value::Array(arr.iter().map(canonicalize_json).collect()),
        other => other.clone(),
    }
}

fn hash_json_without_key(entry: &Value, strip_key: &str) -> String {
    let mut cloned = entry.clone();
    if let Some(obj) = cloned.as_object_mut() {
        obj.remove(strip_key);
    }
    let canon = canonicalize_json(&cloned);
    let serialized = serde_json::to_string(&canon).unwrap_or_default();
    fnv1a_64_hex(serialized.as_bytes())
}

fn compute_skill_hash(skill_dir: &Path) -> String {
    let skill_md = skill_dir.join("SKILL.md");
    match fs::read_to_string(skill_md) {
        Ok(text) => hash_text_normalized(&text),
        Err(_) => String::new(),
    }
}

fn compute_plugin_hash(plugin_dir: &Path, version: &str) -> String {
    let pj = fs::read_to_string(plugin_dir.join("plugin.json")).unwrap_or_default();
    let payload = format!("{version}|{}", pj.trim_start_matches('\u{feff}').replace("\r\n", "\n"));
    fnv1a_64_hex(payload.as_bytes())
}

fn inspect_plugin_bundle(plugin_dir: &Path) -> PluginBundleMeta {
    let skill_count = fs::read_dir(plugin_dir.join("skills"))
        .map(|it| {
            it.flatten()
                .filter(|e| e.path().is_dir())
                .count()
        })
        .unwrap_or(0);
    let mcp_count = read_mcp_servers(&plugin_dir.join("mcp_config.json")).len();
    let hook_count = read_hooks_map(&plugin_dir.join("hooks.json")).len();
    let rule_count = fs::read_dir(plugin_dir.join("rules"))
        .map(|it| {
            it.flatten()
                .filter(|e| {
                    let p = e.path();
                    p.is_file() && p.extension().and_then(|s| s.to_str()).map(|s| s.eq_ignore_ascii_case("md")).unwrap_or(false)
                })
                .count()
        })
        .unwrap_or(0);
    PluginBundleMeta {
        skill_count,
        mcp_count,
        hook_count,
        rule_count,
    }
}

pub fn is_safe_rule_name(name: &str) -> bool {
    if name == "GEMINI.md" || name == "AGENTS.md" {
        return true;
    }
    if let Some(file) = name.strip_prefix("rules/") {
        return !file.is_empty()
            && !file.contains('/')
            && !file.contains('\\')
            && !file.contains("..")
            && file.to_ascii_lowercase().ends_with(".md");
    }
    false
}

fn rule_paths_in_cfg(cfg_dir: &Path, name: &str) -> (PathBuf, PathBuf) {
    if let Some(file) = name.strip_prefix("rules/") {
        (
            cfg_dir.join("rules").join(file),
            cfg_dir.join(".rules-disabled").join("rules").join(file),
        )
    } else {
        (
            cfg_dir.join(name),
            cfg_dir.join(".rules-disabled").join(name),
        )
    }
}

fn rule_library_path(library_root: &str, name: &str) -> PathBuf {
    let base = PathBuf::from(library_root).join("rules");
    if let Some(file) = name.strip_prefix("rules/") {
        base.join("rules").join(file)
    } else {
        base.join(name)
    }
}

pub fn extract_rule_metadata(name: &str, path: &Path) -> (RuleMetadata, String) {
    let raw = fs::read_to_string(path).unwrap_or_default();
    let cleaned = raw.trim_start_matches('\u{feff}');
    let size_bytes = fs::metadata(path)
        .map(|m| m.len())
        .unwrap_or_else(|_| cleaned.len() as u64);
    let content_hash = hash_text_normalized(cleaned);
    let scope = if name.starts_with("rules/") {
        "rules-dir".to_string()
    } else {
        "root".to_string()
    };
    let preview = cleaned
        .lines()
        .map(|l| l.trim())
        .find(|l| !l.is_empty() && *l != "---")
        .map(|l| l.trim_start_matches('#').trim())
        .map(|l| {
            let mut s: String = l.chars().take(90).collect();
            if l.chars().count() > 90 {
                s.push('…');
            }
            s
        })
        .unwrap_or_default();
    (
        RuleMetadata {
            scope,
            size_bytes,
            preview,
        },
        content_hash,
    )
}

pub fn toggle_rule_in_dir(
    cfg_dir: &Path,
    rule_name: &str,
    source_file: Option<&Path>,
    enabled: bool,
    overwrite: bool,
) -> Result<(), String> {
    if !is_safe_rule_name(rule_name) {
        return Err(format!("非法的规则文件名：{rule_name}"));
    }
    let (active_path, staged_path) = rule_paths_in_cfg(cfg_dir, rule_name);

    if enabled {
        if let Some(parent) = active_path.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("创建规则目录失败：{e}"))?;
        }
        if overwrite {
            if let Some(src) = source_file.filter(|p| p.exists() && p.is_file()) {
                let raw = fs::read_to_string(src)
                    .map_err(|e| format!("读取规则源文件失败 ({}): {e}", src.display()))?;
                let clean = raw.trim_start_matches('\u{feff}');
                fs::write(&active_path, clean.as_bytes())
                    .map_err(|e| format!("写入规则文件失败 ({}): {e}", active_path.display()))?;
                if staged_path.exists() {
                    let _ = fs::remove_file(&staged_path);
                }
                return Ok(());
            }
        }
        if active_path.exists() {
            return Ok(());
        }
        if staged_path.exists() {
            fs::rename(&staged_path, &active_path)
                .map_err(|e| format!("恢复已暂存规则失败：{e}"))?;
            return Ok(());
        }
        if let Some(src) = source_file.filter(|p| p.exists() && p.is_file()) {
            let raw = fs::read_to_string(src)
                .map_err(|e| format!("读取规则源文件失败 ({}): {e}", src.display()))?;
            let clean = raw.trim_start_matches('\u{feff}');
            fs::write(&active_path, clean.as_bytes())
                .map_err(|e| format!("写入规则文件失败 ({}): {e}", active_path.display()))?;
            return Ok(());
        }
        return Err(format!("未找到规则 {rule_name} 的源文件，无法写入目标"));
    }

    if active_path.exists() {
        if let Some(parent) = staged_path.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("创建 .rules-disabled 目录失败：{e}"))?;
        }
        if staged_path.exists() {
            fs::remove_file(&staged_path).map_err(|e| format!("清理旧暂存规则失败：{e}"))?;
        }
        fs::rename(&active_path, &staged_path)
            .map_err(|e| format!("无损暂存规则失败：{e}"))?;
    }
    Ok(())
}

pub fn read_hooks_map(hooks_json_path: &Path) -> BTreeMap<String, Value> {
    let mut map = BTreeMap::new();
    let Ok(raw) = fs::read_to_string(hooks_json_path) else {
        return map;
    };
    let Ok(val) = serde_json::from_str::<Value>(raw.trim_start_matches('\u{feff}')) else {
        return map;
    };
    if let Some(obj) = val.as_object() {
        for (name, entry) in obj {
            if entry.is_object() {
                map.insert(name.clone(), entry.clone());
            }
        }
    }
    map
}

fn redact_command_line(cmd: &str) -> String {
    let mut parts = Vec::new();
    let mut redact_next = false;
    for tok in cmd.split_whitespace() {
        if redact_next {
            parts.push("••••".to_string());
            redact_next = false;
        } else if is_secret_flag(tok) {
            parts.push(tok.to_string());
            redact_next = true;
        } else {
            parts.push(redact_arg(tok));
        }
    }
    let joined = parts.join(" ");
    let mut out: String = joined.chars().take(100).collect();
    if joined.chars().count() > 100 {
        out.push('…');
    }
    out
}

fn has_windows_shell_hint(cmd: &str) -> bool {
    let lower = cmd.to_ascii_lowercase();
    lower.contains(".ps1")
        || lower.contains("powershell")
        || lower.contains("pwsh")
        || lower.contains("cmd /c")
        || cmd.split_whitespace().any(has_windows_path_token)
}

fn has_posix_shell_hint(cmd: &str) -> bool {
    let lower = cmd.to_ascii_lowercase();
    lower.contains(".sh")
        || lower.contains("bash ")
        || lower.contains("/bin/sh")
        || cmd.split_whitespace().any(has_posix_path_token)
}

pub fn extract_hook_metadata(entry: &Value) -> HookMetadata {
    const EVENTS: &[&str] = &[
        "SessionStart",
        "PreToolUse",
        "PostToolUse",
        "PreInvocation",
        "PostInvocation",
        "Stop",
    ];
    let mut events = Vec::new();
    let mut commands = Vec::new();

    for &ev in EVENTS {
        let Some(arr) = entry.get(ev).and_then(|v| v.as_array()) else {
            continue;
        };
        if arr.is_empty() {
            continue;
        }
        events.push(ev.to_string());
        for item in arr {
            if let Some(cmd) = item.get("command").and_then(|v| v.as_str()) {
                if !cmd.trim().is_empty() {
                    commands.push(cmd.trim().to_string());
                }
            }
            if let Some(nested) = item.get("hooks").and_then(|v| v.as_array()) {
                for h in nested {
                    if let Some(cmd) = h.get("command").and_then(|v| v.as_str()) {
                        if !cmd.trim().is_empty() {
                            commands.push(cmd.trim().to_string());
                        }
                    }
                }
            }
        }
    }

    let has_windows_path = commands.iter().any(|c| has_windows_shell_hint(c));
    let has_posix_path = commands.iter().any(|c| has_posix_shell_hint(c));
    let summary = commands
        .first()
        .map(|c| redact_command_line(c))
        .unwrap_or_default();

    HookMetadata {
        events,
        summary,
        has_windows_path,
        has_posix_path,
    }
}

pub fn update_hooks_in_config(
    hooks_json_path: &Path,
    updates: &[(String, bool, Option<Value>, bool)],
) -> Result<(), String> {
    if updates.is_empty() {
        return Ok(());
    }
    let mut root: Value = if hooks_json_path.exists() {
        let raw = fs::read_to_string(hooks_json_path)
            .map_err(|e| format!("读取 hooks.json 失败：{e}"))?;
        let cleaned = raw.trim_start_matches('\u{feff}').trim();
        if cleaned.is_empty() {
            Value::Object(Map::new())
        } else {
            serde_json::from_str(cleaned).unwrap_or_else(|_| Value::Object(Map::new()))
        }
    } else {
        Value::Object(Map::new())
    };
    if !root.is_object() {
        root = Value::Object(Map::new());
    }
    let obj = root.as_object_mut().unwrap();

    for (name, enabled, source_entry, overwrite) in updates {
        if *enabled {
            if *overwrite {
                if let Some(mut val) = source_entry.clone() {
                    if let Some(eo) = val.as_object_mut() {
                        if eo.get("enabled").and_then(|v| v.as_bool()) == Some(false) {
                            eo.remove("enabled");
                        }
                    }
                    obj.insert(name.clone(), val);
                    continue;
                }
            }
            if let Some(existing) = obj.get_mut(name) {
                if let Some(eo) = existing.as_object_mut() {
                    if eo.get("enabled").and_then(|v| v.as_bool()) == Some(false) {
                        eo.remove("enabled");
                    }
                }
            } else if let Some(mut val) = source_entry.clone() {
                if let Some(eo) = val.as_object_mut() {
                    if eo.get("enabled").and_then(|v| v.as_bool()) == Some(false) {
                        eo.remove("enabled");
                    }
                }
                obj.insert(name.clone(), val);
            } else {
                return Err(format!("未找到 Hook {name} 的配置定义，无法写入目标"));
            }
        } else if let Some(existing) = obj.get_mut(name) {
            if let Some(eo) = existing.as_object_mut() {
                eo.insert("enabled".to_string(), Value::Bool(false));
            }
        }
    }

    write_json_atomic(hooks_json_path, &root)
}

fn check_hook_cross_os_warning(env: &EnvTarget, name: &str, meta: &HookMetadata) -> Option<String> {
    if env.kind == "wsl" && meta.has_windows_path {
        return Some(format!(
            "Hook {name} 包含 Windows 命令或路径（.ps1/.cmd/盘符），同步到 WSL {} 后可能无法执行",
            env.distro
        ));
    }
    if env.kind != "wsl" && meta.has_posix_path {
        return Some(format!(
            "Hook {name} 包含 Linux 命令或路径（.sh/bash//usr），同步到 Windows 后可能无法执行"
        ));
    }
    None
}

fn load_hook_entry_from_source(source_path: &str, name: &str) -> Option<Value> {
    if let Some((file_part, entry_name)) = source_path.split_once('#') {
        let target_name = if entry_name.is_empty() { name } else { entry_name };
        return read_hooks_map(Path::new(file_part)).remove(target_name);
    }
    let p = Path::new(source_path);
    if p.exists() && p.is_file() {
        if let Ok(raw) = fs::read_to_string(p) {
            if let Ok(val) = serde_json::from_str::<Value>(raw.trim_start_matches('\u{feff}')) {
                if val.is_object() {
                    return Some(val);
                }
            }
        }
    }
    None
}

fn find_hook_entry_for_row(
    row: &AssetMatrixRow,
    environments: &[EnvTarget],
    preferred_hooks_json: Option<&Path>,
) -> Option<Value> {
    if let Some(pref) = preferred_hooks_json {
        if let Some(val) = read_hooks_map(pref).remove(&row.name) {
            return Some(val);
        }
    }
    if let Some(val) = load_hook_entry_from_source(&row.source_path, &row.name) {
        return Some(val);
    }
    for env in environments {
        let hooks_path = env_gemini_config_dir(env).join("hooks.json");
        if let Some(val) = read_hooks_map(&hooks_path).remove(&row.name) {
            return Some(val);
        }
    }
    None
}

fn find_rule_source_file(
    row: &AssetMatrixRow,
    environments: &[EnvTarget],
    preferred_env: Option<&EnvTarget>,
) -> Option<PathBuf> {
    if let Some(src_env) = preferred_env {
        let (active, staged) = rule_paths_in_cfg(&env_gemini_config_dir(src_env), &row.name);
        if active.exists() && active.is_file() {
            return Some(active);
        }
        if staged.exists() && staged.is_file() {
            return Some(staged);
        }
    }
    let direct = PathBuf::from(&row.source_path);
    if direct.exists() && direct.is_file() {
        return Some(direct);
    }
    for env in environments {
        let (active, staged) = rule_paths_in_cfg(&env_gemini_config_dir(env), &row.name);
        if active.exists() && active.is_file() {
            return Some(active);
        }
        if staged.exists() && staged.is_file() {
            return Some(staged);
        }
    }
    None
}

fn find_skill_or_plugin_source_dir(
    row: &AssetMatrixRow,
    preferred_env: Option<&EnvTarget>,
) -> PathBuf {
    if let Some(src_env) = preferred_env {
        let cfg = env_gemini_config_dir(src_env);
        let candidate = if row.kind == AssetKind::Skill {
            let active = cfg.join("skills").join(&row.name);
            if active.exists() {
                active
            } else {
                cfg.join(".skills-disabled").join(&row.name)
            }
        } else {
            cfg.join("plugins").join(&row.name)
        };
        if candidate.exists() {
            return candidate;
        }
    }
    PathBuf::from(&row.source_path)
}

pub fn read_mcp_servers(mcp_config_path: &Path) -> BTreeMap<String, Value> {
    let mut map = BTreeMap::new();
    let Ok(raw) = fs::read_to_string(mcp_config_path) else {
        return map;
    };
    let Ok(val) = serde_json::from_str::<Value>(raw.trim_start_matches('\u{feff}')) else {
        return map;
    };
    if let Some(servers) = val.get("mcpServers").and_then(|v| v.as_object()) {
        for (name, entry) in servers {
            if entry.is_object() {
                map.insert(name.clone(), entry.clone());
            }
        }
    }
    map
}

fn is_secret_token_name(name: &str) -> bool {
    let upper = name.to_ascii_uppercase();
    upper.contains("TOKEN")
        || upper.contains("KEY")
        || upper.contains("SECRET")
        || upper.contains("PASS")
        || upper.contains("AUTH")
}

fn is_secret_flag(arg: &str) -> bool {
    matches!(
        arg.to_ascii_lowercase().as_str(),
        "--token" | "--api-key" | "--apikey" | "--key" | "--secret" | "--password" | "-k"
    )
}

fn redact_arg(arg: &str) -> String {
    if let Some((k, v)) = arg.split_once('=') {
        if !v.is_empty() && is_secret_token_name(k) {
            return format!("{k}=••••");
        }
    }
    arg.to_string()
}

fn has_windows_path_token(s: &str) -> bool {
    let trimmed = s.trim();
    if trimmed.is_empty() {
        return false;
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with(r"\\")
        || lower.ends_with(".exe")
        || lower.ends_with(".cmd")
        || lower.ends_with(".bat")
        || lower.ends_with(".ps1")
    {
        return true;
    }
    let bytes = trimmed.as_bytes();
    if bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && (bytes[2] == b'\\' || bytes[2] == b'/')
    {
        return true;
    }
    false
}

fn has_posix_path_token(s: &str) -> bool {
    let trimmed = s.trim();
    [
        "/usr/", "/bin/", "/home/", "/opt/", "/etc/", "/var/", "/root/", "/mnt/",
    ]
    .iter()
    .any(|prefix| trimmed.starts_with(prefix))
}

pub fn extract_mcp_metadata(entry: &Value) -> McpMetadata {
    let mut env_keys: Vec<String> = entry
        .get("env")
        .and_then(|v| v.as_object())
        .map(|o| o.keys().cloned().collect())
        .unwrap_or_default();
    env_keys.sort();

    let mut header_keys: Vec<String> = entry
        .get("headers")
        .and_then(|v| v.as_object())
        .map(|o| o.keys().cloned().collect())
        .unwrap_or_default();
    header_keys.sort();

    let remote_url = entry
        .get("url")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
        .or_else(|| {
            entry
                .get("serverUrl")
                .and_then(|v| v.as_str())
                .filter(|s| !s.trim().is_empty())
        });

    if let Some(url) = remote_url {
        return McpMetadata {
            transport: "http".to_string(),
            summary: url.trim().to_string(),
            has_windows_path: false,
            has_posix_path: false,
            env_keys,
            header_keys,
        };
    }

    if let Some(command) = entry
        .get("command")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
    {
        let mut has_win = has_windows_path_token(command);
        let mut has_posix = has_posix_path_token(command);
        let mut parts = vec![command.trim().to_string()];
        let mut redact_next = false;

        if let Some(args) = entry.get("args").and_then(|v| v.as_array()) {
            for arg_val in args {
                let Some(arg) = arg_val.as_str() else {
                    continue;
                };
                if has_windows_path_token(arg) {
                    has_win = true;
                }
                if has_posix_path_token(arg) {
                    has_posix = true;
                }
                if redact_next {
                    parts.push("••••".to_string());
                    redact_next = false;
                } else if is_secret_flag(arg) {
                    parts.push(arg.to_string());
                    redact_next = true;
                } else {
                    parts.push(redact_arg(arg));
                }
            }
        }

        return McpMetadata {
            transport: "stdio".to_string(),
            summary: parts.join(" "),
            has_windows_path: has_win,
            has_posix_path: has_posix,
            env_keys,
            header_keys,
        };
    }

    McpMetadata {
        transport: "unknown".to_string(),
        summary: String::new(),
        has_windows_path: false,
        has_posix_path: false,
        env_keys,
        header_keys,
    }
}

pub fn update_mcp_servers_in_config(
    mcp_config_path: &Path,
    updates: &[(String, bool, Option<Value>, bool)],
) -> Result<(), String> {
    if updates.is_empty() {
        return Ok(());
    }
    let mut root: Value = if mcp_config_path.exists() {
        let raw = fs::read_to_string(mcp_config_path)
            .map_err(|e| format!("读取 mcp_config.json 失败：{e}"))?;
        let cleaned = raw.trim_start_matches('\u{feff}').trim();
        if cleaned.is_empty() {
            Value::Object(Map::new())
        } else {
            serde_json::from_str(cleaned).unwrap_or_else(|_| Value::Object(Map::new()))
        }
    } else {
        Value::Object(Map::new())
    };

    if !root.is_object() {
        root = Value::Object(Map::new());
    }
    let root_obj = root.as_object_mut().unwrap();
    let servers_val = root_obj
        .entry("mcpServers".to_string())
        .or_insert_with(|| Value::Object(Map::new()));
    if !servers_val.is_object() {
        *servers_val = Value::Object(Map::new());
    }
    let servers_obj = servers_val.as_object_mut().unwrap();

    for (name, enabled, source_entry, overwrite) in updates {
        if *enabled {
            if *overwrite {
                if let Some(mut val) = source_entry.clone() {
                    if let Some(obj) = val.as_object_mut() {
                        obj.remove("disabled");
                    }
                    servers_obj.insert(name.clone(), val);
                    continue;
                }
            }
            if let Some(existing) = servers_obj.get_mut(name) {
                if let Some(obj) = existing.as_object_mut() {
                    obj.remove("disabled");
                }
            } else if let Some(mut val) = source_entry.clone() {
                if let Some(obj) = val.as_object_mut() {
                    obj.remove("disabled");
                }
                servers_obj.insert(name.clone(), val);
            } else {
                return Err(format!("未找到 MCP {name} 的配置定义，无法写入目标"));
            }
        } else if let Some(existing) = servers_obj.get_mut(name) {
            if let Some(obj) = existing.as_object_mut() {
                obj.insert("disabled".to_string(), Value::Bool(true));
            }
        }
    }

    write_json_atomic(mcp_config_path, &root)
}

#[allow(dead_code)]
pub fn copy_enabled_mcp_servers(
    source_mcp_path: &Path,
    target_mcp_path: &Path,
) -> Result<usize, String> {
    let source_servers = read_mcp_servers(source_mcp_path);
    if source_servers.is_empty() {
        return Ok(0);
    }

    let mut root: Value = if target_mcp_path.exists() {
        let raw = fs::read_to_string(target_mcp_path)
            .map_err(|e| format!("读取目标 mcp_config.json 失败：{e}"))?;
        let cleaned = raw.trim_start_matches('\u{feff}').trim();
        if cleaned.is_empty() {
            Value::Object(Map::new())
        } else {
            serde_json::from_str(cleaned).unwrap_or_else(|_| Value::Object(Map::new()))
        }
    } else {
        Value::Object(Map::new())
    };
    if !root.is_object() {
        root = Value::Object(Map::new());
    }
    let root_obj = root.as_object_mut().unwrap();
    let servers_val = root_obj
        .entry("mcpServers".to_string())
        .or_insert_with(|| Value::Object(Map::new()));
    if !servers_val.is_object() {
        *servers_val = Value::Object(Map::new());
    }
    let servers_obj = servers_val.as_object_mut().unwrap();

    let mut copied = 0usize;
    for (name, mut entry) in source_servers {
        let disabled = entry
            .get("disabled")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        if disabled || servers_obj.contains_key(&name) {
            continue;
        }
        if let Some(obj) = entry.as_object_mut() {
            obj.remove("disabled");
        }
        servers_obj.insert(name, entry);
        copied += 1;
    }

    if copied > 0 {
        write_json_atomic(target_mcp_path, &root)?;
    }
    Ok(copied)
}

fn check_mcp_cross_os_warning(env: &EnvTarget, name: &str, meta: &McpMetadata) -> Option<String> {
    if meta.transport != "stdio" {
        return None;
    }
    if env.kind == "wsl" && meta.has_windows_path {
        return Some(format!(
            "MCP {name} 包含 Windows 路径或 .exe/.cmd 命令，同步到 WSL {} 后可能无法启动，请检查 command/args",
            env.distro
        ));
    }
    if env.kind != "wsl" && meta.has_posix_path {
        return Some(format!(
            "MCP {name} 包含 Linux 路径，同步到 Windows 后可能无法启动，请检查 command/args"
        ));
    }
    None
}

fn load_mcp_entry_from_source(source_path: &str, name: &str) -> Option<Value> {
    if let Some((file_part, entry_name)) = source_path.split_once('#') {
        let target_name = if entry_name.is_empty() { name } else { entry_name };
        return read_mcp_servers(Path::new(file_part)).remove(target_name);
    }
    let p = Path::new(source_path);
    if p.exists() && p.is_file() {
        if let Ok(raw) = fs::read_to_string(p) {
            if let Ok(val) = serde_json::from_str::<Value>(raw.trim_start_matches('\u{feff}')) {
                if val.is_object() {
                    if let Some(servers) = val.get("mcpServers").and_then(|v| v.as_object()) {
                        return servers.get(name).cloned();
                    }
                    return Some(val);
                }
            }
        }
    }
    None
}

fn find_mcp_entry_for_row(
    row: &AssetMatrixRow,
    environments: &[EnvTarget],
    preferred_mcp_config: Option<&Path>,
) -> Option<Value> {
    if let Some(pref) = preferred_mcp_config {
        if let Some(val) = read_mcp_servers(pref).remove(&row.name) {
            return Some(val);
        }
    }
    if let Some(val) = load_mcp_entry_from_source(&row.source_path, &row.name) {
        return Some(val);
    }
    for env in environments {
        let mcp_path = env_gemini_config_dir(env).join("mcp_config.json");
        if let Some(val) = read_mcp_servers(&mcp_path).remove(&row.name) {
            return Some(val);
        }
    }
    None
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
                content_hash: compute_skill_hash(&path),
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
            let bundle_meta = inspect_plugin_bundle(&path);
            let content_hash = compute_plugin_hash(&path, &version);
            plugins.push(ScannedPlugin {
                name,
                source_path: path.to_string_lossy().to_string(),
                version,
                is_auto,
                enabled,
                bundle_meta,
                content_hash,
            });
        }
    }

    let mcp_path = cfg_dir.join("mcp_config.json");
    let mcp_path_str = mcp_path.to_string_lossy().to_string();
    let mcps: Vec<ScannedMcp> = read_mcp_servers(&mcp_path)
        .into_iter()
        .map(|(name, entry)| {
            let disabled = entry
                .get("disabled")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            let meta = extract_mcp_metadata(&entry);
            let content_hash = hash_json_without_key(&entry, "disabled");
            ScannedMcp {
                source_path: format!("{mcp_path_str}#{name}"),
                name,
                enabled: !disabled,
                meta,
                content_hash,
            }
        })
        .collect();

    let mut rules_by_name: BTreeMap<String, ScannedRule> = BTreeMap::new();
    for root_name in ["GEMINI.md", "AGENTS.md"] {
        let (active_p, staged_p) = rule_paths_in_cfg(&cfg_dir, root_name);
        if active_p.exists() && active_p.is_file() {
            let (meta, content_hash) = extract_rule_metadata(root_name, &active_p);
            rules_by_name.insert(
                root_name.to_string(),
                ScannedRule {
                    name: root_name.to_string(),
                    source_path: active_p.to_string_lossy().to_string(),
                    enabled: true,
                    disabled_staged: false,
                    meta,
                    content_hash,
                },
            );
        } else if staged_p.exists() && staged_p.is_file() {
            let (meta, content_hash) = extract_rule_metadata(root_name, &staged_p);
            rules_by_name.insert(
                root_name.to_string(),
                ScannedRule {
                    name: root_name.to_string(),
                    source_path: staged_p.to_string_lossy().to_string(),
                    enabled: false,
                    disabled_staged: true,
                    meta,
                    content_hash,
                },
            );
        }
    }
    let rules_dir = cfg_dir.join("rules");
    if let Ok(entries) = fs::read_dir(&rules_dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_file() {
                continue;
            }
            let fname = entry.file_name().to_string_lossy().to_string();
            let rule_name = format!("rules/{fname}");
            if !is_safe_rule_name(&rule_name) {
                continue;
            }
            let (meta, content_hash) = extract_rule_metadata(&rule_name, &path);
            rules_by_name.insert(
                rule_name.clone(),
                ScannedRule {
                    name: rule_name,
                    source_path: path.to_string_lossy().to_string(),
                    enabled: true,
                    disabled_staged: false,
                    meta,
                    content_hash,
                },
            );
        }
    }
    let disabled_rules_dir = cfg_dir.join(".rules-disabled").join("rules");
    if let Ok(entries) = fs::read_dir(&disabled_rules_dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_file() {
                continue;
            }
            let fname = entry.file_name().to_string_lossy().to_string();
            let rule_name = format!("rules/{fname}");
            if !is_safe_rule_name(&rule_name) || rules_by_name.contains_key(&rule_name) {
                continue;
            }
            let (meta, content_hash) = extract_rule_metadata(&rule_name, &path);
            rules_by_name.insert(
                rule_name.clone(),
                ScannedRule {
                    name: rule_name,
                    source_path: path.to_string_lossy().to_string(),
                    enabled: false,
                    disabled_staged: true,
                    meta,
                    content_hash,
                },
            );
        }
    }

    let hooks_path = cfg_dir.join("hooks.json");
    let hooks_path_str = hooks_path.to_string_lossy().to_string();
    let hooks: Vec<ScannedHook> = read_hooks_map(&hooks_path)
        .into_iter()
        .map(|(name, entry)| {
            let enabled = entry
                .get("enabled")
                .and_then(|v| v.as_bool())
                .unwrap_or(true);
            let meta = extract_hook_metadata(&entry);
            let content_hash = hash_json_without_key(&entry, "enabled");
            ScannedHook {
                source_path: format!("{hooks_path_str}#{name}"),
                name,
                enabled,
                meta,
                content_hash,
            }
        })
        .collect();

    ScannedEnvAssets {
        active_skills,
        disabled_skills,
        plugins,
        mcps,
        rules: rules_by_name.into_values().collect(),
        hooks,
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
        let mcp_meta = if item.kind == AssetKind::Mcp {
            load_mcp_entry_from_source(&item.source_path, &item.name)
                .map(|v| extract_mcp_metadata(&v))
        } else {
            None
        };
        let rule_meta = if item.kind == AssetKind::Rule {
            let p = Path::new(&item.source_path);
            if p.exists() && p.is_file() {
                Some(extract_rule_metadata(&item.name, p).0)
            } else {
                None
            }
        } else {
            None
        };
        let hook_meta = if item.kind == AssetKind::Hook {
            load_hook_entry_from_source(&item.source_path, &item.name)
                .map(|v| extract_hook_metadata(&v))
        } else {
            None
        };
        let plugin_meta = if item.kind == AssetKind::Plugin {
            let p = Path::new(&item.source_path);
            if p.exists() && p.is_dir() {
                Some(inspect_plugin_bundle(p))
            } else {
                None
            }
        } else {
            None
        };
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
                mcp_meta,
                rule_meta,
                hook_meta,
                plugin_meta,
                cells: HashMap::new(),
            },
        );
    }

    // 2. Scan library directory on disk for newly added skills/plugins/mcps/rules/hooks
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
                    mcp_meta: None,
                    rule_meta: None,
                    hook_meta: None,
                    plugin_meta: if kind == AssetKind::Plugin {
                        Some(inspect_plugin_bundle(&path))
                    } else {
                        None
                    },
                    cells: HashMap::new(),
                });
            }
        }
    }

    let lib_mcp_dir = lib_root.join("mcp");
    if let Ok(entries) = fs::read_dir(&lib_mcp_dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_file() {
                continue;
            }
            if path.extension().and_then(|e| e.to_str()) != Some("json") {
                continue;
            }
            let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
                continue;
            };
            if stem.is_empty() {
                continue;
            }
            let id = format!("mcp:{stem}");
            let src_str = path.to_string_lossy().to_string();
            let mcp_meta = load_mcp_entry_from_source(&src_str, stem)
                .map(|v| extract_mcp_metadata(&v));
            rows_map.entry(id.clone()).or_insert_with(|| AssetMatrixRow {
                id,
                kind: AssetKind::Mcp,
                name: stem.to_string(),
                origin: AssetOrigin::Library,
                version: String::new(),
                source_path: src_str,
                windows_only: false,
                mcp_meta,
                rule_meta: None,
                hook_meta: None,
                plugin_meta: None,
                cells: HashMap::new(),
            });
        }
    }

    let lib_rules_dir = lib_root.join("rules");
    for root_name in ["GEMINI.md", "AGENTS.md"] {
        let p = lib_rules_dir.join(root_name);
        if p.exists() && p.is_file() {
            let id = format!("rule:{root_name}");
            let src_str = p.to_string_lossy().to_string();
            let rule_meta = Some(extract_rule_metadata(root_name, &p).0);
            rows_map.entry(id.clone()).or_insert_with(|| AssetMatrixRow {
                id,
                kind: AssetKind::Rule,
                name: root_name.to_string(),
                origin: AssetOrigin::Library,
                version: String::new(),
                source_path: src_str,
                windows_only: false,
                mcp_meta: None,
                rule_meta,
                hook_meta: None,
                plugin_meta: None,
                cells: HashMap::new(),
            });
        }
    }
    if let Ok(entries) = fs::read_dir(lib_rules_dir.join("rules")) {
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_file() {
                continue;
            }
            let fname = entry.file_name().to_string_lossy().to_string();
            let rule_name = format!("rules/{fname}");
            if !is_safe_rule_name(&rule_name) {
                continue;
            }
            let id = format!("rule:{rule_name}");
            let src_str = path.to_string_lossy().to_string();
            let rule_meta = Some(extract_rule_metadata(&rule_name, &path).0);
            rows_map.entry(id.clone()).or_insert_with(|| AssetMatrixRow {
                id,
                kind: AssetKind::Rule,
                name: rule_name,
                origin: AssetOrigin::Library,
                version: String::new(),
                source_path: src_str,
                windows_only: false,
                mcp_meta: None,
                rule_meta,
                hook_meta: None,
                plugin_meta: None,
                cells: HashMap::new(),
            });
        }
    }

    let lib_hooks_dir = lib_root.join("hooks");
    if let Ok(entries) = fs::read_dir(&lib_hooks_dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_file() {
                continue;
            }
            if path.extension().and_then(|e| e.to_str()) != Some("json") {
                continue;
            }
            let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
                continue;
            };
            if stem.is_empty() {
                continue;
            }
            let id = format!("hook:{stem}");
            let src_str = path.to_string_lossy().to_string();
            let hook_meta = load_hook_entry_from_source(&src_str, stem)
                .map(|v| extract_hook_metadata(&v));
            rows_map.entry(id.clone()).or_insert_with(|| AssetMatrixRow {
                id,
                kind: AssetKind::Hook,
                name: stem.to_string(),
                origin: AssetOrigin::Library,
                version: String::new(),
                source_path: src_str,
                windows_only: false,
                mcp_meta: None,
                rule_meta: None,
                hook_meta,
                plugin_meta: None,
                cells: HashMap::new(),
            });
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
                mcp_meta: None,
                rule_meta: None,
                hook_meta: None,
                plugin_meta: None,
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
                    content_hash: skill.content_hash.clone(),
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
                mcp_meta: None,
                rule_meta: None,
                hook_meta: None,
                plugin_meta: None,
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
                content_hash: String::new(),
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
                mcp_meta: None,
                rule_meta: None,
                hook_meta: None,
                plugin_meta: Some(plugin.bundle_meta.clone()),
                cells: HashMap::new(),
            });
            if row.version.is_empty() && !plugin.version.is_empty() {
                row.version = plugin.version.clone();
            }
            if row.plugin_meta.is_none() {
                row.plugin_meta = Some(plugin.bundle_meta.clone());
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
                    content_hash: plugin.content_hash.clone(),
                },
            );
        }

        for mcp in &scanned.mcps {
            let id = format!("mcp:{}", mcp.name);
            let row = rows_map.entry(id.clone()).or_insert_with(|| AssetMatrixRow {
                id,
                kind: AssetKind::Mcp,
                name: mcp.name.clone(),
                origin: AssetOrigin::External,
                version: String::new(),
                source_path: mcp.source_path.clone(),
                windows_only: false,
                mcp_meta: Some(mcp.meta.clone()),
                rule_meta: None,
                hook_meta: None,
                plugin_meta: None,
                cells: HashMap::new(),
            });
            if row.mcp_meta.is_none() {
                row.mcp_meta = Some(mcp.meta.clone());
            }
            row.cells.insert(
                env.key.clone(),
                AssetCellState {
                    enabled: mcp.enabled,
                    present: true,
                    disabled_staged: !mcp.enabled,
                    mount_mode: MountMode::Copy,
                    is_symlink: false,
                    symlink_target: String::new(),
                    managed_by_external: row.origin != AssetOrigin::Library,
                    blocked_reason: None,
                    content_hash: mcp.content_hash.clone(),
                },
            );
        }

        for rule in &scanned.rules {
            let id = format!("rule:{}", rule.name);
            let row = rows_map.entry(id.clone()).or_insert_with(|| AssetMatrixRow {
                id,
                kind: AssetKind::Rule,
                name: rule.name.clone(),
                origin: AssetOrigin::External,
                version: String::new(),
                source_path: rule.source_path.clone(),
                windows_only: false,
                mcp_meta: None,
                rule_meta: Some(rule.meta.clone()),
                hook_meta: None,
                plugin_meta: None,
                cells: HashMap::new(),
            });
            if row.rule_meta.is_none() {
                row.rule_meta = Some(rule.meta.clone());
            }
            row.cells.insert(
                env.key.clone(),
                AssetCellState {
                    enabled: rule.enabled,
                    present: rule.enabled,
                    disabled_staged: rule.disabled_staged,
                    mount_mode: MountMode::Copy,
                    is_symlink: false,
                    symlink_target: String::new(),
                    managed_by_external: row.origin != AssetOrigin::Library,
                    blocked_reason: None,
                    content_hash: rule.content_hash.clone(),
                },
            );
        }

        for hook in &scanned.hooks {
            let id = format!("hook:{}", hook.name);
            let row = rows_map.entry(id.clone()).or_insert_with(|| AssetMatrixRow {
                id,
                kind: AssetKind::Hook,
                name: hook.name.clone(),
                origin: AssetOrigin::External,
                version: String::new(),
                source_path: hook.source_path.clone(),
                windows_only: false,
                mcp_meta: None,
                rule_meta: None,
                hook_meta: Some(hook.meta.clone()),
                plugin_meta: None,
                cells: HashMap::new(),
            });
            if row.hook_meta.is_none() {
                row.hook_meta = Some(hook.meta.clone());
            }
            row.cells.insert(
                env.key.clone(),
                AssetCellState {
                    enabled: hook.enabled,
                    present: true,
                    disabled_staged: !hook.enabled,
                    mount_mode: MountMode::Copy,
                    is_symlink: false,
                    symlink_target: String::new(),
                    managed_by_external: row.origin != AssetOrigin::Library,
                    blocked_reason: None,
                    content_hash: hook.content_hash.clone(),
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
                content_hash: String::new(),
            });
        }
    }

    let mut matrix = AssetsMatrix {
        environments,
        rows: rows_map.into_values().collect(),
        warnings: Vec::new(),
        guard_health: None,
    };
    matrix.guard_health = Some(compute_guard_health(config, &matrix));
    matrix
}

const GUARD_PLUGINS: &[&str] = &[
    "agy-powertools-mods-delete-guard",
    "agy-powertools-mods-command-guard",
];

pub fn compute_guard_health(config: &AppConfig, matrix: &AssetsMatrix) -> GuardHealthReport {
    let win_targets: Vec<&EnvTarget> = matrix
        .environments
        .iter()
        .filter(|e| e.kind == "windows")
        .collect();
    let mut windows_enabled_guards = Vec::new();
    for &guard_name in GUARD_PLUGINS {
        let id = format!("plugin:{guard_name}");
        if let Some(row) = matrix.rows.iter().find(|r| r.id == id) {
            let enabled_on_win = win_targets
                .iter()
                .any(|e| row.cells.get(&e.key).map(|c| c.enabled).unwrap_or(false));
            if enabled_on_win {
                windows_enabled_guards.push(guard_name.to_string());
            }
        }
    }

    if windows_enabled_guards.is_empty() {
        return GuardHealthReport {
            windows_enabled_guards,
            items: Vec::new(),
        };
    }

    let mut items = Vec::new();
    for env in &matrix.environments {
        if env.target_type != "instance" || env.kind != "wsl" {
            continue;
        }
        let Some(ref inst_id) = env.instance_id else {
            continue;
        };
        if config.dismissed_guard_warnings.iter().any(|id| id == inst_id) {
            continue;
        }
        let mut missing_guards = Vec::new();
        for guard_name in &windows_enabled_guards {
            let id = format!("plugin:{guard_name}");
            let enabled = matrix
                .rows
                .iter()
                .find(|r| r.id == id)
                .and_then(|r| r.cells.get(&env.key))
                .map(|c| c.enabled)
                .unwrap_or(false);
            if !enabled {
                missing_guards.push(guard_name.clone());
            }
        }
        if !missing_guards.is_empty() {
            items.push(GuardHealthItem {
                instance_id: inst_id.clone(),
                instance_name: env.label.clone(),
                distro: env.distro.clone(),
                env_key: env.key.clone(),
                missing_guards,
            });
        }
    }

    GuardHealthReport {
        windows_enabled_guards,
        items,
    }
}

pub fn toggle_skill_in_windows_dir(
    cfg_dir: &Path,
    skill_name: &str,
    source_path: &Path,
    enabled: bool,
    overwrite: bool,
) -> Result<(), String> {
    let skills_dir = cfg_dir.join("skills");
    let disabled_dir = cfg_dir.join(".skills-disabled");
    let active_path = skills_dir.join(skill_name);
    let staged_path = disabled_dir.join(skill_name);

    if enabled {
        fs::create_dir_all(&skills_dir).map_err(|e| format!("创建 skills 目录失败：{e}"))?;
        if overwrite && source_path.exists() {
            if let Ok(meta) = fs::symlink_metadata(&active_path) {
                if meta.file_type().is_symlink() {
                    let _ = fs::remove_dir(&active_path).or_else(|_| fs::remove_file(&active_path));
                } else {
                    let _ = fs::remove_dir_all(&active_path);
                }
            }
            if staged_path.exists() {
                let _ = fs::remove_dir_all(&staged_path);
            }
            copy_dir_recursive(source_path, &active_path)?;
            return Ok(());
        }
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
    overwrite: bool,
) -> Result<(), String> {
    let cfg_dir = env_gemini_config_dir(env);
    let target_plugin_dir = cfg_dir.join("plugins").join(plugin_name);
    if !overwrite && target_plugin_dir.exists() {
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
    if overwrite && target_plugin_dir.exists() {
        let _ = fs::remove_dir_all(&target_plugin_dir);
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
        overwrite: req.overwrite,
        source_env_key: req.source_env_key.clone(),
    };
    batch_toggle_assets(config, manifest, running_map, &batch_req)
}

pub fn batch_toggle_assets(
    config: &AppConfig,
    manifest: &mut LibraryManifest,
    running_map: &HashMap<String, String>,
    req: &BatchToggleAssetsRequest,
) -> Result<AssetsMatrix, String> {
    batch_toggle_assets_with_source(config, manifest, running_map, req)
}

fn batch_toggle_assets_with_source(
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
        .ok_or_else(|| format!("未找到目标：{}", req.env_key))?;
    let source_env = req
        .source_env_key
        .as_deref()
        .and_then(|k| matrix.environments.iter().find(|e| e.key == k));
    let _leases = acquire_leases_for_distros([
        if env.kind == "wsl" {
            env.distro.clone()
        } else {
            String::new()
        },
        source_env
            .filter(|s| s.kind == "wsl")
            .map(|s| s.distro.clone())
            .unwrap_or_default(),
    ]);

    let overwrite = req.overwrite.unwrap_or(false);
    let cfg_dir = env_gemini_config_dir(env);
    let preferred_mcp_cfg = source_env.map(|s| env_gemini_config_dir(s).join("mcp_config.json"));
    let preferred_hooks_cfg = source_env.map(|s| env_gemini_config_dir(s).join("hooks.json"));

    let mut wsl_skill_ops: Vec<WslSkillBatchOp> = Vec::new();
    let mut plugin_updates: Vec<(String, bool)> = Vec::new();
    let mut mcp_updates: Vec<(String, bool, Option<Value>, bool)> = Vec::new();
    let mut hook_updates: Vec<(String, bool, Option<Value>, bool)> = Vec::new();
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
                let src_dir = find_skill_or_plugin_source_dir(row, source_env);
                if env.kind == "wsl" {
                    let src_wsl = if req.enabled {
                        windows_to_wsl_path(&src_dir.to_string_lossy())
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
                        overwrite,
                    });
                } else {
                    toggle_skill_in_windows_dir(&cfg_dir, &row.name, &src_dir, req.enabled, overwrite)?;
                }
            }
            AssetKind::Plugin => {
                if req.enabled {
                    let src_dir = find_skill_or_plugin_source_dir(row, source_env);
                    if row.origin != AssetOrigin::AutoSync || overwrite {
                        copy_plugin_into_target(
                            env,
                            &row.name,
                            &src_dir.to_string_lossy(),
                            overwrite,
                        )?;
                    }
                    if row.name == "agy-powertools" {
                        if let Some(w) = check_powertools_wsl_warning(env) {
                            warnings.push(w);
                        }
                    }
                }
                plugin_updates.push((row.name.clone(), req.enabled));
            }
            AssetKind::Mcp => {
                let source_entry = if req.enabled {
                    let found = find_mcp_entry_for_row(
                        row,
                        &matrix.environments,
                        preferred_mcp_cfg.as_deref(),
                    );
                    if let Some(ref entry) = found {
                        let meta = extract_mcp_metadata(entry);
                        if let Some(w) = check_mcp_cross_os_warning(env, &row.name, &meta) {
                            warnings.push(w);
                        }
                    } else if let Some(ref meta) = row.mcp_meta {
                        if let Some(w) = check_mcp_cross_os_warning(env, &row.name, meta) {
                            warnings.push(w);
                        }
                    }
                    found
                } else {
                    None
                };
                mcp_updates.push((row.name.clone(), req.enabled, source_entry, overwrite));
            }
            AssetKind::Rule => {
                if env.kind == "wsl" && req.enabled {
                    let linux_cfg_dir = format!("{}/.gemini/config", env.home_dir.trim_end_matches('/'));
                    wsl_ensure_dir(&env.distro, &linux_cfg_dir)?;
                }
                let src_file = if req.enabled {
                    find_rule_source_file(row, &matrix.environments, source_env)
                } else {
                    None
                };
                toggle_rule_in_dir(&cfg_dir, &row.name, src_file.as_deref(), req.enabled, overwrite)?;
            }
            AssetKind::Hook => {
                let source_entry = if req.enabled {
                    let found = find_hook_entry_for_row(
                        row,
                        &matrix.environments,
                        preferred_hooks_cfg.as_deref(),
                    );
                    if let Some(ref entry) = found {
                        let meta = extract_hook_metadata(entry);
                        if let Some(w) = check_hook_cross_os_warning(env, &row.name, &meta) {
                            warnings.push(w);
                        }
                    } else if let Some(ref meta) = row.hook_meta {
                        if let Some(w) = check_hook_cross_os_warning(env, &row.name, meta) {
                            warnings.push(w);
                        }
                    }
                    found
                } else {
                    None
                };
                hook_updates.push((row.name.clone(), req.enabled, source_entry, overwrite));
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

    if !mcp_updates.is_empty() {
        if env.kind == "wsl" {
            let linux_cfg_dir = format!("{}/.gemini/config", env.home_dir.trim_end_matches('/'));
            wsl_ensure_dir(&env.distro, &linux_cfg_dir)?;
        }
        update_mcp_servers_in_config(&cfg_dir.join("mcp_config.json"), &mcp_updates)?;
    }

    if !hook_updates.is_empty() {
        if env.kind == "wsl" {
            let linux_cfg_dir = format!("{}/.gemini/config", env.home_dir.trim_end_matches('/'));
            wsl_ensure_dir(&env.distro, &linux_cfg_dir)?;
        }
        update_hooks_in_config(&cfg_dir.join("hooks.json"), &hook_updates)?;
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

    let mode = req.mode.clone().unwrap_or(SyncMode::Merge);
    let overwrite_existing = req.overwrite_existing.unwrap_or(true);
    let kinds_filter: Option<&[AssetKind]> = req
        .kinds
        .as_deref()
        .filter(|list| !list.is_empty());

    let mut enable_symlink_ids = Vec::new();
    let mut enable_copy_new_ids = Vec::new();
    let mut enable_copy_overwrite_ids = Vec::new();
    let mut disable_ids = Vec::new();

    for row in &matrix.rows {
        if let Some(allowed) = kinds_filter {
            if !allowed.contains(&row.kind) {
                continue;
            }
        } else if let Some(ref kind_filter) = req.kind_filter {
            if row.kind != *kind_filter {
                continue;
            }
        }
        let Some(src_cell) = row.cells.get(&src_env.key) else {
            continue;
        };
        let dst_cell = row.cells.get(&dst_env.key);
        let dst_enabled = dst_cell.map(|c| c.enabled).unwrap_or(false);
        let dst_hash = dst_cell.map(|c| c.content_hash.as_str()).unwrap_or("");

        if src_cell.enabled {
            let content_diff = !src_cell.content_hash.is_empty()
                && !dst_hash.is_empty()
                && src_cell.content_hash != dst_hash;
            if dst_enabled && !(overwrite_existing && content_diff) {
                continue;
            }
            let mount_mode = if dst_env.kind == "wsl" && row.kind == AssetKind::Skill {
                config.default_wsl_mount_mode.clone()
            } else {
                MountMode::Copy
            };
            if mount_mode == MountMode::Symlink {
                enable_symlink_ids.push(row.id.clone());
            } else if overwrite_existing && content_diff {
                enable_copy_overwrite_ids.push(row.id.clone());
            } else {
                enable_copy_new_ids.push(row.id.clone());
            }
        } else if mode == SyncMode::Mirror && dst_enabled {
            disable_ids.push(row.id.clone());
        }
    }

    let mut warnings = Vec::new();
    for (ids, enabled, mount_mode, overwrite) in [
        (enable_symlink_ids, true, Some(MountMode::Symlink), false),
        (enable_copy_new_ids, true, Some(MountMode::Copy), false),
        (enable_copy_overwrite_ids, true, Some(MountMode::Copy), true),
        (disable_ids, false, None, false),
    ] {
        if ids.is_empty() {
            continue;
        }
        let res = batch_toggle_assets_with_source(
            config,
            manifest,
            running_map,
            &BatchToggleAssetsRequest {
                env_key: req.target_env_key.clone(),
                asset_ids: ids,
                enabled,
                mount_mode,
                overwrite: Some(overwrite),
                source_env_key: if enabled {
                    Some(req.source_env_key.clone())
                } else {
                    None
                },
            },
        )?;
        warnings.extend(res.warnings);
    }

    let mut final_matrix = build_assets_matrix(config, manifest, running_map);
    final_matrix.warnings = warnings;
    Ok(final_matrix)
}

fn ingest_single_row(
    config: &AppConfig,
    manifest: &mut LibraryManifest,
    matrix: &AssetsMatrix,
    row: &AssetMatrixRow,
    source_env: Option<&EnvTarget>,
) -> Result<(), String> {
    let dst = match row.kind {
        AssetKind::Mcp => {
            let pref = source_env.map(|s| env_gemini_config_dir(s).join("mcp_config.json"));
            let mut entry = find_mcp_entry_for_row(row, &matrix.environments, pref.as_deref())
                .ok_or_else(|| format!("未找到 MCP {} 的配置定义", row.name))?;
            if let Some(obj) = entry.as_object_mut() {
                obj.remove("disabled");
            }
            let out = PathBuf::from(&config.library_root)
                .join("mcp")
                .join(format!("{}.json", row.name));
            write_json_atomic(&out, &entry)?;
            out
        }
        AssetKind::Hook => {
            let pref = source_env.map(|s| env_gemini_config_dir(s).join("hooks.json"));
            let mut entry = find_hook_entry_for_row(row, &matrix.environments, pref.as_deref())
                .ok_or_else(|| format!("未找到 Hook {} 的配置定义", row.name))?;
            if let Some(obj) = entry.as_object_mut() {
                if obj.get("enabled").and_then(|v| v.as_bool()) == Some(false) {
                    obj.remove("enabled");
                }
            }
            let out = PathBuf::from(&config.library_root)
                .join("hooks")
                .join(format!("{}.json", row.name));
            write_json_atomic(&out, &entry)?;
            out
        }
        AssetKind::Rule => {
            let src = find_rule_source_file(row, &matrix.environments, source_env)
                .ok_or_else(|| format!("未找到规则 {} 的源文件", row.name))?;
            let raw = fs::read_to_string(&src)
                .map_err(|e| format!("读取规则源文件失败 ({}): {e}", src.display()))?;
            let clean = raw.trim_start_matches('\u{feff}');
            let out = rule_library_path(&config.library_root, &row.name);
            if let Some(parent) = out.parent() {
                fs::create_dir_all(parent).map_err(|e| format!("创建总库规则目录失败：{e}"))?;
            }
            fs::write(&out, clean.as_bytes())
                .map_err(|e| format!("写入总库规则失败 ({}): {e}", out.display()))?;
            out
        }
        AssetKind::Skill | AssetKind::Plugin => {
            let src = find_skill_or_plugin_source_dir(row, source_env);
            if !src.exists() {
                return Err(format!("源目录不存在：{}", src.display()));
            }
            let folder = if row.kind == AssetKind::Skill {
                "skills"
            } else {
                "plugins"
            };
            let out = PathBuf::from(&config.library_root)
                .join(folder)
                .join(&row.name);
            if out.exists() {
                let _ = fs::remove_dir_all(&out);
            }
            copy_dir_recursive(&src, &out)?;
            out
        }
    };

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
    Ok(())
}

pub fn ingest_asset_to_library(
    config: &AppConfig,
    manifest: &mut LibraryManifest,
    running_map: &HashMap<String, String>,
    asset_id: &str,
    source_env_key: Option<&str>,
) -> Result<AssetsMatrix, String> {
    let matrix = build_assets_matrix(config, manifest, running_map);
    let row = matrix
        .rows
        .iter()
        .find(|r| r.id == asset_id)
        .ok_or_else(|| format!("未找到资产：{asset_id}"))?;
    let source_env = source_env_key.and_then(|k| matrix.environments.iter().find(|e| e.key == k));
    ingest_single_row(config, manifest, &matrix, row, source_env)?;
    save_library_manifest(&config.library_root, manifest)?;
    Ok(build_assets_matrix(config, manifest, running_map))
}

pub fn ingest_all_external_to_library(
    config: &AppConfig,
    manifest: &mut LibraryManifest,
    running_map: &HashMap<String, String>,
) -> Result<AssetsMatrix, String> {
    let matrix = build_assets_matrix(config, manifest, running_map);
    let mut warnings = Vec::new();
    let mut changed = false;
    for row in matrix.rows.iter().filter(|r| r.origin == AssetOrigin::External) {
        match ingest_single_row(config, manifest, &matrix, row, None) {
            Ok(()) => changed = true,
            Err(e) => warnings.push(format!("{} 入库失败：{e}", row.name)),
        }
    }
    if changed {
        save_library_manifest(&config.library_root, manifest)?;
    }
    let mut next = build_assets_matrix(config, manifest, running_map);
    next.warnings = warnings;
    Ok(next)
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

        toggle_skill_in_windows_dir(&tmp, "demo", &skill, false, false).unwrap();
        assert!(!skill.exists());
        assert!(tmp.join(".skills-disabled").join("demo").join("SKILL.md").exists());

        toggle_skill_in_windows_dir(&tmp, "demo", &skill, true, false).unwrap();
        assert!(skill.join("SKILL.md").exists());

        let new_src = tmp.join("lib-demo");
        fs::create_dir_all(&new_src).unwrap();
        fs::write(new_src.join("SKILL.md"), "updated-v2").unwrap();
        toggle_skill_in_windows_dir(&tmp, "demo", &new_src, true, true).unwrap();
        assert_eq!(fs::read_to_string(skill.join("SKILL.md")).unwrap(), "updated-v2");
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

    #[test]
    fn updates_mcp_servers_non_destructively_and_preserves_unrelated_entries() {
        let tmp = std::env::temp_dir().join(format!("agy-mcp-cfg-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&tmp).unwrap();
        let path = tmp.join("mcp_config.json");
        fs::write(
            &path,
            r#"{
              "extraTop": 123,
              "mcpServers": {
                "remote": {
                  "url": "https://mcp.example.com/mcp",
                  "headers": { "Authorization": "Bearer secret-val" }
                },
                "keep": {
                  "command": "npx",
                  "args": ["-y", "demo"]
                }
              }
            }"#,
        )
        .unwrap();

        // Disable preserves url & headers
        update_mcp_servers_in_config(&path, &[("remote".into(), false, None, false)]).unwrap();
        let disabled_val: Value = serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(disabled_val["extraTop"], 123);
        assert_eq!(disabled_val["mcpServers"]["remote"]["disabled"], true);
        assert_eq!(
            disabled_val["mcpServers"]["remote"]["url"],
            "https://mcp.example.com/mcp"
        );
        assert_eq!(
            disabled_val["mcpServers"]["remote"]["headers"]["Authorization"],
            "Bearer secret-val"
        );
        assert!(disabled_val["mcpServers"]["keep"].get("disabled").is_none());

        // Re-enable removes disabled flag and inserts new server from source
        let added = serde_json::json!({
            "command": "node",
            "args": ["server.js"],
            "disabled": true
        });
        update_mcp_servers_in_config(
            &path,
            &[
                ("remote".into(), true, None, false),
                ("new-srv".into(), true, Some(added), false),
            ],
        )
        .unwrap();
        let after: Value = serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
        assert!(after["mcpServers"]["remote"].get("disabled").is_none());
        assert!(after["mcpServers"]["new-srv"].get("disabled").is_none());
        assert_eq!(after["mcpServers"]["new-srv"]["command"], "node");

        // overwrite=false preserves existing url; overwrite=true replaces it
        let updated_src = serde_json::json!({
            "url": "https://mcp-v2.example.com/mcp",
            "headers": { "Authorization": "Bearer v2" }
        });
        update_mcp_servers_in_config(
            &path,
            &[("remote".into(), true, Some(updated_src.clone()), false)],
        )
        .unwrap();
        let kept: Value = serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(kept["mcpServers"]["remote"]["url"], "https://mcp.example.com/mcp");

        update_mcp_servers_in_config(
            &path,
            &[("remote".into(), true, Some(updated_src), true)],
        )
        .unwrap();
        let replaced: Value = serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(replaced["mcpServers"]["remote"]["url"], "https://mcp-v2.example.com/mcp");
        assert_eq!(
            replaced["mcpServers"]["remote"]["headers"]["Authorization"],
            "Bearer v2"
        );
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn extracts_mcp_metadata_detects_os_paths_and_redacts_secrets() {
        let http = serde_json::json!({
            "serverUrl": "https://mcp.context7.com/mcp",
            "headers": { "X-Api-Key": "k", "Authorization": "Bearer abc" }
        });
        let http_meta = extract_mcp_metadata(&http);
        assert_eq!(http_meta.transport, "http");
        assert_eq!(http_meta.summary, "https://mcp.context7.com/mcp");
        assert_eq!(http_meta.header_keys, vec!["Authorization", "X-Api-Key"]);
        assert!(!http_meta.has_windows_path);
        assert!(!http_meta.has_posix_path);

        let win_stdio = serde_json::json!({
            "command": r"C:\Tools\mcp.cmd",
            "args": ["--api-key", "sk-12345", "TOKEN=abc"],
            "env": { "DB_READONLY": "true" }
        });
        let win_meta = extract_mcp_metadata(&win_stdio);
        assert_eq!(win_meta.transport, "stdio");
        assert!(win_meta.has_windows_path);
        assert!(!win_meta.has_posix_path);
        assert!(!win_meta.summary.contains("sk-12345"));
        assert!(!win_meta.summary.contains("abc"));
        assert!(win_meta.summary.contains("••••"));
        assert_eq!(win_meta.env_keys, vec!["DB_READONLY"]);

        let linux_stdio = serde_json::json!({
            "command": "/usr/local/bin/node",
            "args": ["/home/yua/server.js"]
        });
        let linux_meta = extract_mcp_metadata(&linux_stdio);
        assert!(linux_meta.has_posix_path);
        assert!(!linux_meta.has_windows_path);
    }

    #[test]
    fn copies_only_enabled_mcp_servers_for_new_instance() {
        let tmp = std::env::temp_dir().join(format!("agy-mcp-copy-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&tmp).unwrap();
        let src = tmp.join("src_mcp.json");
        let dst = tmp.join("dst_mcp.json");

        fs::write(
            &src,
            r#"{
              "mcpServers": {
                "enabled_a": { "url": "https://a.example/mcp" },
                "disabled_b": { "url": "https://b.example/mcp", "disabled": true },
                "existing_c": { "url": "https://c-src.example/mcp" }
              }
            }"#,
        )
        .unwrap();
        fs::write(
            &dst,
            r#"{
              "mcpServers": {
                "existing_c": { "url": "https://c-dst.example/mcp" }
              }
            }"#,
        )
        .unwrap();

        let copied = copy_enabled_mcp_servers(&src, &dst).unwrap();
        assert_eq!(copied, 1);
        let out: Value = serde_json::from_str(&fs::read_to_string(&dst).unwrap()).unwrap();
        assert_eq!(out["mcpServers"]["enabled_a"]["url"], "https://a.example/mcp");
        assert!(out["mcpServers"].get("disabled_b").is_none());
        assert_eq!(out["mcpServers"]["existing_c"]["url"], "https://c-dst.example/mcp");
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn toggles_global_rules_non_destructively_and_overwrites() {
        let tmp = std::env::temp_dir().join(format!("agy-rule-cfg-{}", uuid::Uuid::new_v4()));
        let cfg = tmp.join("cfg");
        fs::create_dir_all(&cfg).unwrap();
        let rule_path = cfg.join("GEMINI.md");
        fs::write(&rule_path, "# 始终用中文回复\n保持简洁。").unwrap();

        let (meta, hash_v1) = extract_rule_metadata("GEMINI.md", &rule_path);
        assert_eq!(meta.scope, "root");
        assert!(meta.preview.contains("始终用中文回复"));

        toggle_rule_in_dir(&cfg, "GEMINI.md", None, false, false).unwrap();
        assert!(!rule_path.exists());
        assert!(cfg.join(".rules-disabled").join("GEMINI.md").exists());

        toggle_rule_in_dir(&cfg, "GEMINI.md", None, true, false).unwrap();
        assert!(rule_path.exists());

        let src_v2 = tmp.join("GEMINI-v2.md");
        fs::write(&src_v2, "# Always reply in Chinese\nVersion 2").unwrap();
        toggle_rule_in_dir(&cfg, "GEMINI.md", Some(&src_v2), true, true).unwrap();
        let (_, hash_v2) = extract_rule_metadata("GEMINI.md", &rule_path);
        assert_ne!(hash_v1, hash_v2);
        assert!(fs::read_to_string(&rule_path).unwrap().contains("Version 2"));

        assert!(is_safe_rule_name("rules/rust-style.md"));
        assert!(!is_safe_rule_name("../evil.md"));
        assert!(!is_safe_rule_name("rules/a/b.md"));
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn updates_hooks_non_destructively_and_detects_cross_os() {
        let tmp = std::env::temp_dir().join(format!("agy-hook-cfg-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&tmp).unwrap();
        let hooks_path = tmp.join("hooks.json");
        fs::write(
            &hooks_path,
            r#"{
              "lint-check": {
                "PostToolUse": [
                  { "matcher": "run_command", "hooks": [{ "type": "command", "command": "./scripts/lint.sh --token secret99" }] }
                ]
              }
            }"#,
        )
        .unwrap();

        let map = read_hooks_map(&hooks_path);
        let meta = extract_hook_metadata(&map["lint-check"]);
        assert_eq!(meta.events, vec!["PostToolUse"]);
        assert!(meta.has_posix_path);
        assert!(!meta.has_windows_path);
        assert!(!meta.summary.contains("secret99"));
        assert!(meta.summary.contains("••••"));

        let win_env = EnvTarget {
            key: "windows".into(),
            label: "Windows".into(),
            kind: "windows".into(),
            target_type: "environment".into(),
            instance_id: None,
            distro: String::new(),
            home_dir: String::new(),
            isolated: false,
            running: false,
            config_dir_key: "win".into(),
            shared_with: Vec::new(),
            config_path: String::new(),
        };
        assert!(check_hook_cross_os_warning(&win_env, "lint-check", &meta).is_some());

        update_hooks_in_config(&hooks_path, &[("lint-check".into(), false, None, false)]).unwrap();
        let disabled: Value = serde_json::from_str(&fs::read_to_string(&hooks_path).unwrap()).unwrap();
        assert_eq!(disabled["lint-check"]["enabled"], false);

        update_hooks_in_config(&hooks_path, &[("lint-check".into(), true, None, false)]).unwrap();
        let restored: Value = serde_json::from_str(&fs::read_to_string(&hooks_path).unwrap()).unwrap();
        assert!(restored["lint-check"].get("enabled").is_none());

        let v2 = serde_json::json!({
            "Stop": [{ "command": "echo done" }]
        });
        update_hooks_in_config(&hooks_path, &[("lint-check".into(), true, Some(v2), true)]).unwrap();
        let updated: Value = serde_json::from_str(&fs::read_to_string(&hooks_path).unwrap()).unwrap();
        assert_eq!(updated["lint-check"]["Stop"][0]["command"], "echo done");
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn inspects_plugin_bundle_counts() {
        let tmp = std::env::temp_dir().join(format!("agy-plugin-bundle-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(tmp.join("skills").join("s1")).unwrap();
        fs::create_dir_all(tmp.join("skills").join("s2")).unwrap();
        fs::create_dir_all(tmp.join("rules")).unwrap();
        fs::write(tmp.join("rules").join("AGENTS.md"), "# rules").unwrap();
        fs::write(
            tmp.join("mcp_config.json"),
            r#"{"mcpServers":{"m1":{"url":"https://x.example/mcp"}}}"#,
        )
        .unwrap();
        fs::write(
            tmp.join("hooks.json"),
            r#"{"h1":{"Stop":[{"command":"echo ok"}]}}"#,
        )
        .unwrap();

        let meta = inspect_plugin_bundle(&tmp);
        assert_eq!(meta.skill_count, 2);
        assert_eq!(meta.rule_count, 1);
        assert_eq!(meta.mcp_count, 1);
        assert_eq!(meta.hook_count, 1);
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn sync_target_merge_preserves_target_only_and_mirror_disables_it() {
        let tmp = std::env::temp_dir().join(format!("agy-sync-mode-{}", uuid::Uuid::new_v4()));
        let src_home = tmp.join("src-home");
        let dst_home = tmp.join("dst-home");
        let lib_root = tmp.join("library");
        let src_cfg = src_home.join(".gemini").join("config");
        let dst_cfg = dst_home.join(".gemini").join("config");
        fs::create_dir_all(&src_cfg).unwrap();
        fs::create_dir_all(&dst_cfg).unwrap();
        fs::create_dir_all(&lib_root).unwrap();

        fs::write(src_cfg.join("GEMINI.md"), "# Src Rule V2").unwrap();
        fs::write(dst_cfg.join("GEMINI.md"), "# Dst Rule V1").unwrap();
        fs::write(
            src_cfg.join("mcp_config.json"),
            r#"{"mcpServers":{"shared":{"url":"https://v2.example/mcp"}}}"#,
        )
        .unwrap();
        fs::write(
            dst_cfg.join("mcp_config.json"),
            r#"{"mcpServers":{"shared":{"url":"https://v1.example/mcp"},"only-dst":{"url":"https://dst.example/mcp"}}}"#,
        )
        .unwrap();

        let make_inst = |id: &str, name: &str, home: &Path| InstanceProfile {
            id: id.into(),
            name: name.into(),
            user_data_dir: tmp.join(format!("ud-{id}")).to_string_lossy().to_string(),
            env_policy: EnvPolicy::Locked,
            preferred_distro: String::new(),
            last_seen_distro: String::new(),
            isolate_home: true,
            isolate_user_profile: false,
            isolate_config: true,
            isolate_conversations: true,
            home_dir: home.to_string_lossy().to_string(),
            wsl_home_dir: String::new(),
            icon_mode: crate::models::IconMode::Auto,
            icon_path: String::new(),
            proxy: crate::models::InstanceProxyConfig::default(),
            created_at: String::new(),
        };

        let cfg = AppConfig {
            schema_version: 1,
            antigravity_exe: String::new(),
            profiles_root: tmp.to_string_lossy().to_string(),
            library_root: lib_root.to_string_lossy().to_string(),
            default_wsl_mount_mode: MountMode::Copy,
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
                make_inst("src1", "Src", &src_home),
                make_inst("dst1", "Dst", &dst_home),
            ],
        };
        let mut manifest = LibraryManifest::default();
        let running = HashMap::new();

        // Merge: overwrites changed GEMINI.md and shared MCP, preserves only-dst MCP
        let _ = sync_target_assets(
            &cfg,
            &mut manifest,
            &running,
            &SyncTargetAssetsRequest {
                source_env_key: "inst:src1".into(),
                target_env_key: "inst:dst1".into(),
                kind_filter: None,
                kinds: Some(vec![AssetKind::Rule, AssetKind::Mcp]),
                mode: Some(SyncMode::Merge),
                overwrite_existing: Some(true),
            },
        )
        .unwrap();

        assert_eq!(
            fs::read_to_string(dst_cfg.join("GEMINI.md")).unwrap(),
            "# Src Rule V2"
        );
        let dst_mcp_after_merge: Value =
            serde_json::from_str(&fs::read_to_string(dst_cfg.join("mcp_config.json")).unwrap())
                .unwrap();
        assert_eq!(
            dst_mcp_after_merge["mcpServers"]["shared"]["url"],
            "https://v2.example/mcp"
        );
        assert!(dst_mcp_after_merge["mcpServers"]["only-dst"]
            .get("disabled")
            .is_none());

        // Mirror: disables only-dst MCP non-destructively
        let _ = sync_target_assets(
            &cfg,
            &mut manifest,
            &running,
            &SyncTargetAssetsRequest {
                source_env_key: "inst:src1".into(),
                target_env_key: "inst:dst1".into(),
                kind_filter: None,
                kinds: Some(vec![AssetKind::Mcp]),
                mode: Some(SyncMode::Mirror),
                overwrite_existing: Some(true),
            },
        )
        .unwrap();

        let dst_mcp_after_mirror: Value =
            serde_json::from_str(&fs::read_to_string(dst_cfg.join("mcp_config.json")).unwrap())
                .unwrap();
        assert_eq!(
            dst_mcp_after_mirror["mcpServers"]["only-dst"]["disabled"],
            true
        );
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn computes_guard_health_and_honors_dismissed_instances() {
        let make_env = |key: &str, label: &str, kind: &str, target_type: &str, inst_id: Option<&str>, distro: &str| EnvTarget {
            key: key.into(),
            label: label.into(),
            kind: kind.into(),
            target_type: target_type.into(),
            instance_id: inst_id.map(|s| s.to_string()),
            distro: distro.into(),
            home_dir: String::new(),
            isolated: false,
            running: false,
            config_dir_key: key.into(),
            shared_with: Vec::new(),
            config_path: String::new(),
        };
        let cell = |enabled: bool| AssetCellState {
            enabled,
            present: enabled,
            disabled_staged: false,
            mount_mode: MountMode::Copy,
            is_symlink: false,
            symlink_target: String::new(),
            managed_by_external: false,
            blocked_reason: None,
            content_hash: String::new(),
        };
        let mut del_cells = HashMap::new();
        del_cells.insert("inst:win1".to_string(), cell(true));
        del_cells.insert("inst:arch1".to_string(), cell(false));
        del_cells.insert("inst:ub1".to_string(), cell(true));

        let matrix = AssetsMatrix {
            environments: vec![
                make_env("inst:win1", "Win", "windows", "instance", Some("win1"), ""),
                make_env("inst:arch1", "arch", "wsl", "instance", Some("arch1"), "archlinux"),
                make_env("inst:ub1", "ubuntu", "wsl", "instance", Some("ub1"), "Ubuntu"),
            ],
            rows: vec![AssetMatrixRow {
                id: "plugin:agy-powertools-mods-delete-guard".into(),
                kind: AssetKind::Plugin,
                name: "agy-powertools-mods-delete-guard".into(),
                origin: AssetOrigin::External,
                version: "1.0.5".into(),
                source_path: String::new(),
                windows_only: false,
                mcp_meta: None,
                rule_meta: None,
                hook_meta: None,
                plugin_meta: None,
                cells: del_cells,
            }],
            warnings: Vec::new(),
            guard_health: None,
        };

        let mut cfg = AppConfig {
            schema_version: 1,
            antigravity_exe: String::new(),
            profiles_root: String::new(),
            library_root: String::new(),
            default_wsl_mount_mode: MountMode::Symlink,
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

        let report = compute_guard_health(&cfg, &matrix);
        assert_eq!(report.windows_enabled_guards, vec!["agy-powertools-mods-delete-guard"]);
        assert_eq!(report.items.len(), 1);
        assert_eq!(report.items[0].instance_id, "arch1");

        cfg.dismissed_guard_warnings.push("arch1".into());
        let dismissed = compute_guard_health(&cfg, &matrix);
        assert!(dismissed.items.is_empty());
    }
}
