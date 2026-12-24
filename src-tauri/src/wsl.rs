use std::collections::HashMap;
use std::process::Command;
use std::sync::{Mutex, OnceLock};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
pub const CREATE_NO_WINDOW: u32 = 0x0800_0000;

static WSL_HOME_CACHE: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();

pub fn hidden_command(program: &str) -> Command {
    let mut cmd = Command::new(program);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd
}

pub fn decode_utf16_le(bytes: &[u8]) -> String {
    let mut words = Vec::with_capacity(bytes.len() / 2);
    let mut chunks = bytes.chunks_exact(2);
    for pair in &mut chunks {
        words.push(u16::from_le_bytes([pair[0], pair[1]]));
    }
    String::from_utf16_lossy(&words)
}

pub fn list_wsl_distros() -> (Vec<String>, Option<String>) {
    let output = match hidden_command("wsl.exe").args(["-l", "-q"]).output() {
        Ok(o) => o,
        Err(e) => return (Vec::new(), Some(format!("无法调用 wsl.exe：{e}"))),
    };

    if !output.status.success() {
        let stderr = decode_utf16_le(&output.stderr)
            .replace('\0', "")
            .trim()
            .to_string();
        let stdout = decode_utf16_le(&output.stdout)
            .replace('\0', "")
            .trim()
            .to_string();
        let msg = if !stderr.is_empty() {
            stderr
        } else if !stdout.is_empty() {
            stdout
        } else {
            format!("wsl.exe 退出码 {:?}", output.status.code())
        };
        return (Vec::new(), Some(msg));
    }

    let text = decode_utf16_le(&output.stdout);
    let mut distros = Vec::new();
    for raw in text.lines() {
        let name = raw.replace('\0', "").trim().to_string();
        if name.is_empty() {
            continue;
        }
        if name.eq_ignore_ascii_case("docker-desktop") {
            continue;
        }
        if name.contains("Wsl/") || name.contains(':') {
            continue;
        }
        if !distros.iter().any(|d: &String| d.eq_ignore_ascii_case(&name)) {
            distros.push(name);
        }
    }
    (distros, None)
}

pub fn resolve_wsl_home(distro: &str) -> Result<String, String> {
    let cache = WSL_HOME_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Ok(guard) = cache.lock() {
        if let Some(hit) = guard.get(distro) {
            return Ok(hit.clone());
        }
    }

    let output = hidden_command("wsl.exe")
        .args(["-d", distro, "--", "sh", "-lc", r#"printf %s "$HOME""#])
        .output()
        .map_err(|e| format!("无法获取 WSL 发行版 {distro} 的 HOME：{e}"))?;

    if !output.status.success() {
        let err = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(format!("获取 WSL {distro} HOME 失败：{err}"));
    }

    let home = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if home.is_empty() || !home.starts_with('/') {
        return Err(format!("WSL {distro} 返回了无效的 HOME 路径：{home}"));
    }

    if let Ok(mut guard) = cache.lock() {
        guard.insert(distro.to_string(), home.clone());
    }
    Ok(home)
}

pub fn normalize_win_path(path: &str) -> String {
    path.trim()
        .replace('/', "\\")
        .trim_end_matches('\\')
        .to_lowercase()
}

pub fn windows_to_wsl_path(win_path: &str) -> Option<String> {
    let trimmed = win_path.trim().replace('\\', "/");
    let bytes = trimmed.as_bytes();
    if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        let drive = (bytes[0] as char).to_ascii_lowercase();
        let rest = trimmed[2..].trim_start_matches('/');
        if rest.is_empty() {
            return Some(format!("/mnt/{drive}"));
        }
        return Some(format!("/mnt/{drive}/{rest}"));
    }
    None
}

pub fn wsl_to_unc_path(distro: &str, linux_path: &str) -> String {
    let clean = linux_path.trim().trim_start_matches('/').replace('/', "\\");
    format!(r"\\wsl.localhost\{distro}\{clean}")
}

pub fn wsl_run_sh(distro: &str, script: &str, args: &[&str]) -> Result<String, String> {
    let mut cmd = hidden_command("wsl.exe");
    cmd.args(["-d", distro, "--", "sh", "-c", script, "_"]);
    for arg in args {
        cmd.arg(arg);
    }
    let output = cmd
        .output()
        .map_err(|e| format!("执行 WSL 命令失败 ({distro})：{e}"))?;
    if !output.status.success() {
        let err = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(format!("WSL 命令失败 ({distro})：{err}"));
    }
    Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
}

pub fn wsl_create_symlink(distro: &str, target_linux: &str, link_linux: &str) -> Result<(), String> {
    let script = r#"mkdir -p "$(dirname "$2")" && rm -f "$2" && ln -s "$1" "$2""#;
    wsl_run_sh(distro, script, &[target_linux, link_linux]).map(|_| ())
}

pub fn wsl_unlink(distro: &str, link_linux: &str) -> Result<(), String> {
    let script = r#"if [ -L "$1" ]; then unlink "$1"; fi"#;
    wsl_run_sh(distro, script, &[link_linux]).map(|_| ())
}

pub fn wsl_move_path(distro: &str, src_linux: &str, dst_linux: &str) -> Result<(), String> {
    let script = r#"mkdir -p "$(dirname "$2")" && rm -rf "$2" && mv "$1" "$2""#;
    wsl_run_sh(distro, script, &[src_linux, dst_linux]).map(|_| ())
}

pub fn wsl_copy_dir(distro: &str, src_linux: &str, dst_linux: &str) -> Result<(), String> {
    let script = r#"mkdir -p "$(dirname "$2")" && rm -rf "$2" && cp -r "$1" "$2""#;
    wsl_run_sh(distro, script, &[src_linux, dst_linux]).map(|_| ())
}

pub fn wsl_inspect_dir_entry(distro: &str, path_linux: &str) -> Result<(bool, bool, String), String> {
    let script = r#"
if [ -L "$1" ]; then
  printf 'symlink\n%s' "$(readlink "$1")"
elif [ -d "$1" ]; then
  printf 'dir\n'
else
  printf 'missing\n'
fi
"#;
    let out = wsl_run_sh(distro, script, &[path_linux])?;
    let mut lines = out.lines();
    let kind = lines.next().unwrap_or("missing");
    match kind {
        "symlink" => Ok((true, true, lines.next().unwrap_or("").to_string())),
        "dir" => Ok((true, false, String::new())),
        _ => Ok((false, false, String::new())),
    }
}

pub fn wsl_inspect_skills_dir(
    distro: &str,
    skills_dir_linux: &str,
) -> HashMap<String, (bool, String)> {
    let script = r#"
if [ -d "$1" ]; then
  for e in "$1"/*; do
    [ -e "$e" ] || [ -L "$e" ] || continue
    name="$(basename "$e")"
    if [ -L "$e" ]; then
      printf '%s\tsymlink\t%s\n' "$name" "$(readlink "$e")"
    elif [ -d "$e" ]; then
      printf '%s\tdir\t\n' "$name"
    fi
  done
fi
"#;
    let mut map = HashMap::new();
    if let Ok(out) = wsl_run_sh(distro, script, &[skills_dir_linux]) {
        for line in out.lines() {
            let mut parts = line.splitn(3, '\t');
            let Some(name) = parts.next() else {
                continue;
            };
            if name.is_empty() {
                continue;
            }
            let kind = parts.next().unwrap_or("dir");
            let target = parts.next().unwrap_or("");
            map.insert(name.to_string(), (kind == "symlink", target.to_string()));
        }
    }
    map
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn converts_windows_path_to_wsl_mnt_path() {
        assert_eq!(
            windows_to_wsl_path(r"C:\Users\32188\library\skills\demo"),
            Some("/mnt/c/Users/32188/library/skills/demo".to_string())
        );
        assert_eq!(
            windows_to_wsl_path("D:\\AGY-Profiles"),
            Some("/mnt/d/AGY-Profiles".to_string())
        );
        assert_eq!(windows_to_wsl_path("/home/ikun"), None);
    }

    #[test]
    fn converts_wsl_linux_path_to_unc() {
        assert_eq!(
            wsl_to_unc_path("Ubuntu", "/home/ikun/.gemini/config"),
            r"\\wsl.localhost\Ubuntu\home\ikun\.gemini\config"
        );
    }

    #[test]
    fn normalizes_windows_paths_case_insensitively() {
        assert_eq!(
            normalize_win_path("D:/AGY-Profiles/WSL-Ubuntu/"),
            normalize_win_path(r"d:\agy-profiles\wsl-ubuntu")
        );
    }
}
