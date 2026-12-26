use std::path::Path;

#[cfg(windows)]
use crate::wsl::hidden_command;

#[cfg(windows)]
const RUN_KEY_PATH: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";
#[cfg(windows)]
const RUN_VALUE_NAME: &str = "AgyEnvManager";

pub fn build_autostart_command_value(exe_path: &Path) -> String {
    format!("\"{}\" --minimized", exe_path.to_string_lossy())
}

pub fn is_autostart_enabled() -> bool {
    #[cfg(windows)]
    {
        hidden_command("reg")
            .args(["query", RUN_KEY_PATH, "/v", RUN_VALUE_NAME])
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false)
    }
    #[cfg(not(windows))]
    {
        false
    }
}

pub fn set_autostart_enabled(enabled: bool) -> Result<bool, String> {
    #[cfg(windows)]
    {
        if enabled {
            let exe = std::env::current_exe()
                .map_err(|e| format!("获取当前程序路径失败：{e}"))?;
            let value = build_autostart_command_value(&exe);
            let output = hidden_command("reg")
                .args([
                    "add",
                    RUN_KEY_PATH,
                    "/v",
                    RUN_VALUE_NAME,
                    "/t",
                    "REG_SZ",
                    "/d",
                    &value,
                    "/f",
                ])
                .output()
                .map_err(|e| format!("写入开机自启项失败：{e}"))?;
            if !output.status.success() {
                let stderr = String::from_utf8_lossy(&output.stderr);
                return Err(format!("写入开机自启项失败：{}", stderr.trim()));
            }
            Ok(true)
        } else {
            let output = hidden_command("reg")
                .args(["delete", RUN_KEY_PATH, "/v", RUN_VALUE_NAME, "/f"])
                .output()
                .map_err(|e| format!("移除开机自启项失败：{e}"))?;
            if !output.status.success() {
                let stderr = String::from_utf8_lossy(&output.stderr).to_lowercase();
                if stderr.contains("unable to find") || stderr.contains("找不到") {
                    return Ok(false);
                }
                return Ok(false);
            }
            Ok(false)
        }
    }
    #[cfg(not(windows))]
    {
        let _ = enabled;
        Err("当前平台不支持 Windows 开机自启注册表设置".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_quoted_minimized_autostart_command() {
        let exe = Path::new(r"C:\Program Files\Agy Env Manager\agy-env-manager.exe");
        assert_eq!(
            build_autostart_command_value(exe),
            "\"C:\\Program Files\\Agy Env Manager\\agy-env-manager.exe\" --minimized"
        );
    }
}
