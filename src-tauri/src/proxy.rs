use std::fs;
use std::net::Ipv4Addr;
use std::path::PathBuf;
use std::str::FromStr;
use std::time::Instant;

use crate::models::{
    default_no_proxy, InstanceProxyConfig, InstanceProxyMode, ProxyCheckStatus, ProxyConfig,
    ProxyDiagnostics, ProxyMode, ProxyRegionStatus, ProxyTestResult, TestProxyRequest,
};
use crate::wsl::{acquire_wsl_lease, hidden_command, list_wsl_distro_states, wsl_run_sh};

pub const TEST_TARGET_URL: &str = "https://www.google.com/generate_204";
pub const ANTIGRAVITY_PROBE_URL: &str = "https://cloudcode-pa.googleapis.com/";
pub const YOUTUBE_REGION_PROBE_URL: &str = "https://www.youtube.com/premium";
pub const GEMINI_REGION_PROBE_URL: &str = "https://gemini.google.com/";
const PROBE_USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const PROBE_CONSENT_COOKIE: &str = "SOCS=CAI";
pub const MANDATORY_NO_PROXY: &[&str] = &["localhost", "127.0.0.1", "::1"];
pub const ALL_PROXY_ENV_KEYS: &[&str] = &[
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "ALL_PROXY",
    "http_proxy",
    "https_proxy",
    "all_proxy",
];
pub const ALL_PROXY_AND_BYPASS_ENV_KEYS: &[&str] = &[
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "ALL_PROXY",
    "NO_PROXY",
    "http_proxy",
    "https_proxy",
    "all_proxy",
    "no_proxy",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WslNetworkingMode {
    Nat,
    Mirrored,
}

impl WslNetworkingMode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Nat => "nat",
            Self::Mirrored => "mirrored",
        }
    }
}

#[derive(Debug, Clone)]
pub struct WslConfigNetworkInfo {
    pub mode: WslNetworkingMode,
    pub auto_proxy: bool,
    pub config_exists: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedProxyPolicy {
    pub mode: ProxyMode,
    pub url: String,
    pub no_proxy: String,
    pub auto_adapt_wsl_nat: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct LaunchProxyPlan {
    pub win_url: String,
    pub wsl_url: String,
    pub effective_url: String,
    pub no_proxy: String,
    pub env_set: Vec<(String, String)>,
    pub env_remove: Vec<String>,
    pub wslenv_add: Vec<String>,
    pub wslenv_strip: Vec<String>,
    pub cli_args: Vec<String>,
}

pub fn parse_wslconfig_network(content: &str) -> (WslNetworkingMode, bool) {
    let mut in_wsl2 = false;
    let mut mode = WslNetworkingMode::Nat;
    let mut auto_proxy = true;

    for raw_line in content.lines() {
        let line = raw_line.trim_start_matches('\u{feff}').trim();
        if line.is_empty() || line.starts_with('#') || line.starts_with(';') {
            continue;
        }
        if line.starts_with('[') && line.ends_with(']') {
            let section = line[1..line.len() - 1].trim();
            in_wsl2 = section.eq_ignore_ascii_case("wsl2");
            continue;
        }
        if !in_wsl2 {
            continue;
        }
        let Some((k, v)) = line.split_once('=') else {
            continue;
        };
        let key = k.trim().to_ascii_lowercase();
        let val = v
            .split('#')
            .next()
            .unwrap_or("")
            .split(';')
            .next()
            .unwrap_or("")
            .trim()
            .to_ascii_lowercase();
        match key.as_str() {
            "networkingmode" => {
                if val == "mirrored" {
                    mode = WslNetworkingMode::Mirrored;
                } else if val == "nat" || val == "none" || val == "virtioproxy" {
                    mode = WslNetworkingMode::Nat;
                }
            }
            "autoproxy" => {
                if matches!(val.as_str(), "false" | "0" | "no" | "off") {
                    auto_proxy = false;
                } else if matches!(val.as_str(), "true" | "1" | "yes" | "on") {
                    auto_proxy = true;
                }
            }
            _ => {}
        }
    }

    (mode, auto_proxy)
}

pub fn detect_wsl_networking_info() -> WslConfigNetworkInfo {
    let path: Option<PathBuf> = dirs::home_dir().map(|h| h.join(".wslconfig"));
    let Some(path) = path else {
        return WslConfigNetworkInfo {
            mode: WslNetworkingMode::Nat,
            auto_proxy: true,
            config_exists: false,
        };
    };
    match fs::read_to_string(&path) {
        Ok(content) => {
            let (mode, auto_proxy) = parse_wslconfig_network(&content);
            WslConfigNetworkInfo {
                mode,
                auto_proxy,
                config_exists: true,
            }
        }
        Err(_) => WslConfigNetworkInfo {
            mode: WslNetworkingMode::Nat,
            auto_proxy: true,
            config_exists: false,
        },
    }
}

pub fn normalize_proxy_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return Err("代理地址不能为空".to_string());
    }
    if trimmed.chars().any(char::is_whitespace) {
        return Err("代理地址不能包含空白字符".to_string());
    }

    let with_scheme = if let Some(idx) = trimmed.find("://") {
        let scheme = trimmed[..idx].to_ascii_lowercase();
        let rest = &trimmed[idx + 3..];
        if !matches!(
            scheme.as_str(),
            "http" | "https" | "socks5" | "socks5h" | "socks4" | "socks4a"
        ) {
            return Err(format!("不支持的代理协议：{scheme}"));
        }
        format!("{scheme}://{rest}")
    } else if let Some(rest) = trimmed
        .strip_prefix("socks=")
        .or_else(|| trimmed.strip_prefix("SOCKS="))
    {
        format!("socks5://{}", rest.trim())
    } else {
        format!("http://{trimmed}")
    };

    let (scheme, after_scheme) = with_scheme
        .split_once("://")
        .ok_or_else(|| "代理地址格式无效".to_string())?;
    let authority = after_scheme.split('/').next().unwrap_or(after_scheme);
    if authority.is_empty() {
        return Err("代理地址缺少主机名".to_string());
    }
    let host_port = authority
        .rsplit_once('@')
        .map(|(_, hp)| hp)
        .unwrap_or(authority);

    if host_port.is_empty() {
        return Err("代理地址缺少主机名".to_string());
    }
    if let Some(rest) = host_port.strip_prefix('[') {
        let Some((ipv6_host, after_bracket)) = rest.split_once(']') else {
            return Err("IPv6 代理地址格式无效，缺少 ]".to_string());
        };
        if ipv6_host.is_empty() {
            return Err("代理地址缺少主机名".to_string());
        }
        if let Some(port_str) = after_bracket.strip_prefix(':') {
            validate_port(port_str)?;
        } else if !after_bracket.is_empty() {
            return Err("代理地址端口格式无效".to_string());
        }
    } else if let Some((host, port_str)) = host_port.rsplit_once(':') {
        if host.is_empty() {
            return Err("代理地址缺少主机名".to_string());
        }
        validate_port(port_str)?;
    }

    Ok(format!("{scheme}://{after_scheme}"))
}

fn validate_port(port_str: &str) -> Result<(), String> {
    let port: u16 = port_str
        .parse()
        .map_err(|_| format!("代理端口无效：{port_str}"))?;
    if port == 0 {
        return Err("代理端口必须为 1–65535".to_string());
    }
    Ok(())
}

pub fn parse_wininet_proxy_server(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }

    let candidate = if trimmed.contains('=') {
        let mut https_val: Option<&str> = None;
        let mut http_val: Option<&str> = None;
        let mut socks_val: Option<&str> = None;

        for entry in trimmed.split(';') {
            let entry = entry.trim();
            if entry.is_empty() {
                continue;
            }
            let Some((k, v)) = entry.split_once('=') else {
                continue;
            };
            let key = k.trim().to_ascii_lowercase();
            let val = v.trim();
            if val.is_empty() {
                continue;
            }
            match key.as_str() {
                "https" => https_val = Some(val),
                "http" => http_val = Some(val),
                "socks" | "socks5" => socks_val = Some(val),
                _ => {}
            }
        }

        if let Some(v) = https_val.or(http_val) {
            v.to_string()
        } else if let Some(v) = socks_val {
            if v.contains("://") {
                v.to_string()
            } else {
                format!("socks5://{v}")
            }
        } else {
            return None;
        }
    } else {
        trimmed.to_string()
    };

    normalize_proxy_url(&candidate).ok()
}

#[cfg(windows)]
fn parse_reg_query_value(output: &str, value_name: &str) -> Option<String> {
    for raw_line in output.lines() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with("HKEY_") {
            continue;
        }
        let mut parts = line.split_whitespace();
        let Some(name) = parts.next() else {
            continue;
        };
        if !name.eq_ignore_ascii_case(value_name) {
            continue;
        }
        let Some(reg_type) = parts.next() else {
            continue;
        };
        if !reg_type.starts_with("REG_") {
            continue;
        }
        let Some(type_pos) = line.find(reg_type) else {
            continue;
        };
        let data = line[type_pos + reg_type.len()..].trim();
        if !data.is_empty() {
            return Some(data.to_string());
        }
    }
    None
}

#[cfg(windows)]
fn query_reg_value(key_path: &str, value_name: &str) -> Option<String> {
    let output = hidden_command("reg")
        .args(["query", key_path, "/v", value_name])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout);
    parse_reg_query_value(&text, value_name)
}

#[cfg(windows)]
fn parse_reg_dword(raw: &str) -> Option<u32> {
    let trimmed = raw.trim();
    if let Some(hex) = trimmed
        .strip_prefix("0x")
        .or_else(|| trimmed.strip_prefix("0X"))
    {
        u32::from_str_radix(hex, 16).ok()
    } else {
        trimmed.parse::<u32>().ok()
    }
}

pub fn detect_windows_system_proxy() -> (String, &'static str) {
    #[cfg(windows)]
    {
        const INET_SETTINGS: &str =
            r"HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings";
        let enabled = query_reg_value(INET_SETTINGS, "ProxyEnable")
            .and_then(|v| parse_reg_dword(&v))
            .unwrap_or(0);
        if enabled != 0 {
            if let Some(server_raw) = query_reg_value(INET_SETTINGS, "ProxyServer") {
                if let Some(url) = parse_wininet_proxy_server(&server_raw) {
                    return (url, "wininet");
                }
            }
        }

        const HKCU_ENV: &str = r"HKCU\Environment";
        for name in [
            "HTTPS_PROXY",
            "HTTP_PROXY",
            "ALL_PROXY",
            "https_proxy",
            "http_proxy",
            "all_proxy",
        ] {
            if let Some(raw) = query_reg_value(HKCU_ENV, name) {
                if let Ok(url) = normalize_proxy_url(&raw) {
                    return (url, "env");
                }
            }
        }
    }

    for name in [
        "HTTPS_PROXY",
        "HTTP_PROXY",
        "ALL_PROXY",
        "https_proxy",
        "http_proxy",
        "all_proxy",
    ] {
        if let Ok(raw) = std::env::var(name) {
            if let Ok(url) = normalize_proxy_url(&raw) {
                return (url, "env");
            }
        }
    }

    (String::new(), "none")
}

fn split_authority_parts(url: &str) -> Option<(&str, &str, &str, &str, &str)> {
    let (scheme, after_scheme) = url.split_once("://")?;
    let (authority, path) = match after_scheme.find('/') {
        Some(idx) => (&after_scheme[..idx], &after_scheme[idx..]),
        None => (after_scheme, ""),
    };
    let (userinfo, host_port) = match authority.rsplit_once('@') {
        Some((u, hp)) => (&authority[..u.len() + 1], hp),
        None => ("", authority),
    };
    Some((scheme, userinfo, host_port, path, authority))
}

fn split_host_and_port(host_port: &str) -> (&str, &str) {
    if let Some(rest) = host_port.strip_prefix('[') {
        if let Some(end_bracket) = rest.find(']') {
            let host = &host_port[..end_bracket + 2];
            let port = &host_port[end_bracket + 2..];
            return (host, port);
        }
    }
    if let Some(colon) = host_port.rfind(':') {
        let host = &host_port[..colon];
        let port = &host_port[colon..];
        (host, port)
    } else {
        (host_port, "")
    }
}

pub fn is_loopback_proxy_url(url: &str) -> bool {
    let Some((_, _, host_port, _, _)) = split_authority_parts(url.trim()) else {
        return false;
    };
    let (host, _) = split_host_and_port(host_port);
    let normalized = host
        .trim_start_matches('[')
        .trim_end_matches(']')
        .to_ascii_lowercase();
    matches!(normalized.as_str(), "127.0.0.1" | "localhost" | "::1" | "0.0.0.0")
        || normalized.starts_with("127.")
}

pub fn rewrite_proxy_host(url: &str, new_host: &str) -> String {
    let Some((scheme, userinfo, host_port, path, _)) = split_authority_parts(url.trim()) else {
        return url.to_string();
    };
    let (_, port_suffix) = split_host_and_port(host_port);
    let formatted_host = if new_host.contains(':') && !new_host.starts_with('[') {
        format!("[{new_host}]")
    } else {
        new_host.to_string()
    };
    format!("{scheme}://{userinfo}{formatted_host}{port_suffix}{path}")
}

pub fn merge_mandatory_no_proxy(raw: &str) -> String {
    let mut entries: Vec<String> = Vec::new();
    let mut push_unique = |item: &str| {
        let trimmed = item.trim();
        if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("<local>") {
            return;
        }
        if !entries.iter().any(|e| e.eq_ignore_ascii_case(trimmed)) {
            entries.push(trimmed.to_string());
        }
    };

    for part in raw.split([',', ';']) {
        push_unique(part);
    }
    for required in MANDATORY_NO_PROXY {
        push_unique(required);
    }
    entries.join(",")
}

pub fn to_chromium_bypass_list(no_proxy: &str) -> String {
    let merged = merge_mandatory_no_proxy(no_proxy);
    let mut parts: Vec<String> = merged
        .split(',')
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    if !parts.iter().any(|p| p.eq_ignore_ascii_case("<local>")) {
        parts.push("<local>".to_string());
    }
    parts.join(";")
}

#[cfg(test)]
fn parse_proc_net_route_gateway(content: &str) -> Option<String> {
    for line in content.lines().skip(1) {
        let cols: Vec<&str> = line.split_whitespace().collect();
        if cols.len() < 3 {
            continue;
        }
        if cols[1] != "00000000" {
            continue;
        }
        let hex_gw = cols[2];
        if hex_gw.len() != 8 || hex_gw == "00000000" {
            continue;
        }
        let val = u32::from_str_radix(hex_gw, 16).ok()?;
        let bytes = val.to_le_bytes();
        let ip = Ipv4Addr::new(bytes[0], bytes[1], bytes[2], bytes[3]);
        if !ip.is_unspecified() && !ip.is_loopback() {
            return Some(ip.to_string());
        }
    }
    None
}

pub fn detect_wsl_gateway_ip(distro: &str) -> Result<String, String> {
    let _lease = acquire_wsl_lease(distro);
    // Use `ip route` default gateway with POSIX `/proc/net/route` fallback.
    // Never fall back to `/etc/resolv.conf` (WSL 2.x uses 10.255.255.254 DNS tunnel).
    let script = r#"
gw=$(ip route 2>/dev/null | awk '/^default / {print $3; exit}')
if [ -n "$gw" ]; then
  printf '%s' "$gw"
  exit 0
fi
if [ -r /proc/net/route ]; then
  while read -r iface dest gw_hex _rest; do
    if [ "$dest" = "00000000" ] && [ -n "$gw_hex" ] && [ "$gw_hex" != "00000000" ]; then
      printf '%s\n' "ROUTE:$gw_hex"
      exit 0
    fi
  done < /proc/net/route
fi
"#;
    let out = wsl_run_sh(distro, script, &[])?;
    let trimmed = out.trim();
    if let Some(hex) = trimmed.strip_prefix("ROUTE:") {
        let val = u32::from_str_radix(hex.trim(), 16)
            .map_err(|_| format!("无法解析 WSL 网关十六进制地址：{hex}"))?;
        let bytes = val.to_le_bytes();
        let ip = Ipv4Addr::new(bytes[0], bytes[1], bytes[2], bytes[3]);
        if !ip.is_unspecified() && !ip.is_loopback() {
            return Ok(ip.to_string());
        }
        return Err(format!("检测到无效的 WSL 默认网关：{ip}"));
    }
    let ip = Ipv4Addr::from_str(trimmed)
        .map_err(|_| format!("未能从 WSL ({distro}) 获取有效的默认网关 IPv4 地址：{trimmed}"))?;
    if ip.is_unspecified() || ip.is_loopback() {
        return Err(format!("检测到无效的 WSL 默认网关：{ip}"));
    }
    Ok(ip.to_string())
}

pub fn resolve_effective_proxy_policy(
    global: &ProxyConfig,
    inst: &InstanceProxyConfig,
) -> ResolvedProxyPolicy {
    let base_no_proxy = if global.no_proxy.trim().is_empty() {
        default_no_proxy()
    } else {
        global.no_proxy.clone()
    };

    match inst.mode {
        InstanceProxyMode::Inherit => ResolvedProxyPolicy {
            mode: global.mode.clone(),
            url: global.url.clone(),
            no_proxy: base_no_proxy,
            auto_adapt_wsl_nat: global.auto_adapt_wsl_nat,
        },
        InstanceProxyMode::System => ResolvedProxyPolicy {
            mode: ProxyMode::System,
            url: String::new(),
            no_proxy: if inst.no_proxy.trim().is_empty() {
                base_no_proxy
            } else {
                inst.no_proxy.clone()
            },
            auto_adapt_wsl_nat: global.auto_adapt_wsl_nat,
        },
        InstanceProxyMode::Custom => ResolvedProxyPolicy {
            mode: ProxyMode::Custom,
            url: inst.url.clone(),
            no_proxy: if inst.no_proxy.trim().is_empty() {
                base_no_proxy
            } else {
                inst.no_proxy.clone()
            },
            auto_adapt_wsl_nat: global.auto_adapt_wsl_nat,
        },
        InstanceProxyMode::Direct => ResolvedProxyPolicy {
            mode: ProxyMode::Direct,
            url: String::new(),
            no_proxy: base_no_proxy,
            auto_adapt_wsl_nat: global.auto_adapt_wsl_nat,
        },
    }
}

pub fn resolve_launch_proxy(
    policy: &ResolvedProxyPolicy,
    target_distro: &str,
    system_proxy_url: &str,
    wsl_mode: WslNetworkingMode,
    wsl_gateway_ip: Option<&str>,
) -> LaunchProxyPlan {
    match policy.mode {
        ProxyMode::Direct => LaunchProxyPlan {
            env_remove: ALL_PROXY_ENV_KEYS.iter().map(|s| (*s).to_string()).collect(),
            wslenv_strip: ALL_PROXY_ENV_KEYS.iter().map(|s| (*s).to_string()).collect(),
            cli_args: vec!["--no-proxy-server".to_string()],
            ..LaunchProxyPlan::default()
        },
        ProxyMode::System | ProxyMode::Custom => {
            let raw_win_url = match policy.mode {
                ProxyMode::System => system_proxy_url.trim(),
                ProxyMode::Custom => policy.url.trim(),
                ProxyMode::Direct => unreachable!(),
            };
            if raw_win_url.is_empty() {
                return LaunchProxyPlan::default();
            }
            let win_url = normalize_proxy_url(raw_win_url).unwrap_or_else(|_| raw_win_url.to_string());
            let no_proxy = merge_mandatory_no_proxy(&policy.no_proxy);
            let bypass_list = to_chromium_bypass_list(&no_proxy);
            let is_wsl = !target_distro.trim().is_empty();
            let wsl_url = if is_wsl
                && policy.auto_adapt_wsl_nat
                && wsl_mode == WslNetworkingMode::Nat
                && is_loopback_proxy_url(&win_url)
            {
                if let Some(gw) = wsl_gateway_ip.map(str::trim).filter(|s| !s.is_empty()) {
                    rewrite_proxy_host(&win_url, gw)
                } else {
                    win_url.clone()
                }
            } else {
                win_url.clone()
            };

            let target_env_url = if is_wsl { &wsl_url } else { &win_url };
            let is_socks = target_env_url.to_ascii_lowercase().starts_with("socks");

            // Use ONLY exact uppercase proxy keys for Windows->WSLENV forwarding:
            // adding lowercase duplicates causes WSL to export empty `http_proxy=`,
            // and removing all 8 keys first prevents inherited lowercase Windows keys
            // from keeping their lowercase casing inside Rust's case-insensitive env map.
            let mut env_set = vec![
                ("HTTP_PROXY".to_string(), target_env_url.clone()),
                ("HTTPS_PROXY".to_string(), target_env_url.clone()),
                ("NO_PROXY".to_string(), no_proxy.clone()),
            ];
            let env_remove: Vec<String> = ALL_PROXY_AND_BYPASS_ENV_KEYS
                .iter()
                .map(|s| (*s).to_string())
                .collect();
            let wslenv_strip: Vec<String> = ALL_PROXY_AND_BYPASS_ENV_KEYS
                .iter()
                .map(|s| (*s).to_string())
                .collect();
            let mut wslenv_add = Vec::new();
            if is_wsl {
                wslenv_add.extend([
                    "HTTP_PROXY/u".to_string(),
                    "HTTPS_PROXY/u".to_string(),
                    "NO_PROXY/u".to_string(),
                ]);
            }
            if is_socks {
                env_set.push(("ALL_PROXY".to_string(), target_env_url.clone()));
                if is_wsl {
                    wslenv_add.push("ALL_PROXY/u".to_string());
                }
            }

            let effective_url = if is_wsl {
                wsl_url.clone()
            } else {
                win_url.clone()
            };

            LaunchProxyPlan {
                win_url: win_url.clone(),
                wsl_url,
                effective_url,
                no_proxy,
                env_set,
                env_remove,
                wslenv_add,
                wslenv_strip,
                cli_args: vec![
                    format!("--proxy-server={win_url}"),
                    format!("--proxy-bypass-list={bypass_list}"),
                ],
            }
        }
    }
}

pub fn build_launch_proxy_plan(
    global: &ProxyConfig,
    inst: &InstanceProxyConfig,
    target_distro: &str,
) -> LaunchProxyPlan {
    let policy = resolve_effective_proxy_policy(global, inst);
    let system_proxy_url = if policy.mode == ProxyMode::System {
        detect_windows_system_proxy().0
    } else {
        String::new()
    };
    let is_wsl = !target_distro.trim().is_empty();
    let wsl_mode = if is_wsl {
        detect_wsl_networking_info().mode
    } else {
        WslNetworkingMode::Nat
    };
    let candidate_win_url = match policy.mode {
        ProxyMode::System => system_proxy_url.as_str(),
        ProxyMode::Custom => policy.url.trim(),
        ProxyMode::Direct => "",
    };
    let wsl_gateway_ip = if is_wsl
        && policy.auto_adapt_wsl_nat
        && wsl_mode == WslNetworkingMode::Nat
        && !candidate_win_url.is_empty()
        && is_loopback_proxy_url(candidate_win_url)
    {
        detect_wsl_gateway_ip(target_distro).ok()
    } else {
        None
    };

    resolve_launch_proxy(
        &policy,
        target_distro,
        &system_proxy_url,
        wsl_mode,
        wsl_gateway_ip.as_deref(),
    )
}

pub fn get_proxy_diagnostics(global: &ProxyConfig, distro: Option<&str>) -> ProxyDiagnostics {
    let (system_proxy_url, source) = detect_windows_system_proxy();
    let wsl_info = detect_wsl_networking_info();
    let req_distro = distro.map(str::trim).filter(|s| !s.is_empty());

    // Never wake a stopped WSL distro during passive diagnostics.
    let wsl_gateway_ip = req_distro.and_then(|d| {
        if wsl_info.mode != WslNetworkingMode::Nat {
            return None;
        }
        let (distros, _) = list_wsl_distro_states();
        let is_running = distros
            .into_iter()
            .any(|info| info.name.eq_ignore_ascii_case(d) && info.running);
        if is_running {
            detect_wsl_gateway_ip(d).ok()
        } else {
            None
        }
    });

    let policy = ResolvedProxyPolicy {
        mode: global.mode.clone(),
        url: global.url.clone(),
        no_proxy: global.no_proxy.clone(),
        auto_adapt_wsl_nat: global.auto_adapt_wsl_nat,
    };
    let plan = resolve_launch_proxy(
        &policy,
        req_distro.unwrap_or(""),
        &system_proxy_url,
        wsl_info.mode,
        wsl_gateway_ip.as_deref(),
    );

    ProxyDiagnostics {
        system_proxy_url,
        system_proxy_source: source.to_string(),
        wsl_networking_mode: wsl_info.mode.as_str().to_string(),
        wsl_auto_proxy: wsl_info.auto_proxy,
        wsl_config_exists: wsl_info.config_exists,
        wsl_gateway_ip,
        effective_url: plan.effective_url,
    }
}

fn parse_http_status_code(raw: &str) -> Option<u16> {
    let trimmed = raw.trim();
    if let Ok(code) = trimmed.parse::<u16>() {
        if (100..=599).contains(&code) {
            return Some(code);
        }
    }
    None
}

fn is_http_ok(code: Option<u16>) -> bool {
    matches!(code, Some(200..=399))
}

pub fn is_antigravity_http_reachable(code: Option<u16>) -> bool {
    matches!(code, Some(c) if (200..=499).contains(&c) && c != 407)
}

pub fn parse_curl_code_and_ms(raw: &str) -> (Option<u16>, Option<u64>) {
    let mut parts = raw.split_whitespace();
    let code = parts.next().and_then(parse_http_status_code);
    let ms = parts.next().and_then(|t| {
        let normalized = t.trim().replace(',', ".");
        let secs = normalized.parse::<f64>().ok()?;
        if !secs.is_finite() || secs < 0.0 {
            return None;
        }
        Some((secs * 1000.0).round() as u64)
    });
    (code, ms)
}

pub fn extract_youtube_region_code(html: &str) -> Option<String> {
    let marker = "\"INNERTUBE_CONTEXT_GL\"";
    let mut rest = html;
    while let Some(pos) = rest.find(marker) {
        let after = rest[pos + marker.len()..].trim_start();
        if let Some(after_colon) = after.strip_prefix(':') {
            let value = after_colon.trim_start();
            if let Some(after_quote) = value.strip_prefix('"') {
                let bytes = after_quote.as_bytes();
                if bytes.len() >= 3
                    && bytes[0].is_ascii_alphabetic()
                    && bytes[1].is_ascii_alphabetic()
                    && bytes[2] == b'"'
                {
                    return Some(after_quote[..2].to_ascii_uppercase());
                }
            }
        }
        rest = &rest[pos + marker.len()..];
    }
    None
}

pub fn alpha3_to_alpha2(code: &str) -> Option<&'static str> {
    match code.trim().to_ascii_uppercase().as_str() {
        "USA" => Some("US"),
        "CHN" => Some("CN"),
        "HKG" => Some("HK"),
        "MAC" => Some("MO"),
        "TWN" => Some("TW"),
        "JPN" => Some("JP"),
        "SGP" => Some("SG"),
        "KOR" => Some("KR"),
        "GBR" => Some("GB"),
        "DEU" => Some("DE"),
        "NLD" => Some("NL"),
        "FRA" => Some("FR"),
        "CAN" => Some("CA"),
        "AUS" => Some("AU"),
        "IND" => Some("IN"),
        "BRA" => Some("BR"),
        "CHE" => Some("CH"),
        "SWE" => Some("SE"),
        "FIN" => Some("FI"),
        "NOR" => Some("NO"),
        "POL" => Some("PL"),
        "ITA" => Some("IT"),
        "ESP" => Some("ES"),
        "TUR" => Some("TR"),
        "MYS" => Some("MY"),
        "THA" => Some("TH"),
        "VNM" => Some("VN"),
        "PHL" => Some("PH"),
        "IDN" => Some("ID"),
        "ARE" => Some("AE"),
        "ISR" => Some("IL"),
        "ZAF" => Some("ZA"),
        "ARG" => Some("AR"),
        "MEX" => Some("MX"),
        "NZL" => Some("NZ"),
        "IRL" => Some("IE"),
        "AUT" => Some("AT"),
        "BEL" => Some("BE"),
        "CZE" => Some("CZ"),
        "LUX" => Some("LU"),
        "RUS" => Some("RU"),
        "BLR" => Some("BY"),
        "IRN" => Some("IR"),
        "PRK" => Some("KP"),
        "CUB" => Some("CU"),
        "SYR" => Some("SY"),
        "UKR" => Some("UA"),
        _ => None,
    }
}

pub fn extract_gemini_region_code(html: &str) -> Option<String> {
    let marker = ",2,1,200,\"";
    let mut rest = html;
    while let Some(pos) = rest.find(marker) {
        let after = &rest[pos + marker.len()..];
        let bytes = after.as_bytes();
        if bytes.len() >= 4
            && bytes[0].is_ascii_alphabetic()
            && bytes[1].is_ascii_alphabetic()
            && bytes[2].is_ascii_alphabetic()
            && bytes[3] == b'"'
        {
            if let Some(alpha2) = alpha3_to_alpha2(&after[..3]) {
                return Some(alpha2.to_string());
            }
        }
        rest = &rest[pos + marker.len()..];
    }
    None
}

pub fn is_gemini_region_blocked(html: &str) -> bool {
    let lower = html.to_ascii_lowercase();
    lower.contains("isn't currently supported in your country")
        || lower.contains("not available in your country")
}

pub fn classify_antigravity_region(
    code: Option<&str>,
    explicitly_blocked: bool,
) -> ProxyRegionStatus {
    if let Some(raw) = code {
        let upper = raw.trim().to_ascii_uppercase();
        if upper.len() == 2 && upper.bytes().all(|b| b.is_ascii_alphabetic()) {
            return match upper.as_str() {
                "CN" | "RU" | "BY" | "KP" | "IR" | "CU" | "SY" => ProxyRegionStatus::Unsupported,
                "HK" | "MO" => ProxyRegionStatus::Limited,
                _ => ProxyRegionStatus::Supported,
            };
        }
    }
    if explicitly_blocked {
        ProxyRegionStatus::Unsupported
    } else {
        ProxyRegionStatus::Unknown
    }
}

#[derive(Debug, Default, Clone)]
struct RawProbeOutcome {
    google_ok: bool,
    google_status: Option<u16>,
    google_latency_ms: Option<u64>,
    google_exit: Option<i32>,
    google_err: String,
    agy_reachable: bool,
    agy_status: Option<u16>,
    agy_latency_ms: Option<u64>,
    agy_exit: Option<i32>,
    agy_err: String,
    region_code: Option<String>,
    region_source: String,
    region_blocked: bool,
    total_latency_ms: u64,
}

fn clean_probe_stderr(raw: &str) -> String {
    raw.lines()
        .filter(|l| !l.contains("localhost 代理配置"))
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

fn evaluate_proxy_probe_outcome(
    raw: RawProbeOutcome,
    request_mode: &ProxyMode,
    effective_url: String,
    is_wsl: bool,
    distro: &str,
    wsl_mode: WslNetworkingMode,
    wsl_gateway_ip: Option<String>,
) -> ProxyTestResult {
    let region_code = raw
        .region_code
        .as_deref()
        .map(|s| s.trim().to_ascii_uppercase())
        .filter(|s| s.len() == 2 && s.bytes().all(|b| b.is_ascii_alphabetic()));
    let region_status = classify_antigravity_region(region_code.as_deref(), raw.region_blocked);

    let verdict = if !raw.agy_reachable {
        ProxyCheckStatus::Fail
    } else if region_status == ProxyRegionStatus::Unsupported {
        ProxyCheckStatus::Warn
    } else {
        ProxyCheckStatus::Ok
    };
    let ok = verdict == ProxyCheckStatus::Ok;
    let latency_ms = if raw.agy_reachable {
        raw.agy_latency_ms
            .or(raw.google_latency_ms)
            .unwrap_or(raw.total_latency_ms)
    } else {
        raw.total_latency_ms
    };
    let status_code = raw.google_status.or(raw.agy_status);

    let agy_err = clean_probe_stderr(&raw.agy_err);
    let google_err = clean_probe_stderr(&raw.google_err);

    let message = match verdict {
        ProxyCheckStatus::Ok => format!(
            "Antigravity HTTP {} · 连接正常",
            raw.agy_status.unwrap_or(200)
        ),
        ProxyCheckStatus::Warn => {
            if region_code.as_deref() == Some("CN") {
                "Google 识别地区为 CN（疑似送中）".to_string()
            } else if let Some(ref code) = region_code {
                format!("Google 识别地区为 {code}（不支持）")
            } else {
                "Google 地区受限".to_string()
            }
        }
        ProxyCheckStatus::Fail => {
            if raw.google_ok && !raw.agy_reachable {
                let detail = if !agy_err.is_empty() {
                    format!("：{agy_err}")
                } else if let Some(code) = raw.agy_status {
                    format!("（HTTP {code}）")
                } else {
                    String::new()
                };
                format!("Google 连通，但 Antigravity 后端不可达{detail}")
            } else if agy_err.contains("NO_HTTP_CLIENT") || google_err.contains("NO_HTTP_CLIENT") {
                format!("WSL ({distro}) 未安装 curl / python3 / wget")
            } else if raw.agy_status == Some(407) || status_code == Some(407) {
                "HTTP 407 · 代理需要身份验证".to_string()
            } else if !agy_err.is_empty() {
                agy_err
            } else if !google_err.is_empty() {
                google_err
            } else if let Some(code) = raw.agy_status.or(status_code) {
                format!("HTTP {code}")
            } else {
                "连接失败".to_string()
            }
        }
    };

    let hint = if verdict == ProxyCheckStatus::Fail {
        if raw.google_ok && !raw.agy_reachable {
            "Google 可达但无法连接 cloudcode-pa.googleapis.com；请检查代理分流规则是否遗漏 googleapis.com 域名，或尝试更换节点。".to_string()
        } else if is_wsl {
            let h = build_wsl_failure_hint(
                raw.agy_exit.or(raw.google_exit),
                wsl_mode,
                &effective_url,
            );
            if h.is_empty()
                && (raw.agy_err.contains("NO_HTTP_CLIENT")
                    || raw.google_err.contains("NO_HTTP_CLIENT"))
            {
                "请在 WSL 内安装 curl 后重试测试。".to_string()
            } else {
                h
            }
        } else if effective_url.is_empty() && *request_mode == ProxyMode::Direct {
            "当前为直连模式；如果所在网络需要代理才能访问 Google / Antigravity，请切换为「跟随系统」或「自定义」。".to_string()
        } else if raw.agy_status == Some(407) || raw.google_status == Some(407) {
            "代理服务器返回 407，请检查代理地址中的用户名和密码。".to_string()
        } else {
            "请确认代理客户端正在运行且地址/端口正确。".to_string()
        }
    } else {
        String::new()
    };

    ProxyTestResult {
        ok,
        verdict,
        latency_ms,
        effective_url,
        target_url: ANTIGRAVITY_PROBE_URL.to_string(),
        status_code,
        antigravity_reachable: raw.agy_reachable,
        antigravity_status_code: raw.agy_status,
        antigravity_latency_ms: raw.agy_latency_ms,
        region_code,
        region_status,
        region_source: raw.region_source,
        message,
        hint,
        wsl_networking_mode: wsl_mode.as_str().to_string(),
        wsl_gateway_ip,
    }
}

fn run_windows_curl_status(proxy_url: &str, url: &str) -> Result<(Option<i32>, Option<u16>, Option<u64>, String), String> {
    let mut cmd = hidden_command("curl.exe");
    cmd.args([
        "-sS",
        "-o",
        "NUL",
        "-w",
        "%{http_code} %{time_total}",
        "--max-time",
        "6",
        "--connect-timeout",
        "4",
    ]);
    for key in ALL_PROXY_ENV_KEYS {
        cmd.env_remove(key);
    }
    if proxy_url.is_empty() {
        cmd.args(["--noproxy", "*"]);
    } else {
        cmd.args(["-x", proxy_url]);
    }
    cmd.arg(url);

    let output = cmd
        .output()
        .map_err(|e| format!("无法执行 curl.exe 进行连通性测试：{e}"))?;
    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
    let (status, ms) = parse_curl_code_and_ms(&stdout);
    Ok((output.status.code(), status, ms, stderr))
}

fn run_windows_curl_html(proxy_url: &str, url: &str) -> Option<String> {
    let mut cmd = hidden_command("curl.exe");
    cmd.args([
        "-sS",
        "-L",
        "--max-time",
        "7",
        "--connect-timeout",
        "4",
        "-A",
        PROBE_USER_AGENT,
        "-H",
        "Accept-Language: en-US,en;q=0.9",
        "-H",
        &format!("Cookie: {PROBE_CONSENT_COOKIE}"),
    ]);
    for key in ALL_PROXY_ENV_KEYS {
        cmd.env_remove(key);
    }
    if proxy_url.is_empty() {
        cmd.args(["--noproxy", "*"]);
    } else {
        cmd.args(["-x", proxy_url]);
    }
    cmd.arg(url);

    let output = cmd.output().ok()?;
    if !output.status.success() {
        return None;
    }
    Some(String::from_utf8_lossy(&output.stdout).into_owned())
}

fn parse_wsl_probe_output(stdout: &str, total_latency_ms: u64) -> RawProbeOutcome {
    let mut raw = RawProbeOutcome {
        total_latency_ms,
        ..RawProbeOutcome::default()
    };
    let mut google_out = String::new();
    let mut agy_out = String::new();
    let mut region_code_raw = String::new();

    for line in stdout.lines() {
        if let Some(v) = line.strip_prefix("GOOGLE_EXIT=") {
            raw.google_exit = v.trim().parse::<i32>().ok();
        } else if let Some(v) = line.strip_prefix("GOOGLE_OUT=") {
            google_out = v.trim().to_string();
        } else if let Some(v) = line.strip_prefix("GOOGLE_ERR=") {
            raw.google_err = v.trim().to_string();
        } else if let Some(v) = line.strip_prefix("AGY_EXIT=") {
            raw.agy_exit = v.trim().parse::<i32>().ok();
        } else if let Some(v) = line.strip_prefix("AGY_OUT=") {
            agy_out = v.trim().to_string();
        } else if let Some(v) = line.strip_prefix("AGY_ERR=") {
            raw.agy_err = v.trim().to_string();
        } else if let Some(v) = line.strip_prefix("REGION_SRC=") {
            raw.region_source = v.trim().to_string();
        } else if let Some(v) = line.strip_prefix("REGION_CODE=") {
            region_code_raw = v.trim().to_string();
        } else if let Some(v) = line.strip_prefix("REGION_BLOCKED=") {
            raw.region_blocked = v.trim() == "1";
        }
    }

    let (google_status, google_ms) = parse_curl_code_and_ms(&google_out);
    raw.google_status = google_status;
    raw.google_latency_ms = google_ms;
    raw.google_ok = raw.google_exit == Some(0) && is_http_ok(google_status);

    let (agy_status, agy_ms) = parse_curl_code_and_ms(&agy_out);
    raw.agy_status = agy_status;
    raw.agy_latency_ms = agy_ms;
    raw.agy_reachable = raw.agy_exit == Some(0) && is_antigravity_http_reachable(agy_status);

    if !region_code_raw.is_empty() {
        let normalized = if region_code_raw.len() == 3 {
            alpha3_to_alpha2(&region_code_raw).map(|s| s.to_string())
        } else if region_code_raw.len() == 2
            && region_code_raw.bytes().all(|b| b.is_ascii_alphabetic())
        {
            Some(region_code_raw.to_ascii_uppercase())
        } else {
            None
        };
        raw.region_code = normalized;
    }

    raw
}

fn build_wsl_failure_hint(
    exit_code: Option<i32>,
    wsl_mode: WslNetworkingMode,
    effective_url: &str,
) -> String {
    if wsl_mode == WslNetworkingMode::Nat {
        match exit_code {
            Some(7) | Some(28) | Some(56) => {
                if !effective_url.is_empty() && is_loopback_proxy_url(effective_url) {
                    return "WSL NAT 模式无法通过 127.0.0.1 访问宿主机代理；请开启「WSL NAT 自动网关映射」，或在 ~/.wslconfig 中启用 networkingMode=mirrored。".to_string();
                }
                return "请确认宿主机代理软件已开启「允许局域网连接 (Allow LAN)」、Windows 防火墙已放行代理端口，或改用 ~/.wslconfig 的 networkingMode=mirrored 模式。".to_string();
            }
            _ => {}
        }
    }
    String::new()
}

pub fn test_proxy_connection(request: &TestProxyRequest) -> Result<ProxyTestResult, String> {
    if request.mode == ProxyMode::Custom {
        normalize_proxy_url(&request.url)?;
    }

    let distro = request
        .distro
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("");
    let is_wsl = !distro.is_empty();

    let (system_proxy_url, _) = if request.mode == ProxyMode::System {
        detect_windows_system_proxy()
    } else {
        (String::new(), "none")
    };
    let wsl_info = detect_wsl_networking_info();
    let policy = ResolvedProxyPolicy {
        mode: request.mode.clone(),
        url: if request.mode == ProxyMode::Custom {
            normalize_proxy_url(&request.url)?
        } else {
            String::new()
        },
        no_proxy: if request.no_proxy.trim().is_empty() {
            default_no_proxy()
        } else {
            request.no_proxy.clone()
        },
        auto_adapt_wsl_nat: request.auto_adapt_wsl_nat,
    };

    let candidate_win_url = match policy.mode {
        ProxyMode::System => system_proxy_url.as_str(),
        ProxyMode::Custom => policy.url.as_str(),
        ProxyMode::Direct => "",
    };

    let _lease = if is_wsl {
        Some(acquire_wsl_lease(distro))
    } else {
        None
    };

    let wsl_gateway_ip = if is_wsl
        && policy.auto_adapt_wsl_nat
        && wsl_info.mode == WslNetworkingMode::Nat
        && !candidate_win_url.is_empty()
        && is_loopback_proxy_url(candidate_win_url)
    {
        detect_wsl_gateway_ip(distro).ok()
    } else {
        None
    };

    let plan = resolve_launch_proxy(
        &policy,
        distro,
        &system_proxy_url,
        wsl_info.mode,
        wsl_gateway_ip.as_deref(),
    );

    let start = Instant::now();
    if !is_wsl {
        let proxy_url = plan.effective_url.as_str();
        let (google_res, agy_res, region_res) = std::thread::scope(|s| {
            let h_google = s.spawn(|| run_windows_curl_status(proxy_url, TEST_TARGET_URL));
            let h_agy = s.spawn(|| run_windows_curl_status(proxy_url, ANTIGRAVITY_PROBE_URL));
            let h_region = s.spawn(|| {
                if let Some(yt_html) = run_windows_curl_html(proxy_url, YOUTUBE_REGION_PROBE_URL) {
                    if let Some(code) = extract_youtube_region_code(&yt_html) {
                        return (Some(code), "youtube".to_string(), false);
                    }
                }
                if let Some(gm_html) = run_windows_curl_html(proxy_url, GEMINI_REGION_PROBE_URL) {
                    let blocked = is_gemini_region_blocked(&gm_html);
                    if let Some(code) = extract_gemini_region_code(&gm_html) {
                        return (Some(code), "gemini".to_string(), blocked);
                    }
                    if blocked {
                        return (None, "gemini".to_string(), true);
                    }
                }
                (None, String::new(), false)
            });

            (
                h_google.join().unwrap_or_else(|_| Err("Google 探测线程异常".to_string())),
                h_agy.join().unwrap_or_else(|_| Err("Antigravity 探测线程异常".to_string())),
                h_region.join().unwrap_or((None, String::new(), false)),
            )
        });

        let (g_exit, g_status, g_ms, g_err) = google_res?;
        let (a_exit, a_status, a_ms, a_err) = agy_res?;
        let (region_code, region_source, region_blocked) = region_res;
        let total_latency_ms = start.elapsed().as_millis() as u64;

        let raw = RawProbeOutcome {
            google_ok: g_exit == Some(0) && is_http_ok(g_status),
            google_status: g_status,
            google_latency_ms: g_ms,
            google_exit: g_exit,
            google_err: g_err,
            agy_reachable: a_exit == Some(0) && is_antigravity_http_reachable(a_status),
            agy_status: a_status,
            agy_latency_ms: a_ms,
            agy_exit: a_exit,
            agy_err: a_err,
            region_code,
            region_source,
            region_blocked,
            total_latency_ms,
        };

        return Ok(evaluate_proxy_probe_outcome(
            raw,
            &request.mode,
            plan.effective_url,
            false,
            "",
            wsl_info.mode,
            None,
        ));
    }

    let script = r#"
export LC_ALL=C
unset HTTP_PROXY HTTPS_PROXY ALL_PROXY http_proxy https_proxy all_proxy NO_PROXY no_proxy
proxy="$1"
google_url="$2"
agy_url="$3"
yt_url="$4"
gemini_url="$5"
ua='Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

tmp=$(mktemp -d 2>/dev/null || echo "/tmp/agy-proxy-$$")
mkdir -p "$tmp"
trap 'rm -rf "$tmp"' EXIT

sanitize_line() {
  tr '\r\n' ' ' < "$1" 2>/dev/null | sed 's/  */ /g; s/^ //; s/ $//'
}

if command -v curl >/dev/null 2>&1; then
  (
    if [ -n "$proxy" ]; then
      curl -sS -o /dev/null -w '%{http_code} %{time_total}' --max-time 6 --connect-timeout 4 -x "$proxy" "$google_url" > "$tmp/g.out" 2> "$tmp/g.err"
    else
      curl -sS -o /dev/null -w '%{http_code} %{time_total}' --max-time 6 --connect-timeout 4 --noproxy '*' "$google_url" > "$tmp/g.out" 2> "$tmp/g.err"
    fi
    echo $? > "$tmp/g.exit"
  ) &

  (
    if [ -n "$proxy" ]; then
      curl -sS -o /dev/null -w '%{http_code} %{time_total}' --max-time 6 --connect-timeout 4 -x "$proxy" "$agy_url" > "$tmp/a.out" 2> "$tmp/a.err"
    else
      curl -sS -o /dev/null -w '%{http_code} %{time_total}' --max-time 6 --connect-timeout 4 --noproxy '*' "$agy_url" > "$tmp/a.out" 2> "$tmp/a.err"
    fi
    echo $? > "$tmp/a.exit"
  ) &

  (
    rsrc=""
    rcode=""
    rblk="0"
    if [ -n "$proxy" ]; then
      curl -sS -L --max-time 7 --connect-timeout 4 -A "$ua" -H 'Accept-Language: en-US,en;q=0.9' -H 'Cookie: SOCS=CAI' -x "$proxy" "$yt_url" -o "$tmp/yt.html" 2>/dev/null
    else
      curl -sS -L --max-time 7 --connect-timeout 4 -A "$ua" -H 'Accept-Language: en-US,en;q=0.9' -H 'Cookie: SOCS=CAI' --noproxy '*' "$yt_url" -o "$tmp/yt.html" 2>/dev/null
    fi
    if [ -s "$tmp/yt.html" ]; then
      rcode=$(grep -oE '"INNERTUBE_CONTEXT_GL"[[:space:]]*:[[:space:]]*"[A-Za-z]{2}"' "$tmp/yt.html" 2>/dev/null | head -n 1 | sed 's/.*"\([A-Za-z][A-Za-z]\)"$/\1/')
      if [ -n "$rcode" ]; then
        rsrc="youtube"
      fi
    fi
    if [ -z "$rcode" ]; then
      if [ -n "$proxy" ]; then
        curl -sS -L --max-time 7 --connect-timeout 4 -A "$ua" -H 'Accept-Language: en-US,en;q=0.9' -H 'Cookie: SOCS=CAI' -x "$proxy" "$gemini_url" -o "$tmp/gm.html" 2>/dev/null
      else
        curl -sS -L --max-time 7 --connect-timeout 4 -A "$ua" -H 'Accept-Language: en-US,en;q=0.9' -H 'Cookie: SOCS=CAI' --noproxy '*' "$gemini_url" -o "$tmp/gm.html" 2>/dev/null
      fi
      if [ -s "$tmp/gm.html" ]; then
        if grep -qiE "isn't currently supported in your country|not available in your country" "$tmp/gm.html" 2>/dev/null; then
          rblk="1"
          rsrc="gemini"
        fi
        rcode=$(grep -oE ',2,1,200,"[A-Za-z]{3}"' "$tmp/gm.html" 2>/dev/null | head -n 1 | sed 's/.*,2,1,200,"\([A-Za-z]*\)"/\1/')
        if [ -n "$rcode" ]; then
          rsrc="gemini"
        fi
      fi
    fi
    printf 'REGION_SRC=%s\nREGION_CODE=%s\nREGION_BLOCKED=%s\n' "$rsrc" "$rcode" "$rblk" > "$tmp/r.out"
  ) &

  wait
  printf 'GOOGLE_EXIT=%s\n' "$(cat "$tmp/g.exit" 2>/dev/null)"
  printf 'GOOGLE_OUT=%s\n' "$(sanitize_line "$tmp/g.out")"
  printf 'GOOGLE_ERR=%s\n' "$(sanitize_line "$tmp/g.err")"
  printf 'AGY_EXIT=%s\n' "$(cat "$tmp/a.exit" 2>/dev/null)"
  printf 'AGY_OUT=%s\n' "$(sanitize_line "$tmp/a.out")"
  printf 'AGY_ERR=%s\n' "$(sanitize_line "$tmp/a.err")"
  cat "$tmp/r.out" 2>/dev/null
elif command -v python3 >/dev/null 2>&1; then
  python3 - "$proxy" "$google_url" "$agy_url" "$yt_url" "$gemini_url" "$ua" <<'PY'
import concurrent.futures, re, sys, time, urllib.error, urllib.request

proxy, google_url, agy_url, yt_url, gemini_url, ua = sys.argv[1:7]

def make_opener():
    handler = urllib.request.ProxyHandler({"http": proxy, "https": proxy} if proxy else {})
    return urllib.request.build_opener(handler)

def clean(s):
    return " ".join(str(s).splitlines()).strip()

def probe_status(url):
    t0 = time.monotonic()
    req = urllib.request.Request(url, method="GET", headers={"User-Agent": ua})
    try:
        with make_opener().open(req, timeout=6) as resp:
            return 0, f"{resp.status} {time.monotonic() - t0:.3f}", ""
    except urllib.error.HTTPError as e:
        return 0, f"{e.code} {time.monotonic() - t0:.3f}", ""
    except Exception as e:
        return 7, "", clean(e)

def probe_region():
    headers = {
        "User-Agent": ua,
        "Accept-Language": "en-US,en;q=0.9",
        "Cookie": "SOCS=CAI",
    }
    try:
        req = urllib.request.Request(yt_url, method="GET", headers=headers)
        with make_opener().open(req, timeout=7) as resp:
            html = resp.read(2_000_000).decode("utf-8", "ignore")
            m = re.search(r'"INNERTUBE_CONTEXT_GL"\s*:\s*"([A-Za-z]{2})"', html)
            if m:
                return "youtube", m.group(1).upper(), "0"
    except Exception:
        pass
    try:
        req = urllib.request.Request(gemini_url, method="GET", headers=headers)
        with make_opener().open(req, timeout=7) as resp:
            html = resp.read(2_000_000).decode("utf-8", "ignore")
            lower = html.lower()
            blk = "1" if ("isn't currently supported in your country" in lower or "not available in your country" in lower) else "0"
            m = re.search(r',2,1,200,"([A-Za-z]{3})"', html)
            if m:
                return "gemini", m.group(1).upper(), blk
            if blk == "1":
                return "gemini", "", "1"
    except Exception:
        pass
    return "", "", "0"

with concurrent.futures.ThreadPoolExecutor(max_workers=3) as ex:
    fg = ex.submit(probe_status, google_url)
    fa = ex.submit(probe_status, agy_url)
    fr = ex.submit(probe_region)
    g_exit, g_out, g_err = fg.result()
    a_exit, a_out, a_err = fa.result()
    r_src, r_code, r_blk = fr.result()

print(f"GOOGLE_EXIT={g_exit}")
print(f"GOOGLE_OUT={g_out}")
print(f"GOOGLE_ERR={g_err}")
print(f"AGY_EXIT={a_exit}")
print(f"AGY_OUT={a_out}")
print(f"AGY_ERR={a_err}")
print(f"REGION_SRC={r_src}")
print(f"REGION_CODE={r_code}")
print(f"REGION_BLOCKED={r_blk}")
PY
elif command -v wget >/dev/null 2>&1; then
  wget_status() {
    url="$1"
    prefix="$2"
    if [ -n "$proxy" ]; then
      code=$(http_proxy="$proxy" https_proxy="$proxy" wget -q -O /dev/null --timeout=6 --server-response "$url" 2>&1 | awk '/^  HTTP\// {code=$2} END {if (code) printf "%s", code}')
    else
      code=$(wget --no-proxy -q -O /dev/null --timeout=6 --server-response "$url" 2>&1 | awk '/^  HTTP\// {code=$2} END {if (code) printf "%s", code}')
    fi
    if [ -n "$code" ]; then
      printf '%s_EXIT=0\n%s_OUT=%s\n%s_ERR=\n' "$prefix" "$prefix" "$code" "$prefix"
    else
      printf '%s_EXIT=7\n%s_OUT=\n%s_ERR=wget failed\n' "$prefix" "$prefix" "$prefix"
    fi
  }
  wget_status "$google_url" "GOOGLE"
  wget_status "$agy_url" "AGY"
  printf 'REGION_SRC=\nREGION_CODE=\nREGION_BLOCKED=0\n'
else
  echo "NO_HTTP_CLIENT" >&2
  exit 127
fi
"#;

    let clean_script = script.replace('\r', "");
    let mut cmd = hidden_command("wsl.exe");
    cmd.args([
        "-d",
        distro,
        "--exec",
        "sh",
        "-c",
        &clean_script,
        "_",
        &plan.effective_url,
        TEST_TARGET_URL,
        ANTIGRAVITY_PROBE_URL,
        YOUTUBE_REGION_PROBE_URL,
        GEMINI_REGION_PROBE_URL,
    ]);
    let output = cmd
        .output()
        .map_err(|e| format!("无法在 WSL ({distro}) 中执行连通性测试：{e}"))?;
    let total_latency_ms = start.elapsed().as_millis() as u64;
    let stdout = String::from_utf8_lossy(&output.stdout).to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();

    if stderr.contains("NO_HTTP_CLIENT") || (!output.status.success() && stdout.trim().is_empty()) {
        let raw = RawProbeOutcome {
            google_exit: output.status.code(),
            google_err: stderr.clone(),
            agy_exit: output.status.code(),
            agy_err: stderr,
            total_latency_ms,
            ..RawProbeOutcome::default()
        };
        return Ok(evaluate_proxy_probe_outcome(
            raw,
            &request.mode,
            plan.effective_url,
            true,
            distro,
            wsl_info.mode,
            wsl_gateway_ip,
        ));
    }

    let raw = parse_wsl_probe_output(&stdout, total_latency_ms);
    Ok(evaluate_proxy_probe_outcome(
        raw,
        &request.mode,
        plan.effective_url,
        true,
        distro,
        wsl_info.mode,
        wsl_gateway_ip,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_wslconfig_networking_mode_and_autoproxy() {
        assert_eq!(
            parse_wslconfig_network("[wsl2]\nnetworkingMode=mirrored\nautoProxy=false\n"),
            (WslNetworkingMode::Mirrored, false)
        );
        assert_eq!(
            parse_wslconfig_network("# comment\n[general]\nnetworkingMode=mirrored\n[WSL2]\nnetworkingMode = NAT ; inline\n"),
            (WslNetworkingMode::Nat, true)
        );
        assert_eq!(
            parse_wslconfig_network("[wsl2]\nmemory=8GB\n"),
            (WslNetworkingMode::Nat, true)
        );
    }

    #[test]
    fn parses_wininet_proxy_server_variants() {
        assert_eq!(
            parse_wininet_proxy_server("127.0.0.1:7897"),
            Some("http://127.0.0.1:7897".to_string())
        );
        assert_eq!(
            parse_wininet_proxy_server("http://127.0.0.1:7890"),
            Some("http://127.0.0.1:7890".to_string())
        );
        assert_eq!(
            parse_wininet_proxy_server("http=127.0.0.1:1080;https=127.0.0.1:1081;ftp=127.0.0.1:1082"),
            Some("http://127.0.0.1:1081".to_string())
        );
        assert_eq!(
            parse_wininet_proxy_server("socks=127.0.0.1:10808"),
            Some("socks5://127.0.0.1:10808".to_string())
        );
        assert_eq!(parse_wininet_proxy_server("   "), None);
    }

    #[test]
    fn normalizes_and_validates_proxy_urls() {
        assert_eq!(
            normalize_proxy_url("127.0.0.1:7897").unwrap(),
            "http://127.0.0.1:7897"
        );
        assert_eq!(
            normalize_proxy_url("SOCKS5://user:pass@127.0.0.1:1080/").unwrap(),
            "socks5://user:pass@127.0.0.1:1080"
        );
        assert_eq!(
            normalize_proxy_url("http://[::1]:7897").unwrap(),
            "http://[::1]:7897"
        );
        assert!(normalize_proxy_url("").is_err());
        assert!(normalize_proxy_url("ftp://127.0.0.1:21").is_err());
        assert!(normalize_proxy_url("http://127.0.0.1:99999").is_err());
        assert!(normalize_proxy_url("http://127.0.0.1:0").is_err());
    }

    #[test]
    fn detects_loopback_and_rewrites_only_host() {
        assert!(is_loopback_proxy_url("http://127.0.0.1:7897"));
        assert!(is_loopback_proxy_url("http://localhost:7897"));
        assert!(is_loopback_proxy_url("socks5://user:pass@[::1]:1080"));
        assert!(is_loopback_proxy_url("http://0.0.0.0:7897"));
        assert!(!is_loopback_proxy_url("http://192.168.1.5:7897"));
        assert!(!is_loopback_proxy_url("http://proxy.example.com:8080"));

        assert_eq!(
            rewrite_proxy_host("http://127.0.0.1:7897", "172.17.48.1"),
            "http://172.17.48.1:7897"
        );
        assert_eq!(
            rewrite_proxy_host("socks5://alice:s3cr3t@localhost:1080/sub", "172.17.48.1"),
            "socks5://alice:s3cr3t@172.17.48.1:1080/sub"
        );
        assert_eq!(
            rewrite_proxy_host("http://[::1]:7897", "172.17.48.1"),
            "http://172.17.48.1:7897"
        );
    }

    #[test]
    fn merges_mandatory_no_proxy_and_formats_chromium_bypass() {
        let merged = merge_mandatory_no_proxy("*.corp.local; localhost; <local>;10.0.0.0/8");
        assert_eq!(merged, "*.corp.local,localhost,10.0.0.0/8,127.0.0.1,::1");
        assert_eq!(
            to_chromium_bypass_list("*.corp.local"),
            "*.corp.local;localhost;127.0.0.1;::1;<local>"
        );
    }

    #[test]
    fn parses_proc_net_route_gateway_hex() {
        let sample = "\
Iface\tDestination\tGateway \tFlags\tRefCnt\tUse\tMetric\tMask\t\tMTU\tWindow\tIRTT
eth0\t00000000\t013011AC\t0003\t0\t0\t0\t00000000\t0\t0\t0
eth0\t003011AC\t00000000\t0001\t0\t0\t0\t00F0FFFF\t0\t0\t0
";
        assert_eq!(
            parse_proc_net_route_gateway(sample),
            Some("172.17.48.1".to_string())
        );
    }

    #[test]
    fn resolves_launch_proxy_matrix_for_windows_and_wsl() {
        let win_sys = ResolvedProxyPolicy {
            mode: ProxyMode::System,
            url: String::new(),
            no_proxy: "localhost,127.0.0.1,::1".to_string(),
            auto_adapt_wsl_nat: true,
        };
        let win_plan = resolve_launch_proxy(
            &win_sys,
            "",
            "http://127.0.0.1:7897",
            WslNetworkingMode::Nat,
            None,
        );
        assert_eq!(win_plan.effective_url, "http://127.0.0.1:7897");
        assert!(win_plan.wslenv_add.is_empty());
        assert!(win_plan
            .cli_args
            .contains(&"--proxy-server=http://127.0.0.1:7897".to_string()));
        assert!(!win_plan.env_set.iter().any(|(k, _)| k == "ALL_PROXY"));

        // WSL NAT with loopback rewrite: Windows CLI keeps 127.0.0.1, WSLENV gets gateway IP
        let wsl_nat_plan = resolve_launch_proxy(
            &win_sys,
            "archlinux",
            "http://127.0.0.1:7897",
            WslNetworkingMode::Nat,
            Some("172.17.48.1"),
        );
        assert_eq!(wsl_nat_plan.win_url, "http://127.0.0.1:7897");
        assert_eq!(wsl_nat_plan.wsl_url, "http://172.17.48.1:7897");
        assert_eq!(wsl_nat_plan.effective_url, "http://172.17.48.1:7897");
        assert!(wsl_nat_plan
            .cli_args
            .contains(&"--proxy-server=http://127.0.0.1:7897".to_string()));
        assert!(wsl_nat_plan.wslenv_add.contains(&"HTTPS_PROXY/u".to_string()));
        assert!(wsl_nat_plan.wslenv_add.contains(&"NO_PROXY/u".to_string()));
        assert!(!wsl_nat_plan.env_set.iter().any(|(k, _)| k == "http_proxy"));
        assert!(!wsl_nat_plan.wslenv_add.iter().any(|k| k == "http_proxy/u"));
        assert!(wsl_nat_plan.env_remove.contains(&"http_proxy".to_string()));
        assert!(wsl_nat_plan.wslenv_strip.contains(&"http_proxy".to_string()));
        assert!(wsl_nat_plan.wslenv_strip.contains(&"no_proxy".to_string()));

        // WSL NAT with auto_adapt_wsl_nat=false keeps loopback
        let no_adapt = ResolvedProxyPolicy {
            auto_adapt_wsl_nat: false,
            ..win_sys.clone()
        };
        let wsl_no_adapt = resolve_launch_proxy(
            &no_adapt,
            "archlinux",
            "http://127.0.0.1:7897",
            WslNetworkingMode::Nat,
            Some("172.17.48.1"),
        );
        assert_eq!(wsl_no_adapt.effective_url, "http://127.0.0.1:7897");

        // WSL NAT with non-loopback proxy passes through unchanged
        let remote_proxy = ResolvedProxyPolicy {
            mode: ProxyMode::Custom,
            url: "http://192.168.10.2:7897".to_string(),
            no_proxy: "".to_string(),
            auto_adapt_wsl_nat: true,
        };
        let wsl_remote = resolve_launch_proxy(
            &remote_proxy,
            "archlinux",
            "",
            WslNetworkingMode::Nat,
            Some("172.17.48.1"),
        );
        assert_eq!(wsl_remote.effective_url, "http://192.168.10.2:7897");
        assert!(wsl_remote.no_proxy.contains("127.0.0.1"));

        // WSL Mirrored keeps 127.0.0.1
        let wsl_mirrored = resolve_launch_proxy(
            &win_sys,
            "archlinux",
            "http://127.0.0.1:7897",
            WslNetworkingMode::Mirrored,
            Some("172.17.48.1"),
        );
        assert_eq!(wsl_mirrored.effective_url, "http://127.0.0.1:7897");

        // SOCKS5 adds ALL_PROXY / all_proxy
        let socks = ResolvedProxyPolicy {
            mode: ProxyMode::Custom,
            url: "socks5://127.0.0.1:10808".to_string(),
            no_proxy: "localhost".to_string(),
            auto_adapt_wsl_nat: true,
        };
        let wsl_socks = resolve_launch_proxy(
            &socks,
            "Ubuntu",
            "",
            WslNetworkingMode::Nat,
            Some("172.17.48.1"),
        );
        assert_eq!(wsl_socks.effective_url, "socks5://172.17.48.1:10808");
        assert!(wsl_socks.env_set.iter().any(|(k, _)| k == "ALL_PROXY"));
        assert!(!wsl_socks.env_set.iter().any(|(k, _)| k == "all_proxy"));
        assert!(wsl_socks.wslenv_add.contains(&"ALL_PROXY/u".to_string()));
        assert!(!wsl_socks.wslenv_add.iter().any(|k| k == "all_proxy/u"));

        // Direct clears proxy env vars & WSLENV keys and passes --no-proxy-server
        let direct = ResolvedProxyPolicy {
            mode: ProxyMode::Direct,
            url: String::new(),
            no_proxy: String::new(),
            auto_adapt_wsl_nat: true,
        };
        let direct_plan = resolve_launch_proxy(
            &direct,
            "archlinux",
            "http://127.0.0.1:7897",
            WslNetworkingMode::Nat,
            Some("172.17.48.1"),
        );
        assert!(direct_plan.env_remove.contains(&"HTTPS_PROXY".to_string()));
        assert!(direct_plan.wslenv_strip.contains(&"http_proxy".to_string()));
        assert_eq!(direct_plan.cli_args, vec!["--no-proxy-server".to_string()]);
    }

    #[test]
    fn resolves_instance_proxy_inheritance_and_overrides() {
        let global = ProxyConfig {
            mode: ProxyMode::Custom,
            url: "http://127.0.0.1:7897".to_string(),
            no_proxy: "localhost,127.0.0.1,::1,*.local".to_string(),
            auto_adapt_wsl_nat: true,
        };
        let inherited = resolve_effective_proxy_policy(&global, &InstanceProxyConfig::default());
        assert_eq!(inherited.mode, ProxyMode::Custom);
        assert_eq!(inherited.url, "http://127.0.0.1:7897");
        assert!(inherited.auto_adapt_wsl_nat);

        let direct = resolve_effective_proxy_policy(
            &global,
            &InstanceProxyConfig {
                mode: InstanceProxyMode::Direct,
                url: String::new(),
                no_proxy: String::new(),
            },
        );
        assert_eq!(direct.mode, ProxyMode::Direct);

        let custom = resolve_effective_proxy_policy(
            &global,
            &InstanceProxyConfig {
                mode: InstanceProxyMode::Custom,
                url: "http://127.0.0.1:10809".to_string(),
                no_proxy: String::new(),
            },
        );
        assert_eq!(custom.mode, ProxyMode::Custom);
        assert_eq!(custom.url, "http://127.0.0.1:10809");
        assert_eq!(custom.no_proxy, global.no_proxy);
    }

    #[cfg(windows)]
    #[test]
    fn parses_reg_query_dword_and_sz_lines() {
        let out = "\r\nHKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings\r\n    ProxyEnable    REG_DWORD    0x1\r\n    ProxyServer    REG_SZ    127.0.0.1:7897\r\n";
        assert_eq!(parse_reg_query_value(out, "ProxyEnable"), Some("0x1".into()));
        assert_eq!(parse_reg_dword("0x1"), Some(1));
        assert_eq!(
            parse_reg_query_value(out, "ProxyServer"),
            Some("127.0.0.1:7897".into())
        );
    }

    #[test]
    fn parses_curl_status_and_latency_variants() {
        assert_eq!(parse_curl_code_and_ms("404 0.215"), (Some(404), Some(215)));
        assert_eq!(parse_curl_code_and_ms("204 0,089"), (Some(204), Some(89)));
        assert_eq!(parse_curl_code_and_ms("204"), (Some(204), None));
        assert_eq!(parse_curl_code_and_ms("000 0.000"), (None, Some(0)));
        assert_eq!(parse_curl_code_and_ms(""), (None, None));
    }

    #[test]
    fn evaluates_antigravity_http_reachability() {
        assert!(is_antigravity_http_reachable(Some(200)));
        assert!(is_antigravity_http_reachable(Some(401)));
        assert!(is_antigravity_http_reachable(Some(403)));
        assert!(is_antigravity_http_reachable(Some(404)));
        assert!(!is_antigravity_http_reachable(Some(407)));
        assert!(!is_antigravity_http_reachable(Some(502)));
        assert!(!is_antigravity_http_reachable(Some(503)));
        assert!(!is_antigravity_http_reachable(None));
    }

    #[test]
    fn extracts_and_classifies_google_region_codes() {
        assert_eq!(
            extract_youtube_region_code(r#"{"INNERTUBE_CONTEXT_GL":"US","other":1}"#),
            Some("US".to_string())
        );
        assert_eq!(
            extract_youtube_region_code(r#"{"INNERTUBE_CONTEXT_GL" : "cn"}"#),
            Some("CN".to_string())
        );
        assert_eq!(
            extract_youtube_region_code(r#"{"INNERTUBE_CONTEXT_GL":"HK"}"#),
            Some("HK".to_string())
        );
        assert_eq!(extract_youtube_region_code(r#"{"INNERTUBE_CONTEXT_GL":"USA"}"#), None);
        assert_eq!(extract_youtube_region_code("<html>no marker</html>"), None);

        assert_eq!(
            extract_gemini_region_code(r#"[[null,2,1,200,"USA"]]"#),
            Some("US".to_string())
        );
        assert_eq!(
            extract_gemini_region_code(r#"foo,2,1,200,"CHN",bar"#),
            Some("CN".to_string())
        );
        assert_eq!(
            extract_gemini_region_code(r#"foo,2,1,200,"HKG",bar"#),
            Some("HK".to_string())
        );
        assert_eq!(
            extract_gemini_region_code(r#"foo,2,1,200,"JPN",bar"#),
            Some("JP".to_string())
        );
        assert_eq!(extract_gemini_region_code("<html>no marker</html>"), None);

        assert!(is_gemini_region_blocked("Gemini isn't currently supported in your country."));
        assert!(is_gemini_region_blocked("Service is NOT AVAILABLE in your country"));
        assert!(!is_gemini_region_blocked("Welcome to Gemini"));

        assert_eq!(
            classify_antigravity_region(Some("US"), false),
            ProxyRegionStatus::Supported
        );
        assert_eq!(
            classify_antigravity_region(Some("jp"), false),
            ProxyRegionStatus::Supported
        );
        assert_eq!(
            classify_antigravity_region(Some("HK"), false),
            ProxyRegionStatus::Limited
        );
        assert_eq!(
            classify_antigravity_region(Some("MO"), false),
            ProxyRegionStatus::Limited
        );
        assert_eq!(
            classify_antigravity_region(Some("CN"), false),
            ProxyRegionStatus::Unsupported
        );
        assert_eq!(
            classify_antigravity_region(Some("RU"), false),
            ProxyRegionStatus::Unsupported
        );
        assert_eq!(
            classify_antigravity_region(Some("IR"), false),
            ProxyRegionStatus::Unsupported
        );
        assert_eq!(
            classify_antigravity_region(None, true),
            ProxyRegionStatus::Unsupported
        );
        assert_eq!(
            classify_antigravity_region(None, false),
            ProxyRegionStatus::Unknown
        );
    }

    #[test]
    fn parses_wsl_probe_output_and_normalizes_gemini_alpha3() {
        let sample = "\
GOOGLE_EXIT=0
GOOGLE_OUT=204 0.112
GOOGLE_ERR=
AGY_EXIT=0
AGY_OUT=404 0.238
AGY_ERR=
REGION_SRC=gemini
REGION_CODE=CHN
REGION_BLOCKED=1
";
        let raw = parse_wsl_probe_output(sample, 1450);
        assert!(raw.google_ok);
        assert_eq!(raw.google_status, Some(204));
        assert_eq!(raw.google_latency_ms, Some(112));
        assert!(raw.agy_reachable);
        assert_eq!(raw.agy_status, Some(404));
        assert_eq!(raw.agy_latency_ms, Some(238));
        assert_eq!(raw.region_source, "gemini");
        assert_eq!(raw.region_code.as_deref(), Some("CN"));
        assert!(raw.region_blocked);
        assert_eq!(raw.total_latency_ms, 1450);
    }

    #[test]
    fn evaluates_proxy_probe_verdict_matrix() {
        let base_ok = RawProbeOutcome {
            google_ok: true,
            google_status: Some(204),
            google_latency_ms: Some(110),
            google_exit: Some(0),
            agy_reachable: true,
            agy_status: Some(404),
            agy_latency_ms: Some(195),
            agy_exit: Some(0),
            region_code: Some("US".to_string()),
            region_source: "youtube".to_string(),
            total_latency_ms: 1500,
            ..RawProbeOutcome::default()
        };

        // 1. All ok + US -> Ok, latency uses agy latency (195ms, not 1500ms)
        let us = evaluate_proxy_probe_outcome(
            base_ok.clone(),
            &ProxyMode::Custom,
            "http://127.0.0.1:7897".to_string(),
            false,
            "",
            WslNetworkingMode::Nat,
            None,
        );
        assert_eq!(us.verdict, ProxyCheckStatus::Ok);
        assert!(us.ok);
        assert_eq!(us.latency_ms, 195);
        assert_eq!(us.region_status, ProxyRegionStatus::Supported);
        assert_eq!(us.region_code.as_deref(), Some("US"));
        assert!(us.hint.is_empty());

        // 2. All ok + HK -> Ok with Limited region status
        let hk = evaluate_proxy_probe_outcome(
            RawProbeOutcome {
                region_code: Some("HK".to_string()),
                ..base_ok.clone()
            },
            &ProxyMode::Custom,
            "http://127.0.0.1:7897".to_string(),
            false,
            "",
            WslNetworkingMode::Nat,
            None,
        );
        assert_eq!(hk.verdict, ProxyCheckStatus::Ok);
        assert!(hk.ok);
        assert_eq!(hk.region_status, ProxyRegionStatus::Limited);

        // 3. All ok + CN -> Warn, ok=false, Unsupported
        let cn = evaluate_proxy_probe_outcome(
            RawProbeOutcome {
                region_code: Some("CN".to_string()),
                ..base_ok.clone()
            },
            &ProxyMode::Custom,
            "http://127.0.0.1:7897".to_string(),
            false,
            "",
            WslNetworkingMode::Nat,
            None,
        );
        assert_eq!(cn.verdict, ProxyCheckStatus::Warn);
        assert!(!cn.ok);
        assert_eq!(cn.region_status, ProxyRegionStatus::Unsupported);
        assert!(cn.message.contains("CN"));
        assert!(cn.hint.is_empty());

        // 4. Google ok + Antigravity unreachable -> Fail with split-tunnel hint
        let split = evaluate_proxy_probe_outcome(
            RawProbeOutcome {
                agy_reachable: false,
                agy_status: None,
                agy_latency_ms: None,
                agy_exit: Some(28),
                agy_err: "Connection timed out".to_string(),
                total_latency_ms: 6012,
                ..base_ok.clone()
            },
            &ProxyMode::Custom,
            "http://127.0.0.1:7897".to_string(),
            false,
            "",
            WslNetworkingMode::Nat,
            None,
        );
        assert_eq!(split.verdict, ProxyCheckStatus::Fail);
        assert!(!split.ok);
        assert!(!split.antigravity_reachable);
        assert!(split.hint.contains("cloudcode-pa.googleapis.com"));
        assert!(split.hint.contains("googleapis.com"));

        // 5. Both failed + WSL NAT -> Fail with Allow LAN hint
        let wsl_fail = evaluate_proxy_probe_outcome(
            RawProbeOutcome {
                google_ok: false,
                google_status: None,
                google_latency_ms: None,
                google_exit: Some(7),
                google_err: "curl: (7) Failed to connect".to_string(),
                agy_reachable: false,
                agy_status: None,
                agy_latency_ms: None,
                agy_exit: Some(7),
                agy_err: "curl: (7) Failed to connect".to_string(),
                region_code: None,
                region_source: String::new(),
                total_latency_ms: 320,
                ..RawProbeOutcome::default()
            },
            &ProxyMode::System,
            "http://172.17.48.1:7897".to_string(),
            true,
            "archlinux",
            WslNetworkingMode::Nat,
            Some("172.17.48.1".to_string()),
        );
        assert_eq!(wsl_fail.verdict, ProxyCheckStatus::Fail);
        assert!(!wsl_fail.ok);
        assert!(wsl_fail.hint.contains("Allow LAN"));
    }
}
