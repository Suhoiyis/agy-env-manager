use std::sync::OnceLock;

use crate::config_io::app_data_root;
use crate::models::{AppConfig, AppMetaInfo};

const APP_NAME: &str = "Antigravity WSL 环境管理器";
const AUTHOR: &str = "Suhoiyis";
const REPO_URL: &str = "https://github.com/Suhoiyis/agy-env-manager";
const ISSUES_URL: &str = "https://github.com/Suhoiyis/agy-env-manager/issues/new";
const LICENSE_NAME: &str = "MIT";

const MAX_EXTERNAL_URL_LEN: usize = 4096;

fn detect_os_info() -> String {
    static OS_INFO: OnceLock<String> = OnceLock::new();
    OS_INFO
        .get_or_init(|| {
            #[cfg(windows)]
            {
                use crate::wsl::hidden_command;
                let script = r#"$v = Get-CimInstance Win32_OperatingSystem -ErrorAction SilentlyContinue; if ($v) { "$($v.Caption) ($($v.Version))" }"#;
                if let Ok(out) = hidden_command("powershell")
                    .args(["-NoProfile", "-Command", script])
                    .output()
                {
                    if out.status.success() {
                        let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
                        if !s.is_empty() {
                            return format!("{s} · {}", std::env::consts::ARCH);
                        }
                    }
                }
            }
            format!("{} · {}", std::env::consts::OS, std::env::consts::ARCH)
        })
        .clone()
}

pub fn collect_app_meta_info(cfg: &AppConfig) -> AppMetaInfo {
    let app_name = if cfg.language.resolve_is_english() {
        "Antigravity WSL Env Manager"
    } else {
        APP_NAME
    };
    AppMetaInfo {
        app_name: app_name.to_string(),
        version: env!("CARGO_PKG_VERSION").to_string(),
        git_commit: option_env!("AGY_GIT_COMMIT")
            .unwrap_or("unknown")
            .to_string(),
        git_commit_date: option_env!("AGY_GIT_COMMIT_DATE")
            .unwrap_or("unknown")
            .to_string(),
        build_date: option_env!("AGY_BUILD_DATE")
            .unwrap_or("unknown")
            .to_string(),
        tauri_version: tauri::VERSION.to_string(),
        rustc_version: option_env!("AGY_RUSTC_VERSION")
            .unwrap_or("unknown")
            .to_string(),
        os_info: detect_os_info(),
        author: AUTHOR.to_string(),
        repo_url: REPO_URL.to_string(),
        issues_url: ISSUES_URL.to_string(),
        license_name: LICENSE_NAME.to_string(),
        config_dir: app_data_root().to_string_lossy().to_string(),
        profiles_root: cfg.profiles_root.clone(),
        library_root: cfg.library_root.clone(),
    }
}

pub fn validate_external_url(url: &str) -> Result<String, String> {
    let trimmed = url.trim();
    if trimmed.is_empty() {
        return Err("外部链接不能为空".to_string());
    }
    if trimmed.len() > MAX_EXTERNAL_URL_LEN {
        return Err("外部链接过长".to_string());
    }
    if !trimmed.starts_with("https://") {
        return Err("仅允许打开 https:// 协议的外部链接".to_string());
    }
    if trimmed.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err("外部链接包含非法空白或控制字符".to_string());
    }
    Ok(trimmed.to_string())
}

#[cfg(windows)]
#[link(name = "shell32")]
extern "system" {
    fn ShellExecuteW(
        hwnd: *mut core::ffi::c_void,
        lp_operation: *const u16,
        lp_file: *const u16,
        lp_parameters: *const u16,
        lp_directory: *const u16,
        n_show_cmd: i32,
    ) -> isize;
}

pub fn open_external_url(url: &str) -> Result<(), String> {
    let validated = validate_external_url(url)?;
    #[cfg(windows)]
    {
        use std::ffi::OsStr;
        use std::os::windows::ffi::OsStrExt;
        let verb: Vec<u16> = OsStr::new("open").encode_wide().chain(Some(0)).collect();
        let target: Vec<u16> = OsStr::new(&validated).encode_wide().chain(Some(0)).collect();
        let rc = unsafe {
            ShellExecuteW(
                std::ptr::null_mut(),
                verb.as_ptr(),
                target.as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                1,
            )
        };
        if rc <= 32 {
            return Err(format!("无法打开外部链接（错误码 {rc}）"));
        }
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = validated;
        Err("当前平台暂不支持打开外部链接".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config_io::default_app_config;

    #[test]
    fn validates_https_external_urls() {
        assert_eq!(
            validate_external_url("https://github.com/Suhoiyis/agy-env-manager").unwrap(),
            "https://github.com/Suhoiyis/agy-env-manager"
        );
        assert_eq!(
            validate_external_url(
                "https://github.com/Suhoiyis/agy-env-manager/issues/new?title=bug&body=a%20b"
            )
            .unwrap(),
            "https://github.com/Suhoiyis/agy-env-manager/issues/new?title=bug&body=a%20b"
        );
    }

    #[test]
    fn rejects_unsafe_or_malformed_urls() {
        assert!(validate_external_url("").is_err());
        assert!(validate_external_url("http://example.com").is_err());
        assert!(validate_external_url("file:///C:/Windows/System32/cmd.exe").is_err());
        assert!(validate_external_url("javascript:alert(1)").is_err());
        assert!(validate_external_url("https://example.com/a\nb").is_err());
        assert!(validate_external_url("https://example.com/a b").is_err());
        let too_long = format!("https://example.com/{}", "a".repeat(MAX_EXTERNAL_URL_LEN));
        assert!(validate_external_url(&too_long).is_err());
    }

    #[test]
    fn collects_meta_info_with_expected_defaults() {
        let cfg = default_app_config();
        let meta = collect_app_meta_info(&cfg);
        assert_eq!(meta.version, env!("CARGO_PKG_VERSION"));
        assert_eq!(meta.author, "Suhoiyis");
        assert_eq!(meta.repo_url, "https://github.com/Suhoiyis/agy-env-manager");
        assert_eq!(meta.license_name, "MIT");
        assert_eq!(meta.profiles_root, cfg.profiles_root);
        assert_eq!(meta.library_root, cfg.library_root);
    }
}
