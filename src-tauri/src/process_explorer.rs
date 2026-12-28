use std::collections::{HashMap, HashSet};

use chrono::Local;
use serde::Deserialize;

use crate::instances::{
    default_user_data_dir, extract_cli_arg, is_sidecar_or_helper_cmdline, read_cdp_port,
    read_wsl_state_distro,
};
use crate::models::{
    AppConfig, ProcessChildEntry, ProcessExplorerSnapshot, ProcessTreeEntry, RunningInstance,
};
use crate::wsl::{hidden_command, normalize_win_path};

#[derive(Debug, Clone, Deserialize)]
pub struct RawWinProcess {
    #[serde(rename = "ProcessId")]
    pub process_id: u32,
    #[serde(rename = "ParentProcessId")]
    pub parent_process_id: u32,
    #[serde(rename = "Name")]
    pub name: Option<String>,
    #[serde(rename = "WorkingSetSize")]
    pub working_set_size: Option<u64>,
    #[serde(rename = "CommandLine")]
    pub command_line: Option<String>,
    #[serde(rename = "CreationDate")]
    pub creation_date: Option<String>,
}

pub fn classify_child_role(name: &str, cmd: &str) -> String {
    let lower_name = name.to_lowercase();
    let lower_cmd = cmd.to_lowercase();
    if lower_name.contains("msedgewebview2") || lower_name.contains("webview2") {
        if lower_cmd.contains("--type=gpu-process") {
            return "WebView2 GPU".to_string();
        }
        if lower_cmd.contains("--type=renderer") {
            return "WebView2 渲染".to_string();
        }
        if lower_cmd.contains("--type=utility") {
            return "WebView2 工具".to_string();
        }
        return "WebView2".to_string();
    }
    if lower_cmd.contains("--type=gpu-process") {
        return "GPU 进程".to_string();
    }
    if lower_cmd.contains("--type=renderer") {
        return "渲染进程".to_string();
    }
    if lower_cmd.contains("--type=utility") {
        return "工具进程".to_string();
    }
    if lower_cmd.contains("--type=crashpad-handler") {
        return "崩溃监控".to_string();
    }
    if lower_cmd.contains("sidecar_sdk")
        || lower_cmd.contains("register_loader.js")
        || lower_cmd.contains("--import=")
    {
        return "语言服务 / Sidecar".to_string();
    }
    if lower_name == "antigravity.exe" {
        return "主进程".to_string();
    }
    "子进程".to_string()
}

fn collect_tree(
    root_pid: u32,
    by_pid: &HashMap<u32, &RawWinProcess>,
    children_map: &HashMap<u32, Vec<u32>>,
    boundary_pids: &HashSet<u32>,
    root_role: &str,
) -> (u64, Vec<ProcessChildEntry>) {
    let mut visited: HashSet<u32> = HashSet::new();
    let mut stack: Vec<(u32, bool)> = vec![(root_pid, true)];
    let mut total_mem: u64 = 0;
    let mut children: Vec<ProcessChildEntry> = Vec::new();

    while let Some((pid, is_root)) = stack.pop() {
        if !visited.insert(pid) {
            continue;
        }
        if !is_root && boundary_pids.contains(&pid) {
            continue;
        }
        if let Some(proc_row) = by_pid.get(&pid) {
            let mem = proc_row.working_set_size.unwrap_or(0);
            total_mem = total_mem.saturating_add(mem);
            let name = proc_row.name.clone().unwrap_or_else(|| "unknown".to_string());
            let cmd = proc_row.command_line.as_deref().unwrap_or("");
            let role = if is_root {
                root_role.to_string()
            } else {
                classify_child_role(&name, cmd)
            };
            children.push(ProcessChildEntry {
                pid,
                name,
                role,
                memory_bytes: mem,
            });
        }
        if let Some(next_pids) = children_map.get(&pid) {
            for &child_pid in next_pids {
                if !visited.contains(&child_pid) {
                    stack.push((child_pid, false));
                }
            }
        }
    }

    children.sort_by(|a, b| b.memory_bytes.cmp(&a.memory_bytes).then_with(|| a.pid.cmp(&b.pid)));
    (total_mem, children)
}

pub fn build_process_explorer_snapshot(
    rows: &[RawWinProcess],
    self_pid: u32,
    cfg: &AppConfig,
    running_instances: &[RunningInstance],
    collected_at: String,
) -> ProcessExplorerSnapshot {
    let mut by_pid: HashMap<u32, &RawWinProcess> = HashMap::new();
    let mut children_map: HashMap<u32, Vec<u32>> = HashMap::new();

    for row in rows {
        by_pid.insert(row.process_id, row);
        children_map
            .entry(row.parent_process_id)
            .or_default()
            .push(row.process_id);
    }

    let mut boundary_pids: HashSet<u32> = HashSet::new();
    boundary_pids.insert(self_pid);
    for ri in running_instances {
        boundary_pids.insert(ri.pid);
    }

    let profile_by_ud: HashMap<String, _> = cfg
        .instances
        .iter()
        .map(|p| (normalize_win_path(&p.user_data_dir), p))
        .collect();

    let mut entries: Vec<ProcessTreeEntry> = Vec::new();

    // 1. Manager itself + WebView2 children
    let (self_mem, self_children) =
        collect_tree(self_pid, &by_pid, &children_map, &boundary_pids, "管理器主进程");
    let self_start = by_pid
        .get(&self_pid)
        .and_then(|r| r.creation_date.clone())
        .unwrap_or_default();
    entries.push(ProcessTreeEntry {
        id: "manager".to_string(),
        kind: "manager".to_string(),
        name: "AGY 环境管理器（自身）".to_string(),
        instance_id: None,
        distro: String::new(),
        pid: self_pid,
        cdp_port: String::new(),
        start_time: self_start,
        memory_bytes: self_mem,
        process_count: self_children.len(),
        children: self_children,
    });

    // 2. Managed / unmanaged Antigravity instances
    let mut seen_pids: HashSet<u32> = HashSet::new();
    for ri in running_instances {
        if !seen_pids.insert(ri.pid) {
            continue;
        }
        let ud_key = normalize_win_path(&ri.user_data_dir);
        let matched = profile_by_ud.get(&ud_key).copied();
        let (kind, name, instance_id) = if let Some(profile) = matched {
            ("instance".to_string(), profile.name.clone(), Some(profile.id.clone()))
        } else {
            let label = if ri.distro.is_empty() {
                format!("未纳管实例 (PID {})", ri.pid)
            } else {
                format!("未纳管 WSL-{} (PID {})", ri.distro, ri.pid)
            };
            ("unmanaged".to_string(), label, None)
        };
        let distro = if !ri.state_distro.is_empty() {
            ri.state_distro.clone()
        } else {
            ri.distro.clone()
        };

        let (mem, children) =
            collect_tree(ri.pid, &by_pid, &children_map, &boundary_pids, "主进程");
        let process_count = children.len();
        entries.push(ProcessTreeEntry {
            id: format!("pid:{}", ri.pid),
            kind,
            name,
            instance_id,
            distro,
            pid: ri.pid,
            cdp_port: ri.cdp_port.clone(),
            start_time: ri.start_time.clone(),
            memory_bytes: mem,
            process_count,
            children,
        });
    }

    let total_memory_bytes = entries
        .iter()
        .fold(0u64, |acc, item| acc.saturating_add(item.memory_bytes));

    ProcessExplorerSnapshot {
        collected_at,
        total_memory_bytes,
        entries,
    }
}

fn parse_running_instances_from_rows(rows: &[RawWinProcess]) -> Vec<RunningInstance> {
    let default_ud = default_user_data_dir();
    let mut results = Vec::new();
    for row in rows {
        let name = row.name.as_deref().unwrap_or("");
        if !name.eq_ignore_ascii_case("Antigravity.exe") {
            continue;
        }
        let cmd = row.command_line.as_deref().unwrap_or("");
        if cmd.is_empty() || is_sidecar_or_helper_cmdline(cmd) {
            continue;
        }
        let ud = extract_cli_arg(cmd, "--user-data-dir")
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| default_ud.clone());
        let distro_flag = extract_cli_arg(cmd, "--wsl-distro");
        let has_distro_flag = distro_flag.is_some();
        let state_distro = read_wsl_state_distro(&ud);
        let distro = if has_distro_flag {
            distro_flag.unwrap_or_default()
        } else {
            state_distro.clone()
        };
        results.push(RunningInstance {
            pid: row.process_id,
            cdp_port: read_cdp_port(&ud),
            user_data_dir: ud,
            distro,
            state_distro,
            has_distro_flag,
            start_time: row.creation_date.clone().unwrap_or_default(),
        });
    }
    results
}

#[cfg(windows)]
fn collect_process_rows_native(self_pid: u32) -> Result<Vec<RawWinProcess>, String> {
    let procs = crate::win_proc::enumerate_processes()?;
    let mut children: HashMap<u32, Vec<u32>> = HashMap::new();
    let mut by_pid: HashMap<u32, &crate::win_proc::NativeProcessBasic> = HashMap::new();
    let mut cmd_cache: HashMap<u32, crate::win_proc::NativeProcessDetails> = HashMap::new();
    let mut roots = std::collections::VecDeque::new();
    let mut keep: HashSet<u32> = HashSet::new();

    for p in &procs {
        children.entry(p.parent_pid).or_default().push(p.pid);
        by_pid.insert(p.pid, p);
        let is_self = p.pid == self_pid;
        let is_agy_root = if p.name.eq_ignore_ascii_case("Antigravity.exe") {
            let details = crate::win_proc::query_process_details(p.pid, false);
            let cmd = details.command_line.as_deref().unwrap_or("");
            let ok = !cmd.is_empty() && !is_sidecar_or_helper_cmdline(cmd);
            cmd_cache.insert(p.pid, details);
            ok
        } else {
            false
        };
        if (is_self || is_agy_root) && keep.insert(p.pid) {
            roots.push_back(p.pid);
        }
    }

    while let Some(cur) = roots.pop_front() {
        if let Some(kids) = children.get(&cur) {
            for &cid in kids {
                if keep.insert(cid) {
                    roots.push_back(cid);
                }
            }
        }
    }

    let mut rows = Vec::with_capacity(keep.len());
    for pid in keep {
        let Some(basic) = by_pid.get(&pid) else {
            continue;
        };
        let details = crate::win_proc::query_process_details(pid, true);
        let cached = cmd_cache.remove(&pid);
        let command_line = details
            .command_line
            .or_else(|| cached.as_ref().and_then(|c| c.command_line.clone()));
        let creation_date = if !details.creation_date.is_empty() {
            details.creation_date
        } else {
            cached.map(|c| c.creation_date).unwrap_or_default()
        };
        rows.push(RawWinProcess {
            process_id: basic.pid,
            parent_process_id: basic.parent_pid,
            name: Some(basic.name.clone()),
            working_set_size: Some(details.working_set_bytes),
            command_line,
            creation_date: Some(creation_date),
        });
    }
    Ok(rows)
}

#[cfg(windows)]
fn collect_process_rows_powershell_fallback(self_pid: u32) -> Result<Vec<RawWinProcess>, String> {
    let script = format!(
        r#"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$ErrorActionPreference='SilentlyContinue'
$all = @(Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, Name, WorkingSetSize, CommandLine, @{{N='CreationDate';E={{if($_.CreationDate){{([datetime]$_.CreationDate).ToString('yyyy-MM-dd HH:mm:ss')}}else{{''}}}}}})
$children = @{{}}
$roots = New-Object 'System.Collections.Generic.Queue[uint32]'
$keep = New-Object 'System.Collections.Generic.HashSet[uint32]'
foreach ($p in $all) {{
  $ppid = [uint32]$p.ParentProcessId
  if (-not $children.ContainsKey($ppid)) {{
    $children[$ppid] = New-Object 'System.Collections.Generic.List[uint32]'
  }}
  $children[$ppid].Add([uint32]$p.ProcessId)
  $isSelf = ([uint32]$p.ProcessId -eq {self_pid})
  $isAgyRoot = ($p.Name -ieq 'Antigravity.exe' -and $p.CommandLine -and $p.CommandLine -notmatch '--type=' -and $p.CommandLine -notmatch '--import=' -and $p.CommandLine -notmatch 'register_loader\.js' -and $p.CommandLine -notmatch 'sidecar_sdk')
  if ($isSelf -or $isAgyRoot) {{
    $id = [uint32]$p.ProcessId
    if ($keep.Add($id)) {{ $roots.Enqueue($id) }}
  }}
}}
while ($roots.Count -gt 0) {{
  $cur = $roots.Dequeue()
  if ($children.ContainsKey($cur)) {{
    foreach ($cid in $children[$cur]) {{
      if ($keep.Add($cid)) {{ $roots.Enqueue($cid) }}
    }}
  }}
}}
$filtered = @($all | Where-Object {{ $keep.Contains([uint32]$_.ProcessId) }})
$filtered | ConvertTo-Json -Compress -Depth 3
"#
    );

    let output = hidden_command("powershell")
        .args(["-NoProfile", "-Command", &script])
        .output()
        .map_err(|e| format!("查询进程信息失败：{e}"))?;
    if !output.status.success() {
        return Err("查询系统进程树失败".to_string());
    }
    let raw = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let rows: Vec<RawWinProcess> = if raw.is_empty() || raw == "null" {
        Vec::new()
    } else if raw.starts_with('[') {
        serde_json::from_str(&raw).map_err(|e| format!("解析进程列表失败：{e}"))?
    } else {
        serde_json::from_str::<RawWinProcess>(&raw)
            .map(|r| vec![r])
            .map_err(|e| format!("解析进程条目失败：{e}"))?
    };
    Ok(rows)
}

pub fn collect_process_explorer(cfg: &AppConfig) -> Result<ProcessExplorerSnapshot, String> {
    let self_pid = std::process::id();
    let collected_at = Local::now().format("%H:%M:%S").to_string();

    #[cfg(not(windows))]
    {
        return Ok(build_process_explorer_snapshot(
            &[],
            self_pid,
            cfg,
            &[],
            collected_at,
        ));
    }

    #[cfg(windows)]
    {
        let rows = collect_process_rows_native(self_pid)
            .or_else(|_| collect_process_rows_powershell_fallback(self_pid))?;
        let running_instances = parse_running_instances_from_rows(&rows);
        Ok(build_process_explorer_snapshot(
            &rows,
            self_pid,
            cfg,
            &running_instances,
            collected_at,
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config_io::default_app_config;
    use crate::models::{EnvPolicy, IconMode, InstanceProfile};

    fn make_proc(pid: u32, ppid: u32, name: &str, mem: u64, cmd: &str) -> RawWinProcess {
        RawWinProcess {
            process_id: pid,
            parent_process_id: ppid,
            name: Some(name.to_string()),
            working_set_size: Some(mem),
            command_line: Some(cmd.to_string()),
            creation_date: Some("2026-12-27 04:00:00".to_string()),
        }
    }

    #[test]
    fn aggregates_manager_and_multiple_instances_without_overlap() {
        let mut cfg = default_app_config();
        cfg.instances.push(InstanceProfile {
            id: "inst-1".to_string(),
            name: "WSL-Arch".to_string(),
            user_data_dir: r"D:\AGY\Arch".to_string(),
            env_policy: EnvPolicy::AutoFollow,
            preferred_distro: "archlinux".to_string(),
            last_seen_distro: "archlinux".to_string(),
            isolate_home: false,
            isolate_user_profile: false,
            isolate_config: true,
            isolate_conversations: true,
            home_dir: String::new(),
            wsl_home_dir: String::new(),
            icon_mode: IconMode::Auto,
            icon_path: String::new(),
            proxy: crate::models::InstanceProxyConfig::default(),
            created_at: String::new(),
        });

        let rows = vec![
            make_proc(100, 1, "agy-env-manager.exe", 30, "agy-env-manager.exe"),
            make_proc(101, 100, "msedgewebview2.exe", 50, "msedgewebview2.exe --type=renderer"),
            make_proc(102, 101, "msedgewebview2.exe", 20, "msedgewebview2.exe --type=gpu-process"),
            make_proc(200, 1, "Antigravity.exe", 100, r#"Antigravity.exe --user-data-dir="D:\AGY\Arch""#),
            make_proc(201, 200, "Antigravity.exe", 180, "Antigravity.exe --type=renderer"),
            // Child instance spawned from 200 with a different root PID must NOT be double counted
            make_proc(300, 200, "Antigravity.exe", 90, r#"Antigravity.exe --user-data-dir="D:\AGY\Other""#),
            make_proc(301, 300, "Antigravity.exe", 60, "Antigravity.exe --type=gpu-process"),
        ];

        let running = vec![
            RunningInstance {
                pid: 200,
                user_data_dir: r"D:\AGY\Arch".to_string(),
                distro: "archlinux".to_string(),
                state_distro: "archlinux".to_string(),
                has_distro_flag: false,
                cdp_port: "9222".to_string(),
                start_time: "2026-12-27 04:00:00".to_string(),
            },
            RunningInstance {
                pid: 300,
                user_data_dir: r"D:\AGY\Other".to_string(),
                distro: String::new(),
                state_distro: String::new(),
                has_distro_flag: false,
                cdp_port: String::new(),
                start_time: "2026-12-27 04:01:00".to_string(),
            },
        ];

        let snap = build_process_explorer_snapshot(&rows, 100, &cfg, &running, "04:05:00".to_string());
        assert_eq!(snap.entries.len(), 3);
        assert_eq!(snap.entries[0].kind, "manager");
        assert_eq!(snap.entries[0].memory_bytes, 100);
        assert_eq!(snap.entries[0].process_count, 3);
        assert_eq!(snap.entries[0].children[0].pid, 101); // sorted descending

        assert_eq!(snap.entries[1].kind, "instance");
        assert_eq!(snap.entries[1].name, "WSL-Arch");
        assert_eq!(snap.entries[1].memory_bytes, 280);
        assert_eq!(snap.entries[1].process_count, 2);

        assert_eq!(snap.entries[2].kind, "unmanaged");
        assert_eq!(snap.entries[2].memory_bytes, 150);
        assert_eq!(snap.entries[2].process_count, 2);

        assert_eq!(snap.total_memory_bytes, 530);
    }

    #[test]
    fn handles_empty_rows_and_pid_cycles() {
        let cfg = default_app_config();
        let empty = build_process_explorer_snapshot(&[], 999, &cfg, &[], "04:05:00".to_string());
        assert_eq!(empty.entries.len(), 1);
        assert_eq!(empty.entries[0].memory_bytes, 0);
        assert_eq!(empty.entries[0].process_count, 0);

        let cyclic = vec![
            make_proc(10, 11, "agy-env-manager.exe", 40, "agy-env-manager.exe"),
            make_proc(11, 10, "msedgewebview2.exe", 60, "msedgewebview2.exe"),
        ];
        let snap = build_process_explorer_snapshot(&cyclic, 10, &cfg, &[], "04:05:00".to_string());
        assert_eq!(snap.entries[0].memory_bytes, 100);
        assert_eq!(snap.entries[0].process_count, 2);
    }
}
