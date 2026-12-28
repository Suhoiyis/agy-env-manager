use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use chrono::Local;
use serde::Serialize;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

use crate::models::{
    AppConfig, BundleResult, CloseBehavior, ExportBundleData, GlobalInstancePrefs, InstanceProfile,
    LanguagePref, LibraryManifest, MountMode,
};
use crate::wsl::{normalize_linux_path, normalize_win_path};

pub fn app_data_root() -> PathBuf {
    let base = dirs::config_dir().unwrap_or_else(|| PathBuf::from("."));
    base.join("AgyEnvManager")
}

pub fn config_file_path() -> PathBuf {
    app_data_root().join("app_config.json")
}

pub fn default_antigravity_exe() -> String {
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        let p = PathBuf::from(local)
            .join("Programs")
            .join("antigravity")
            .join("Antigravity.exe");
        return p.to_string_lossy().to_string();
    }
    r"C:\Users\Default\AppData\Local\Programs\antigravity\Antigravity.exe".to_string()
}

pub fn default_library_root() -> String {
    app_data_root().join("library").to_string_lossy().to_string()
}

pub fn default_app_config() -> AppConfig {
    AppConfig {
        schema_version: 1,
        antigravity_exe: default_antigravity_exe(),
        profiles_root: r"D:\AGY-Profiles".to_string(),
        library_root: default_library_root(),
        default_wsl_mount_mode: MountMode::Symlink,
        poll_interval_seconds: 3,
        default_isolate_config: true,
        default_isolate_conversations: true,
        default_isolate_user_profile: true,
        global_instance_prefs: GlobalInstancePrefs::default(),
        separate_taskbar_icons: true,
        close_behavior: CloseBehavior::Ask,
        language: LanguagePref::System,
        dismissed_guard_warnings: Vec::new(),
        proxy: crate::models::ProxyConfig::default(),
        instances: Vec::new(),
    }
}

pub fn manifest_file_path(library_root: &str) -> PathBuf {
    PathBuf::from(library_root).join("library_manifest.json")
}

/// Atomic UTF-8 without BOM JSON write.
pub fn write_json_atomic<T: Serialize>(path: &Path, value: &T) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建目录失败 ({}): {e}", parent.display()))?;
    }
    let json = serde_json::to_string_pretty(value)
        .map_err(|e| format!("序列化 JSON 失败：{e}"))?;
    let tmp = path.with_extension("json.tmp");
    {
        let mut f = File::create(&tmp).map_err(|e| format!("写入临时文件失败 ({}): {e}", tmp.display()))?;
        f.write_all(json.as_bytes())
            .map_err(|e| format!("写入数据失败 ({}): {e}", tmp.display()))?;
        let _ = f.sync_all();
    }
    if path.exists() {
        if let Err(_) = fs::rename(&tmp, path) {
            fs::remove_file(path)
                .map_err(|e| format!("替换目标文件失败 ({}): {e}", path.display()))?;
            fs::rename(&tmp, path)
                .map_err(|e| format!("重命名临时文件失败 ({}): {e}", path.display()))?;
        }
    } else {
        fs::rename(&tmp, path)
            .map_err(|e| format!("提交配置文件失败 ({}): {e}", path.display()))?;
    }
    Ok(())
}

pub fn load_app_config() -> AppConfig {
    let path = config_file_path();
    if let Ok(raw) = fs::read_to_string(&path) {
        let cleaned = raw.trim_start_matches('\u{feff}');
        if let Ok(cfg) = serde_json::from_str::<AppConfig>(cleaned) {
            return cfg;
        }
    }
    default_app_config()
}

pub fn save_app_config(cfg: &AppConfig) -> Result<(), String> {
    write_json_atomic(&config_file_path(), cfg)
}

pub fn load_library_manifest(library_root: &str) -> LibraryManifest {
    let path = manifest_file_path(library_root);
    if let Ok(raw) = fs::read_to_string(&path) {
        let cleaned = raw.trim_start_matches('\u{feff}');
        if let Ok(m) = serde_json::from_str::<LibraryManifest>(cleaned) {
            return m;
        }
    }
    LibraryManifest::default()
}

pub fn save_library_manifest(library_root: &str, manifest: &LibraryManifest) -> Result<(), String> {
    write_json_atomic(&manifest_file_path(library_root), manifest)
}

pub fn validate_instance_conflicts(
    instances: &[InstanceProfile],
    candidate: &InstanceProfile,
    ignore_id: Option<&str>,
    system_home: &str,
) -> Result<(), String> {
    let cand_ud = normalize_win_path(&candidate.user_data_dir);
    if cand_ud.is_empty() {
        return Err("User Data 目录不能为空".to_string());
    }
    let is_wsl = !candidate.preferred_distro.trim().is_empty();
    let needs_isolated_dir =
        candidate.isolate_home && (candidate.isolate_config || candidate.isolate_conversations);
    let cand_win_home = if needs_isolated_dir && !is_wsl {
        normalize_win_path(&candidate.home_dir)
    } else {
        String::new()
    };
    let cand_wsl_home = if needs_isolated_dir && is_wsl && !candidate.wsl_home_dir.trim().is_empty() {
        let normalized = normalize_linux_path(&candidate.wsl_home_dir);
        if !normalized.starts_with('/') || normalized == "/" || normalized == "/root" {
            return Err("WSL 隔离目录必须是合法的 Linux 绝对路径，且不能为 / 或 /root".to_string());
        }
        normalized
    } else {
        String::new()
    };

    if needs_isolated_dir && !is_wsl {
        if cand_win_home.is_empty() {
            return Err("已开启独立 HOME，请填写 Windows 隔离 Home 目录".to_string());
        }
        if !system_home.is_empty() && cand_win_home == normalize_win_path(system_home) {
            return Err("隔离 Home 目录不能设置为系统默认用户目录".to_string());
        }
    }

    for existing in instances {
        if let Some(id) = ignore_id {
            if existing.id == id {
                continue;
            }
        }
        if normalize_win_path(&existing.user_data_dir) == cand_ud {
            return Err(format!("User Data 目录与现有实例 \"{}\" 冲突", existing.name));
        }
        let existing_needs_dir =
            existing.isolate_home && (existing.isolate_config || existing.isolate_conversations);
        if !cand_win_home.is_empty()
            && existing_needs_dir
            && existing.preferred_distro.trim().is_empty()
            && normalize_win_path(&existing.home_dir) == cand_win_home
        {
            return Err(format!("隔离 Home 目录与现有实例 \"{}\" 冲突", existing.name));
        }
        if !cand_wsl_home.is_empty()
            && existing_needs_dir
            && existing
                .preferred_distro
                .eq_ignore_ascii_case(candidate.preferred_distro.trim())
            && !existing.wsl_home_dir.trim().is_empty()
            && normalize_linux_path(&existing.wsl_home_dir) == cand_wsl_home
        {
            return Err(format!(
                "WSL 隔离目录与同发行版实例 \"{}\" 冲突",
                existing.name
            ));
        }
    }
    Ok(())
}

pub fn is_safe_archive_path(entry_name: &str) -> bool {
    let path = Path::new(entry_name);
    if path.is_absolute() {
        return false;
    }
    for comp in path.components() {
        match comp {
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => return false,
            _ => {}
        }
    }
    true
}

pub fn copy_dir_recursive(src: &Path, dst: &Path) -> Result<(), String> {
    fs::create_dir_all(dst).map_err(|e| format!("创建目录失败 ({}): {e}", dst.display()))?;
    for entry in fs::read_dir(src).map_err(|e| format!("读取目录失败 ({}): {e}", src.display()))? {
        let entry = entry.map_err(|e| format!("读取目录项失败：{e}"))?;
        let src_path = entry.path();
        let dst_path = dst.join(entry.file_name());
        let meta = fs::symlink_metadata(&src_path)
            .map_err(|e| format!("读取文件属性失败 ({}): {e}", src_path.display()))?;
        if meta.file_type().is_dir() {
            copy_dir_recursive(&src_path, &dst_path)?;
        } else if meta.file_type().is_file() {
            fs::copy(&src_path, &dst_path)
                .map_err(|e| format!("复制文件失败 ({}): {e}", src_path.display()))?;
        }
    }
    Ok(())
}

fn add_dir_to_zip<W: Write + std::io::Seek>(
    zip: &mut ZipWriter<W>,
    base_dir: &Path,
    current_dir: &Path,
    prefix: &str,
    options: SimpleFileOptions,
) -> Result<(), String> {
    if !current_dir.exists() {
        return Ok(());
    }
    for entry in fs::read_dir(current_dir).map_err(|e| format!("读取目录失败：{e}"))? {
        let entry = entry.map_err(|e| format!("读取目录项失败：{e}"))?;
        let path = entry.path();
        let rel = path
            .strip_prefix(base_dir)
            .map_err(|e| format!("计算相对路径失败：{e}"))?
            .to_string_lossy()
            .replace('\\', "/");
        let zip_name = format!("{prefix}/{rel}");
        if path.is_dir() {
            add_dir_to_zip(zip, base_dir, &path, prefix, options)?;
        } else if path.is_file() {
            zip.start_file(zip_name, options)
                .map_err(|e| format!("写入 zip 条目失败：{e}"))?;
            let mut f = File::open(&path).map_err(|e| format!("打开文件失败：{e}"))?;
            let mut buf = Vec::new();
            f.read_to_end(&mut buf).map_err(|e| format!("读取文件失败：{e}"))?;
            zip.write_all(&buf).map_err(|e| format!("写入 zip 数据失败：{e}"))?;
        }
    }
    Ok(())
}

pub fn export_bundle(
    config: &AppConfig,
    manifest: &LibraryManifest,
    target_path: &str,
    include_library_assets: bool,
) -> Result<BundleResult, String> {
    let bundle = ExportBundleData {
        schema_version: 1,
        exported_at: Local::now().to_rfc3339(),
        config: config.clone(),
        library_manifest: manifest.clone(),
    };
    let json = serde_json::to_string_pretty(&bundle)
        .map_err(|e| format!("序列化备份失败：{e}"))?;
    let path = Path::new(target_path);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建目标目录失败：{e}"))?;
    }

    if include_library_assets || target_path.to_lowercase().ends_with(".zip") {
        let file = File::create(path).map_err(|e| format!("创建备份 zip 失败：{e}"))?;
        let mut zip = ZipWriter::new(file);
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        zip.start_file("bundle.json", opts)
            .map_err(|e| format!("写入 bundle.json 失败：{e}"))?;
        zip.write_all(json.as_bytes())
            .map_err(|e| format!("写入 bundle 数据失败：{e}"))?;
        if include_library_assets {
            let lib_root = Path::new(&config.library_root);
            add_dir_to_zip(&mut zip, lib_root, &lib_root.join("skills"), "library", opts)?;
            add_dir_to_zip(&mut zip, lib_root, &lib_root.join("plugins"), "library", opts)?;
            add_dir_to_zip(&mut zip, lib_root, &lib_root.join("mcp"), "library", opts)?;
            add_dir_to_zip(&mut zip, lib_root, &lib_root.join("rules"), "library", opts)?;
            add_dir_to_zip(&mut zip, lib_root, &lib_root.join("hooks"), "library", opts)?;
        }
        zip.finish().map_err(|e| format!("完成 zip 写入失败：{e}"))?;
    } else {
        fs::write(path, json.as_bytes()).map_err(|e| format!("写入备份 JSON 失败：{e}"))?;
    }

    Ok(BundleResult {
        path: target_path.to_string(),
        instance_count: config.instances.len(),
        asset_count: manifest.items.len(),
        included_files: include_library_assets,
    })
}

pub fn import_bundle(source_path: &str, current_library_root: &str) -> Result<ExportBundleData, String> {
    let path = Path::new(source_path);
    if source_path.to_lowercase().ends_with(".zip") {
        let file = File::open(path).map_err(|e| format!("打开备份 zip 失败：{e}"))?;
        let mut archive = ZipArchive::new(file).map_err(|e| format!("解析 zip 失败：{e}"))?;

        let mut bundle_raw = String::new();
        {
            let mut bf = archive
                .by_name("bundle.json")
                .map_err(|_| "备份包中缺少 bundle.json".to_string())?;
            bf.read_to_string(&mut bundle_raw)
                .map_err(|e| format!("读取 bundle.json 失败：{e}"))?;
        }
        let bundle: ExportBundleData = serde_json::from_str(bundle_raw.trim_start_matches('\u{feff}'))
            .map_err(|e| format!("解析 bundle.json 失败：{e}"))?;

        let lib_target = PathBuf::from(current_library_root);
        for i in 0..archive.len() {
            let mut entry = archive.by_index(i).map_err(|e| format!("读取 zip 条目失败：{e}"))?;
            let name = entry.name().to_string();
            if !is_safe_archive_path(&name) {
                return Err(format!("检测到不安全的归档路径，已拒绝导入：{name}"));
            }
            if let Some(rel) = name.strip_prefix("library/") {
                if rel.is_empty() || entry.is_dir() {
                    continue;
                }
                let out_path = lib_target.join(rel);
                if let Some(parent) = out_path.parent() {
                    fs::create_dir_all(parent)
                        .map_err(|e| format!("创建总库目录失败：{e}"))?;
                }
                let mut out_file = File::create(&out_path)
                    .map_err(|e| format!("写入总库文件失败：{e}"))?;
                std::io::copy(&mut entry, &mut out_file)
                    .map_err(|e| format!("解压总库文件失败：{e}"))?;
            }
        }
        Ok(bundle)
    } else {
        let raw = fs::read_to_string(path).map_err(|e| format!("读取备份 JSON 失败：{e}"))?;
        let bundle: ExportBundleData = serde_json::from_str(raw.trim_start_matches('\u{feff}'))
            .map_err(|e| format!("解析备份 JSON 失败：{e}"))?;
        Ok(bundle)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::EnvPolicy;

    #[test]
    fn writes_json_without_utf8_bom() {
        let tmp_dir = std::env::temp_dir().join(format!("agy-cfg-test-{}", uuid::Uuid::new_v4()));
        let path = tmp_dir.join("sample.json");
        let cfg = default_app_config();
        write_json_atomic(&path, &cfg).unwrap();
        let bytes = fs::read(&path).unwrap();
        assert!(!bytes.starts_with(&[0xEF, 0xBB, 0xBF]));
        let _ = fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn rejects_duplicate_dirs_and_default_home() {
        let existing = vec![InstanceProfile {
            id: "1".into(),
            name: "Main".into(),
            user_data_dir: r"D:\AGY-Profiles\Main".into(),
            env_policy: EnvPolicy::AutoFollow,
            preferred_distro: "".into(),
            last_seen_distro: "".into(),
            isolate_home: true,
            isolate_user_profile: false,
            isolate_config: true,
            isolate_conversations: true,
            home_dir: r"D:\AGY-Profiles\Main\Home".into(),
            wsl_home_dir: "".into(),
            icon_mode: crate::models::IconMode::Auto,
            icon_path: "".into(),
            proxy: crate::models::InstanceProxyConfig::default(),
            created_at: "".into(),
        }];

        let dup = InstanceProfile {
            id: "2".into(),
            name: "Dup".into(),
            user_data_dir: "d:/agy-profiles/main/".into(),
            ..existing[0].clone()
        };
        assert!(validate_instance_conflicts(&existing, &dup, None, r"C:\Users\demo").is_err());

        let sys_home = InstanceProfile {
            id: "3".into(),
            name: "Bad".into(),
            user_data_dir: r"D:\AGY-Profiles\Other".into(),
            home_dir: r"C:\Users\demo".into(),
            ..existing[0].clone()
        };
        assert!(validate_instance_conflicts(&existing, &sys_home, None, r"C:\Users\demo").is_err());

        let wsl_inst = InstanceProfile {
            id: "4".into(),
            name: "Ubuntu-1".into(),
            user_data_dir: r"D:\AGY-Profiles\U1".into(),
            preferred_distro: "Ubuntu".into(),
            last_seen_distro: "Ubuntu".into(),
            isolate_home: true,
            home_dir: "".into(),
            wsl_home_dir: "/home/ikun/.agy-instances/u1".into(),
            ..existing[0].clone()
        };
        assert!(validate_instance_conflicts(&existing, &wsl_inst, None, r"C:\Users\demo").is_ok());

        let mut with_wsl = existing.clone();
        with_wsl.push(wsl_inst.clone());
        let wsl_dup = InstanceProfile {
            id: "5".into(),
            name: "Ubuntu-2".into(),
            user_data_dir: r"D:\AGY-Profiles\U2".into(),
            wsl_home_dir: "/home/ikun/.agy-instances/u1/".into(),
            ..wsl_inst.clone()
        };
        assert!(validate_instance_conflicts(&with_wsl, &wsl_dup, None, r"C:\Users\demo").is_err());

        let wsl_root_bad = InstanceProfile {
            id: "6".into(),
            name: "Ubuntu-Bad".into(),
            user_data_dir: r"D:\AGY-Profiles\U3".into(),
            wsl_home_dir: "/root".into(),
            ..wsl_inst
        };
        assert!(validate_instance_conflicts(&with_wsl, &wsl_root_bad, None, r"C:\Users\demo").is_err());
    }

    #[test]
    fn blocks_zip_slip_paths() {
        assert!(!is_safe_archive_path("library/../../evil.txt"));
        assert!(!is_safe_archive_path("/etc/passwd"));
        assert!(is_safe_archive_path("library/skills/demo/SKILL.md"));
    }
}
