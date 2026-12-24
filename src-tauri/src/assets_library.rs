use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

use serde_json::{Map, Value};

use crate::config_io::{copy_dir_recursive, save_library_manifest, write_json_atomic};
use crate::models::{
    AppConfig, AssetCellState, AssetKind, AssetMatrixRow, AssetOrigin, AssetsMatrix, EnvBinding,
    EnvTarget, LibraryItem, LibraryManifest, MountMode, ToggleAssetRequest,
};
use crate::wsl::{
    list_wsl_distros, resolve_wsl_home, windows_to_wsl_path, wsl_copy_dir, wsl_create_symlink,
    wsl_inspect_dir_entry, wsl_inspect_skills_dir, wsl_move_path, wsl_to_unc_path, wsl_unlink,
};

pub fn default_windows_home() -> String {
    dirs::home_dir()
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_default()
}

pub fn discover_environments(config: &AppConfig) -> Vec<EnvTarget> {
    let mut envs = Vec::new();
    let win_home = default_windows_home();
    if !win_home.is_empty() {
        envs.push(EnvTarget {
            key: "windows".to_string(),
            label: "Windows".to_string(),
            kind: "windows".to_string(),
            distro: String::new(),
            home_dir: win_home,
        });
    }

    let (distros, _) = list_wsl_distros();
    for distro in distros {
        let home = resolve_wsl_home(&distro).unwrap_or_else(|_| "/root".to_string());
        envs.push(EnvTarget {
            key: format!("wsl:{distro}"),
            label: distro.clone(),
            kind: "wsl".to_string(),
            distro,
            home_dir: home,
        });
    }

    for inst in &config.instances {
        if inst.isolate_home && !inst.home_dir.trim().is_empty() {
            envs.push(EnvTarget {
                key: format!("instance:{}", inst.id),
                label: inst.name.clone(),
                kind: "isolated-home".to_string(),
                distro: String::new(),
                home_dir: inst.home_dir.clone(),
            });
        }
    }

    envs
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

/// Updates only `plugins.<name>.enabled` in target config.json, preserving all unrelated keys.
pub fn update_plugin_enabled_in_config(
    config_json_path: &Path,
    plugin_name: &str,
    enabled: bool,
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
    let plugins_val = root_obj
        .entry("plugins".to_string())
        .or_insert_with(|| Value::Object(Map::new()));
    if !plugins_val.is_object() {
        *plugins_val = Value::Object(Map::new());
    }
    let plugins_obj = plugins_val.as_object_mut().unwrap();
    let entry_val = plugins_obj
        .entry(plugin_name.to_string())
        .or_insert_with(|| Value::Object(Map::new()));
    if !entry_val.is_object() {
        *entry_val = Value::Object(Map::new());
    }
    entry_val
        .as_object_mut()
        .unwrap()
        .insert("enabled".to_string(), Value::Bool(enabled));

    write_json_atomic(config_json_path, &root)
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

pub fn build_assets_matrix(config: &AppConfig, manifest: &LibraryManifest) -> AssetsMatrix {
    let environments = discover_environments(config);
    let mut rows_map: BTreeMap<String, AssetMatrixRow> = BTreeMap::new();

    // 1. Seed rows from library manifest
    for item in &manifest.items {
        let windows_only = item.kind == AssetKind::Plugin && item.name == "agy-powertools";
        rows_map.insert(
            item.id.clone(),
            AssetMatrixRow {
                id: item.id.clone(),
                kind: item.kind.clone(),
                name: item.name.clone(),
                origin: item.origin.clone(),
                version: item.version.clone(),
                source_path: item.source_path.clone(),
                windows_only,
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
                    version: if kind == AssetKind::Plugin { read_plugin_version(&path) } else { String::new() },
                    windows_only: kind == AssetKind::Plugin && name == "agy-powertools",
                    name,
                    origin: AssetOrigin::Library,
                    source_path: path.to_string_lossy().to_string(),
                    cells: HashMap::new(),
                });
            }
        }
    }

    // 3. Inspect every target environment non-invasively
    for env in &environments {
        let cfg_dir = env_gemini_config_dir(env);
        let skills_dir = cfg_dir.join("skills");
        let disabled_dir = cfg_dir.join(".skills-disabled");
        let plugins_dir = cfg_dir.join("plugins");
        let enabled_map = read_plugin_enabled_map(&cfg_dir.join("config.json"));
        let auto_synced = read_auto_synced_plugins(&cfg_dir.join("remote_plugin_sync_state.json"));

        // Scan active skills (batch-inspect WSL symlinks in one shell call per distro)
        let wsl_skill_links = if env.kind == "wsl" {
            let linux_skills = format!("{}/.gemini/config/skills", env.home_dir.trim_end_matches('/'));
            Some(wsl_inspect_skills_dir(&env.distro, &linux_skills))
        } else {
            None
        };
        if let Ok(entries) = fs::read_dir(&skills_dir) {
            for entry in entries.flatten() {
                let name = entry.file_name().to_string_lossy().to_string();
                let path = entry.path();
                let id = format!("skill:{name}");
                let (is_link, target) = if let Some(ref link_map) = wsl_skill_links {
                    link_map.get(&name).cloned().unwrap_or((false, String::new()))
                } else {
                    is_windows_symlink(&path)
                };
                let managed_by_external = !rows_map
                    .get(&id)
                    .map(|r| r.origin == AssetOrigin::Library)
                    .unwrap_or(false);

                let row = rows_map.entry(id.clone()).or_insert_with(|| AssetMatrixRow {
                    id,
                    kind: AssetKind::Skill,
                    name: name.clone(),
                    origin: AssetOrigin::External,
                    version: String::new(),
                    source_path: path.to_string_lossy().to_string(),
                    windows_only: false,
                    cells: HashMap::new(),
                });

                let mount_mode = if is_link {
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
                        is_symlink: is_link,
                        symlink_target: target,
                        managed_by_external,
                        blocked_reason: None,
                    },
                );
            }
        }

        // Scan staged disabled skills (.skills-disabled)
        if let Ok(entries) = fs::read_dir(&disabled_dir) {
            for entry in entries.flatten() {
                let name = entry.file_name().to_string_lossy().to_string();
                let id = format!("skill:{name}");
                let row = rows_map.entry(id.clone()).or_insert_with(|| AssetMatrixRow {
                    id,
                    kind: AssetKind::Skill,
                    name: name.clone(),
                    origin: AssetOrigin::External,
                    version: String::new(),
                    source_path: entry.path().to_string_lossy().to_string(),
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
        }

        // Scan plugins
        if let Ok(entries) = fs::read_dir(&plugins_dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                if !path.is_dir() {
                    continue;
                }
                let name = entry.file_name().to_string_lossy().to_string();
                let id = format!("plugin:{name}");
                let is_auto = auto_synced.contains(&name);
                let version = read_plugin_version(&path);
                let enabled = *enabled_map.get(&name).unwrap_or(&true);
                let row = rows_map.entry(id.clone()).or_insert_with(|| AssetMatrixRow {
                    id,
                    kind: AssetKind::Plugin,
                    name: name.clone(),
                    origin: if is_auto {
                        AssetOrigin::AutoSync
                    } else {
                        AssetOrigin::External
                    },
                    version: version.clone(),
                    source_path: path.to_string_lossy().to_string(),
                    windows_only: name == "agy-powertools",
                    cells: HashMap::new(),
                });
                if row.version.is_empty() && !version.is_empty() {
                    row.version = version;
                }
                row.cells.insert(
                    env.key.clone(),
                    AssetCellState {
                        enabled,
                        present: true,
                        disabled_staged: false,
                        mount_mode: MountMode::Copy,
                        is_symlink: false,
                        symlink_target: String::new(),
                        managed_by_external: row.origin == AssetOrigin::External,
                        blocked_reason: if row.windows_only && env.kind == "wsl" {
                            Some("仅作用于 Windows Electron 窗口".to_string())
                        } else {
                            None
                        },
                    },
                );
            }
        }
    }

    // 4. Fill missing cells with defaults and apply manifest binding preferences
    let binding_lookup: HashMap<&str, &HashMap<String, EnvBinding>> = manifest
        .items
        .iter()
        .map(|i| (i.id.as_str(), &i.env_bindings))
        .collect();

    for row in rows_map.values_mut() {
        for env in &environments {
            let blocked_reason = if row.windows_only && env.kind == "wsl" {
                Some("仅作用于 Windows Electron 窗口".to_string())
            } else {
                None
            };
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
            let cell = row.cells.entry(env.key.clone()).or_insert(AssetCellState {
                enabled: false,
                present: false,
                disabled_staged: false,
                mount_mode: preferred_mode,
                is_symlink: false,
                symlink_target: String::new(),
                managed_by_external: row.origin == AssetOrigin::External,
                blocked_reason: blocked_reason.clone(),
            });
            if blocked_reason.is_some() {
                cell.blocked_reason = blocked_reason;
            }
        }
    }

    AssetsMatrix {
        environments,
        rows: rows_map.into_values().collect(),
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

pub fn toggle_asset_env(
    config: &AppConfig,
    manifest: &mut LibraryManifest,
    req: &ToggleAssetRequest,
) -> Result<AssetsMatrix, String> {
    let matrix = build_assets_matrix(config, manifest);
    let row = matrix
        .rows
        .iter()
        .find(|r| r.id == req.asset_id)
        .ok_or_else(|| format!("未找到资产：{}", req.asset_id))?;
    let env = matrix
        .environments
        .iter()
        .find(|e| e.key == req.env_key)
        .ok_or_else(|| format!("未找到目标环境：{}", req.env_key))?;

    if row.windows_only && env.kind == "wsl" && req.enabled {
        return Err(format!("{} 仅作用于 Windows Electron 窗口，不支持在 WSL 启用", row.name));
    }

    let mode = req
        .mount_mode
        .clone()
        .unwrap_or_else(|| {
            if env.kind == "wsl" && row.kind == AssetKind::Skill {
                config.default_wsl_mount_mode.clone()
            } else {
                MountMode::Copy
            }
        });

    let cfg_dir = env_gemini_config_dir(env);
    let source_path = PathBuf::from(&row.source_path);

    match row.kind {
        AssetKind::Skill => {
            if env.kind == "wsl" {
                let linux_skills = format!("{}/.gemini/config/skills", env.home_dir.trim_end_matches('/'));
                let linux_disabled = format!("{}/.gemini/config/.skills-disabled", env.home_dir.trim_end_matches('/'));
                let active_linux = format!("{linux_skills}/{}", row.name);
                let staged_linux = format!("{linux_disabled}/{}", row.name);

                if req.enabled {
                    let (exists, is_link, _) = wsl_inspect_dir_entry(&env.distro, &active_linux)?;
                    if exists && ((mode == MountMode::Symlink) == is_link) {
                        // Already matches requested state
                    } else if mode == MountMode::Symlink {
                        let win_src = windows_to_wsl_path(&row.source_path)
                            .ok_or_else(|| "无法将源路径转换为 WSL /mnt/ 路径".to_string())?;
                        wsl_create_symlink(&env.distro, &win_src, &active_linux)?;
                    } else {
                        let (has_staged, _, _) = wsl_inspect_dir_entry(&env.distro, &staged_linux)?;
                        if has_staged {
                            wsl_move_path(&env.distro, &staged_linux, &active_linux)?;
                        } else {
                            let win_src = windows_to_wsl_path(&row.source_path)
                                .ok_or_else(|| "无法将源路径转换为 WSL /mnt/ 路径".to_string())?;
                            wsl_copy_dir(&env.distro, &win_src, &active_linux)?;
                        }
                    }
                } else {
                    let (exists, is_link, _) = wsl_inspect_dir_entry(&env.distro, &active_linux)?;
                    if exists {
                        if is_link {
                            wsl_unlink(&env.distro, &active_linux)?;
                        } else {
                            wsl_move_path(&env.distro, &active_linux, &staged_linux)?;
                        }
                    }
                }
            } else {
                toggle_skill_in_windows_dir(&cfg_dir, &row.name, &source_path, req.enabled)?;
            }
        }
        AssetKind::Plugin => {
            let target_plugin_dir = cfg_dir.join("plugins").join(&row.name);
            if req.enabled && row.origin != AssetOrigin::AutoSync && !target_plugin_dir.exists() {
                if source_path.exists() {
                    copy_dir_recursive(&source_path, &target_plugin_dir)?;
                }
            }
            update_plugin_enabled_in_config(&cfg_dir.join("config.json"), &row.name, req.enabled)?;
        }
    }

    // Persist preference in library manifest
    if let Some(item) = manifest.items.iter_mut().find(|i| i.id == row.id) {
        item.env_bindings.insert(
            env.key.clone(),
            EnvBinding {
                enabled: req.enabled,
                mount_mode: mode,
            },
        );
    } else {
        let mut bindings = HashMap::new();
        bindings.insert(
            env.key.clone(),
            EnvBinding {
                enabled: req.enabled,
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
    save_library_manifest(&config.library_root, manifest)?;

    Ok(build_assets_matrix(config, manifest))
}

pub fn ingest_asset_to_library(
    config: &AppConfig,
    manifest: &mut LibraryManifest,
    asset_id: &str,
) -> Result<AssetsMatrix, String> {
    let matrix = build_assets_matrix(config, manifest);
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

    Ok(build_assets_matrix(config, manifest))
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
        let raw = fs::read_to_string(&cfg_path).unwrap();
        let val: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(val["theme"], "dark");
        assert_eq!(val["plugins"]["other"]["custom"], 42);
        assert_eq!(val["plugins"]["github"]["enabled"], false);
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
}
