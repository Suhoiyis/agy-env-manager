use std::collections::{HashMap, HashSet};
use std::io::Write;
use std::process::{Command, Stdio};
use std::sync::{Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

use crate::models::MountMode;

#[cfg(windows)]
pub const CREATE_NO_WINDOW: u32 = 0x0800_0000;

const WSL_DISTRO_TTL: Duration = Duration::from_secs(15);
const WSL_LEASE_GRACE_PERIOD: Duration = Duration::from_millis(2000);

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WslDistroInfo {
    pub name: String,
    pub running: bool,
}

#[derive(Debug, Clone)]
pub struct WslSkillBatchOp {
    pub name: String,
    pub enabled: bool,
    pub mode: MountMode,
    pub src_wsl_path: Option<String>,
    pub overwrite: bool,
}

struct DistroCacheInner {
    cached: Option<(Instant, Vec<WslDistroInfo>, Option<String>)>,
    in_flight: bool,
}

struct DistroCacheState {
    mu: Mutex<DistroCacheInner>,
    cv: Condvar,
}

struct HomeCacheInner {
    map: HashMap<String, String>,
    in_flight: HashSet<String>,
}

struct HomeCacheState {
    mu: Mutex<HomeCacheInner>,
    cv: Condvar,
}

struct LeaseEntry {
    active: usize,
    should_terminate: bool,
    generation: u64,
}

static DISTRO_CACHE: OnceLock<DistroCacheState> = OnceLock::new();
static HOME_CACHE: OnceLock<HomeCacheState> = OnceLock::new();
static NODE_VERSION_CACHE: OnceLock<Mutex<HashMap<String, Option<(u32, u32, String)>>>> =
    OnceLock::new();
static ACTIVE_INSTANCE_DISTROS: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
static WSL_LEASES: OnceLock<Mutex<HashMap<String, LeaseEntry>>> = OnceLock::new();

fn distro_cache() -> &'static DistroCacheState {
    DISTRO_CACHE.get_or_init(|| DistroCacheState {
        mu: Mutex::new(DistroCacheInner {
            cached: None,
            in_flight: false,
        }),
        cv: Condvar::new(),
    })
}

fn home_cache() -> &'static HomeCacheState {
    HOME_CACHE.get_or_init(|| HomeCacheState {
        mu: Mutex::new(HomeCacheInner {
            map: HashMap::new(),
            in_flight: HashSet::new(),
        }),
        cv: Condvar::new(),
    })
}

fn active_distros_store() -> &'static Mutex<HashSet<String>> {
    ACTIVE_INSTANCE_DISTROS.get_or_init(|| Mutex::new(HashSet::new()))
}

fn leases_store() -> &'static Mutex<HashMap<String, LeaseEntry>> {
    WSL_LEASES.get_or_init(|| Mutex::new(HashMap::new()))
}

pub fn set_active_instance_distros(distros: HashSet<String>) {
    let normalized: HashSet<String> = distros
        .into_iter()
        .map(|d| d.trim().to_lowercase())
        .filter(|d| !d.is_empty())
        .collect();
    if let Ok(mut guard) = active_distros_store().lock() {
        *guard = normalized;
    }
}

pub fn is_active_instance_distro(distro: &str) -> bool {
    let key = distro.trim().to_lowercase();
    if key.is_empty() {
        return false;
    }
    active_distros_store()
        .lock()
        .map(|g| g.contains(&key))
        .unwrap_or(false)
}

pub fn mark_wsl_distro_keep_alive(distro: &str) {
    let key = distro.trim().to_lowercase();
    if key.is_empty() {
        return;
    }
    if let Ok(mut active) = active_distros_store().lock() {
        active.insert(key.clone());
    }
    if let Ok(mut leases) = leases_store().lock() {
        if let Some(entry) = leases.get_mut(&key) {
            entry.should_terminate = false;
            entry.generation = entry.generation.wrapping_add(1);
        }
    }
}

pub struct WslDistroLease {
    distro: String,
    key: String,
}

pub fn acquire_wsl_lease(distro: &str) -> WslDistroLease {
    let clean = distro.trim().to_string();
    let key = clean.to_lowercase();
    if key.is_empty() {
        return WslDistroLease { distro: clean, key };
    }

    let need_state_check = {
        let leases = leases_store().lock().unwrap_or_else(|e| e.into_inner());
        leases.get(&key).map(|e| e.active == 0).unwrap_or(true)
    };

    // Determine pre-scan running state outside the lease lock to avoid deadlocks.
    let initial_was_running = if need_state_check {
        if is_active_instance_distro(&clean) {
            true
        } else {
            let (states, err) = list_wsl_distro_states();
            if err.is_some() {
                true
            } else {
                states
                    .iter()
                    .find(|d| d.name.eq_ignore_ascii_case(&clean))
                    .map(|d| d.running)
                    .unwrap_or(true)
            }
        }
    } else {
        true
    };

    let mut leases = leases_store().lock().unwrap_or_else(|e| e.into_inner());
    let entry = leases.entry(key.clone()).or_insert(LeaseEntry {
        active: 0,
        should_terminate: false,
        generation: 0,
    });
    if entry.active == 0 {
        let keep_alive = initial_was_running || is_active_instance_distro(&clean);
        entry.should_terminate = !keep_alive;
    } else if is_active_instance_distro(&clean) {
        entry.should_terminate = false;
    }
    entry.active += 1;
    entry.generation = entry.generation.wrapping_add(1);

    WslDistroLease { distro: clean, key }
}

impl Drop for WslDistroLease {
    fn drop(&mut self) {
        if self.key.is_empty() {
            return;
        }
        let terminate_ticket = {
            let mut leases = leases_store().lock().unwrap_or_else(|e| e.into_inner());
            let Some(entry) = leases.get_mut(&self.key) else {
                return;
            };
            entry.active = entry.active.saturating_sub(1);
            if entry.active == 0 && entry.should_terminate {
                Some((entry.generation, self.distro.clone(), self.key.clone()))
            } else {
                None
            }
        };

        if let Some((gen, distro, key)) = terminate_ticket {
            let _ = std::thread::Builder::new()
                .name(format!("wsl-lease-reap-{key}"))
                .spawn(move || {
                    std::thread::sleep(WSL_LEASE_GRACE_PERIOD);
                    let should_stop = {
                        let mut leases = leases_store().lock().unwrap_or_else(|e| e.into_inner());
                        let Some(entry) = leases.get_mut(&key) else {
                            return;
                        };
                        if entry.active == 0
                            && entry.generation == gen
                            && entry.should_terminate
                            && !is_active_instance_distro(&distro)
                        {
                            entry.should_terminate = false;
                            true
                        } else {
                            false
                        }
                    };
                    if should_stop {
                        let _ = hidden_command("wsl.exe")
                            .args(["--terminate", &distro])
                            .output();
                        invalidate_wsl_cache();
                    }
                });
        }
    }
}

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

pub fn parse_wsl_list_verbose(bytes: &[u8]) -> Vec<WslDistroInfo> {
    let text = decode_utf16_le(bytes)
        .replace('\0', "")
        .trim_start_matches('\u{feff}')
        .to_string();

    let mut distros: Vec<WslDistroInfo> = Vec::new();
    for raw in text.lines() {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        if trimmed.contains("Wsl/") || trimmed.contains(':') {
            continue;
        }
        let cleaned = trimmed.trim_start_matches('*').trim();
        let parts: Vec<&str> = cleaned.split_whitespace().collect();
        if parts.len() < 2 {
            continue;
        }
        let name = parts[0];
        let state = parts[1];
        if (name.eq_ignore_ascii_case("NAME") && state.eq_ignore_ascii_case("STATE"))
            || (name == "名称" && state == "状态")
        {
            continue;
        }
        if name.eq_ignore_ascii_case("docker-desktop") {
            continue;
        }
        if distros.iter().any(|d| d.name.eq_ignore_ascii_case(name)) {
            continue;
        }
        let running = state.eq_ignore_ascii_case("running") || state == "正在运行";
        distros.push(WslDistroInfo {
            name: name.to_string(),
            running,
        });
    }
    distros
}

pub fn invalidate_wsl_cache() {
    let cache = distro_cache();
    if let Ok(mut guard) = cache.mu.lock() {
        guard.cached = None;
    }
}

pub fn list_wsl_distro_states() -> (Vec<WslDistroInfo>, Option<String>) {
    let state = distro_cache();
    loop {
        let mut guard = state.mu.lock().unwrap_or_else(|e| e.into_inner());
        if let Some((ts, ref list, ref err)) = guard.cached {
            if ts.elapsed() < WSL_DISTRO_TTL {
                return (list.clone(), err.clone());
            }
        }
        if guard.in_flight {
            guard = state.cv.wait(guard).unwrap_or_else(|e| e.into_inner());
            if let Some((ts, ref list, ref err)) = guard.cached {
                if ts.elapsed() < WSL_DISTRO_TTL {
                    return (list.clone(), err.clone());
                }
            }
            continue;
        }
        guard.in_flight = true;
        break;
    }

    let (distros, err) = fetch_wsl_distro_states_uncached();
    let mut guard = state.mu.lock().unwrap_or_else(|e| e.into_inner());
    guard.cached = Some((Instant::now(), distros.clone(), err.clone()));
    guard.in_flight = false;
    state.cv.notify_all();
    (distros, err)
}

fn fetch_wsl_distro_states_uncached() -> (Vec<WslDistroInfo>, Option<String>) {
    let output = match hidden_command("wsl.exe").args(["-l", "-v"]).output() {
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

    (parse_wsl_list_verbose(&output.stdout), None)
}

pub fn list_wsl_distros() -> (Vec<String>, Option<String>) {
    let (states, err) = list_wsl_distro_states();
    (states.into_iter().map(|d| d.name).collect(), err)
}

pub fn resolve_wsl_home(distro: &str) -> Result<String, String> {
    let key = distro.trim().to_lowercase();
    let state = home_cache();
    loop {
        let mut guard = state.mu.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(hit) = guard.map.get(&key) {
            return Ok(hit.clone());
        }
        if guard.in_flight.contains(&key) {
            guard = state.cv.wait(guard).unwrap_or_else(|e| e.into_inner());
            if let Some(hit) = guard.map.get(&key) {
                return Ok(hit.clone());
            }
            continue;
        }
        guard.in_flight.insert(key.clone());
        break;
    }

    let _lease = acquire_wsl_lease(distro);
    let result = (|| {
        let output = hidden_command("wsl.exe")
            .args(["-d", distro, "--", "sh", "-c", r#"printf %s "$HOME""#])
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
        Ok(home)
    })();

    let mut guard = state.mu.lock().unwrap_or_else(|e| e.into_inner());
    guard.in_flight.remove(&key);
    if let Ok(ref home) = result {
        guard.map.insert(key, home.clone());
    }
    state.cv.notify_all();
    result
}

pub fn append_wslenv(existing: Option<&str>, entries: &[&str]) -> String {
    let mut parts: Vec<String> = existing
        .unwrap_or("")
        .split(':')
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    for entry in entries {
        let trimmed = entry.trim();
        if trimmed.is_empty() {
            continue;
        }
        let key = trimmed.split('/').next().unwrap_or(trimmed);
        let exists = parts.iter().any(|p| {
            let pk = p.split('/').next().unwrap_or(p);
            pk.eq_ignore_ascii_case(key)
        });
        if !exists {
            parts.push(trimmed.to_string());
        }
    }
    parts.join(":")
}

pub fn strip_wslenv_keys(existing: Option<&str>, keys: &[&str]) -> String {
    existing
        .unwrap_or("")
        .split(':')
        .map(|s| s.trim())
        .filter(|s| {
            if s.is_empty() {
                return false;
            }
            let pk = s.split('/').next().unwrap_or(s);
            !keys.iter().any(|k| k.eq_ignore_ascii_case(pk))
        })
        .collect::<Vec<_>>()
        .join(":")
}

pub fn normalize_win_path(path: &str) -> String {
    path.trim()
        .replace('/', "\\")
        .trim_end_matches('\\')
        .to_lowercase()
}

pub fn normalize_linux_path(path: &str) -> String {
    let replaced = path.trim().replace('\\', "/");
    let trimmed = replaced.trim_end_matches('/');
    if trimmed.is_empty() && replaced.starts_with('/') {
        "/".to_string()
    } else {
        trimmed.to_string()
    }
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
    let clean_script = script.replace('\r', "");
    let mut cmd = hidden_command("wsl.exe");
    cmd.args(["-d", distro, "--exec", "sh", "-c", &clean_script, "_"]);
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

pub fn wsl_ensure_dir(distro: &str, dir_linux: &str) -> Result<(), String> {
    wsl_run_sh(distro, r#"mkdir -p "$1""#, &[dir_linux]).map(|_| ())
}

pub fn wsl_copy_dir(distro: &str, src_linux: &str, dst_linux: &str) -> Result<(), String> {
    let script = r#"mkdir -p "$(dirname "$2")" && rm -rf "$2" && cp -r "$1" "$2""#;
    wsl_run_sh(distro, script, &[src_linux, dst_linux]).map(|_| ())
}

pub fn wsl_batch_toggle_skills(
    distro: &str,
    linux_skills_dir: &str,
    linux_disabled_dir: &str,
    ops: &[WslSkillBatchOp],
) -> Result<(), String> {
    if ops.is_empty() {
        return Ok(());
    }

    let mut payload = String::new();
    for op in ops {
        let name = op.name.replace(['\t', '\r', '\n'], "");
        if name.is_empty() || name.contains('/') {
            continue;
        }
        if op.enabled {
            let mode_str = if op.mode == MountMode::Symlink {
                "symlink"
            } else if op.overwrite {
                "copy-overwrite"
            } else {
                "copy"
            };
            let src = op
                .src_wsl_path
                .as_deref()
                .unwrap_or("")
                .replace(['\t', '\r', '\n'], "");
            payload.push_str(mode_str);
            payload.push('\t');
            payload.push_str(&name);
            payload.push('\t');
            payload.push_str(&src);
            payload.push('\n');
        } else {
            payload.push_str("disable\t");
            payload.push_str(&name);
            payload.push_str("\t\n");
        }
    }

    if payload.is_empty() {
        return Ok(());
    }

    let script = r#"
skills_dir="$1"
disabled_dir="$2"
mkdir -p "$skills_dir"
tab="$(printf '\t')"
while IFS="$tab" read -r op name src; do
  [ -n "$op" ] && [ -n "$name" ] || continue
  active="$skills_dir/$name"
  staged="$disabled_dir/$name"
  case "$op" in
    symlink)
      if [ -L "$active" ] && [ "$(readlink "$active")" = "$src" ]; then
        continue
      fi
      if [ -n "$src" ]; then
        rm -rf "$active"
        ln -s "$src" "$active"
      fi
      ;;
    copy)
      if [ -d "$active" ] && [ ! -L "$active" ]; then
        continue
      fi
      if [ -L "$active" ]; then
        unlink "$active"
      fi
      if [ -d "$staged" ]; then
        mv "$staged" "$active"
      elif [ -n "$src" ]; then
        cp -r "$src" "$active"
      fi
      ;;
    copy-overwrite)
      if [ -n "$src" ]; then
        rm -rf "$active" "$staged"
        cp -r "$src" "$active"
      elif [ -d "$staged" ]; then
        rm -rf "$active"
        mv "$staged" "$active"
      fi
      ;;
    disable)
      if [ -L "$active" ]; then
        unlink "$active"
      elif [ -e "$active" ]; then
        mkdir -p "$disabled_dir"
        rm -rf "$staged"
        mv "$active" "$staged"
      fi
      ;;
  esac
done
"#;

    let clean_script = script.replace('\r', "");
    let mut child = hidden_command("wsl.exe")
        .args([
            "-d",
            distro,
            "--exec",
            "sh",
            "-c",
            &clean_script,
            "_",
            linux_skills_dir,
            linux_disabled_dir,
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("启动 WSL 批量操作失败 ({distro})：{e}"))?;

    if let Some(mut stdin) = child.stdin.take() {
        stdin
            .write_all(payload.as_bytes())
            .map_err(|e| format!("写入 WSL 批量指令失败 ({distro})：{e}"))?;
    }

    let output = child
        .wait_with_output()
        .map_err(|e| format!("等待 WSL 批量操作失败 ({distro})：{e}"))?;
    if !output.status.success() {
        let err = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(format!("WSL 批量操作失败 ({distro})：{err}"));
    }
    Ok(())
}

pub fn wsl_check_node_version(distro: &str) -> Option<(u32, u32, String)> {
    let key = distro.trim().to_lowercase();
    let cache = NODE_VERSION_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Ok(guard) = cache.lock() {
        if let Some(hit) = guard.get(&key) {
            return hit.clone();
        }
    }

    let script = r#"
for p in /usr/local/bin/node /usr/bin/node /bin/node; do
  if [ -x "$p" ]; then
    "$p" -v 2>/dev/null
    exit 0
  fi
done
exit 0
"#;
    let parsed = wsl_run_sh(distro, script, &[]).ok().and_then(|out| {
        let raw = out.trim().to_string();
        let trimmed = raw.strip_prefix('v').unwrap_or(&raw);
        let mut parts = trimmed.split('.');
        let major = parts.next()?.parse::<u32>().ok()?;
        let minor = parts.next()?.parse::<u32>().ok()?;
        Some((major, minor, raw))
    });

    if let Ok(mut guard) = cache.lock() {
        guard.insert(key, parsed.clone());
    }
    parsed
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

    fn to_utf16_le(s: &str) -> Vec<u8> {
        let mut out = Vec::with_capacity(s.len() * 2);
        for u in s.encode_utf16() {
            out.extend_from_slice(&u.to_le_bytes());
        }
        out
    }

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

    #[test]
    fn parses_wsl_list_verbose_output() {
        let sample = "\u{feff}  NAME              STATE           VERSION\r\n* Ubuntu            Stopped         2\r\n  archlinux         Running         2\r\n  docker-desktop    Stopped         2\r\n  Ubuntu            Running         2\r\n";
        let parsed = parse_wsl_list_verbose(&to_utf16_le(sample));
        assert_eq!(
            parsed,
            vec![
                WslDistroInfo {
                    name: "Ubuntu".to_string(),
                    running: false,
                },
                WslDistroInfo {
                    name: "archlinux".to_string(),
                    running: true,
                },
            ]
        );
    }

    #[test]
    fn appends_wslenv_without_duplicates_or_clobbering() {
        assert_eq!(
            append_wslenv(
                Some("FOO/u:ANTIGRAVITY_USER_DATA_DIR/p"),
                &["ANTIGRAVITY_USER_DATA_DIR/p", "ANTIGRAVITY_GEMINI_DIR/u"],
            ),
            "FOO/u:ANTIGRAVITY_USER_DATA_DIR/p:ANTIGRAVITY_GEMINI_DIR/u"
        );
        assert_eq!(
            append_wslenv(None, &["ANTIGRAVITY_USER_DATA_DIR/p"]),
            "ANTIGRAVITY_USER_DATA_DIR/p"
        );
    }

    #[test]
    fn strips_wslenv_keys_case_insensitively() {
        assert_eq!(
            strip_wslenv_keys(
                Some("FOO/u:HTTP_PROXY/u:http_proxy/u:BAR/p"),
                &["HTTP_PROXY", "http_proxy"],
            ),
            "FOO/u:BAR/p"
        );
    }
}
