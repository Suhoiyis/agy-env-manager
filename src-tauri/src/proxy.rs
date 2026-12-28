use std::fs;
use std::net::Ipv4Addr;
use std::path::PathBuf;
use std::str::FromStr;
use std::time::Instant;

use crate::models::{
    default_no_proxy, InstanceProxyConfig, InstanceProxyMode, ProxyConfig, ProxyDiagnostics,
    ProxyMode, ProxyTestResult, TestProxyRequest,
};
use crate::wsl::{acquire_wsl_lease, hidden_command, list_wsl_distro_states, wsl_run_sh};

pub const TEST_TARGET_URL: &str = "https://www.google.com/generate_204";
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
        let mut cmd = hidden_command("curl.exe");
        cmd.args([
            "-sS",
            "-o",
            "NUL",
            "-w",
            "%{http_code}",
            "--max-time",
            "6",
            "--connect-timeout",
            "4",
        ]);
        for key in ALL_PROXY_ENV_KEYS {
            cmd.env_remove(key);
        }
        if plan.effective_url.is_empty() {
            cmd.args(["--noproxy", "*"]);
        } else {
            cmd.args(["-x", &plan.effective_url]);
        }
        cmd.arg(TEST_TARGET_URL);

        let output = cmd
            .output()
            .map_err(|e| format!("无法执行 curl.exe 进行连通性测试：{e}"))?;
        let latency_ms = start.elapsed().as_millis() as u64;
        let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        let status_code = parse_http_status_code(&stdout);
        let ok = output.status.success() && is_http_ok(status_code);
        let message = if ok {
            format!("HTTP {} · 连接成功", status_code.unwrap_or(204))
        } else if !stderr.is_empty() {
            stderr
        } else if let Some(code) = status_code {
            format!("HTTP {code}")
        } else {
            "连接失败".to_string()
        };
        let hint = if !ok && plan.effective_url.is_empty() && request.mode == ProxyMode::Direct {
            "当前为直连模式；如果所在网络需要代理才能访问 Google，请切换为「跟随系统」或「自定义」。".to_string()
        } else if !ok && !plan.effective_url.is_empty() {
            "请确认代理客户端正在运行且地址/端口正确。".to_string()
        } else {
            String::new()
        };

        return Ok(ProxyTestResult {
            ok,
            latency_ms,
            effective_url: plan.effective_url,
            target_url: TEST_TARGET_URL.to_string(),
            status_code,
            message,
            hint,
            wsl_networking_mode: wsl_info.mode.as_str().to_string(),
            wsl_gateway_ip: None,
        });
    }

    let script = r#"
unset HTTP_PROXY HTTPS_PROXY ALL_PROXY http_proxy https_proxy all_proxy NO_PROXY no_proxy
proxy="$1"
target="$2"
if command -v curl >/dev/null 2>&1; then
  if [ -n "$proxy" ]; then
    curl -sS -o /dev/null -w '%{http_code}' --max-time 6 --connect-timeout 4 -x "$proxy" "$target"
  else
    curl -sS -o /dev/null -w '%{http_code}' --max-time 6 --connect-timeout 4 --noproxy '*' "$target"
  fi
elif command -v python3 >/dev/null 2>&1; then
  python3 - "$proxy" "$target" <<'PY'
import sys, urllib.request
proxy, target = sys.argv[1], sys.argv[2]
handler = urllib.request.ProxyHandler({"http": proxy, "https": proxy} if proxy else {})
opener = urllib.request.build_opener(handler)
req = urllib.request.Request(target, method="GET")
with opener.open(req, timeout=6) as resp:
    print(resp.status, end="")
PY
elif command -v wget >/dev/null 2>&1; then
  if [ -n "$proxy" ]; then
    http_proxy="$proxy" https_proxy="$proxy" wget -q -O /dev/null --timeout=6 --server-response "$target" 2>&1 | awk '/^  HTTP\// {code=$2} END {if (code) printf "%s", code; else exit 1}'
  else
    wget --no-proxy -q -O /dev/null --timeout=6 --server-response "$target" 2>&1 | awk '/^  HTTP\// {code=$2} END {if (code) printf "%s", code; else exit 1}'
  fi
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
    ]);
    let output = cmd
        .output()
        .map_err(|e| format!("无法在 WSL ({distro}) 中执行连通性测试：{e}"))?;
    let latency_ms = start.elapsed().as_millis() as u64;
    let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
    let status_code = parse_http_status_code(&stdout);
    let ok = output.status.success() && is_http_ok(status_code);
    let message = if ok {
        format!("HTTP {} · 连接成功", status_code.unwrap_or(204))
    } else if stderr.contains("NO_HTTP_CLIENT") {
        format!("WSL ({distro}) 未安装 curl / python3 / wget")
    } else if !stderr.is_empty() {
        stderr
            .lines()
            .filter(|l| !l.contains("localhost 代理配置"))
            .collect::<Vec<_>>()
            .join(" ")
            .trim()
            .to_string()
    } else if let Some(code) = status_code {
        format!("HTTP {code}")
    } else {
        "连接失败".to_string()
    };
    let hint = if !ok {
        let h = build_wsl_failure_hint(output.status.code(), wsl_info.mode, &plan.effective_url);
        if h.is_empty() && stderr.contains("NO_HTTP_CLIENT") {
            "请在 WSL 内安装 curl 后重试测试。".to_string()
        } else {
            h
        }
    } else {
        String::new()
    };

    Ok(ProxyTestResult {
        ok,
        latency_ms,
        effective_url: plan.effective_url,
        target_url: TEST_TARGET_URL.to_string(),
        status_code,
        message,
        hint,
        wsl_networking_mode: wsl_info.mode.as_str().to_string(),
        wsl_gateway_ip,
    })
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
}
