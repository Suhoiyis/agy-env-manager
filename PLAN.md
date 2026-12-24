# Antigravity WSL 环境管理器 — 路线与事实底稿

> 2026-12-24 记录。目的：保住今天调研出的硬事实和产品设想，直接推进落地。

## 定位

面向 **Windows + WSL 多环境并行开发**的 Antigravity 用户：在同一 Google 账号下，同时运行多个各自锁定固定环境的实例。
不是通用多开器，不是切号/额度池工具。Mac/Linux 无 WSL 全局互斥问题，不在目标内。

## 明确不做

- 给原生系统托盘图标加角标（客户端写死，见「已核实事实」第 9 条）
- 修改 `app.asar` 或注入进程

## 已核实的技术事实（本机实测，别重复查）

1. 实际运行的客户端：`C:\Users\32188\AppData\Local\Programs\antigravity\Antigravity.exe`，版本 2.43.0。
2. WSL 逻辑仅 Windows：`resolveStartupWslDistro()` 开头 `if (process.platform !== 'win32') return '';`。
3. 启动发行版优先级：`--wsl-distro` > `ANTIGRAVITY_WSL_DISTRO` 环境变量 > `<userData>/wsl_state.json`；传空值强制本地 Windows 模式。
4. WSL 状态、单实例锁、CDP 端口都在 `userDataDir`：`wsl_state.json`、`lockfile`、`DevToolsActivePort`、`app_storage.json`、`logs/`。
5. `~/.gemini` 无 WSL 状态；插件本体在 `~/.gemini/config/plugins/`，启用状态在 `~/.gemini/config/config.json` 的 `plugins.<id>.enabled`，位置由 `HOME`/`USERPROFILE` 决定。
6. 并行已成立：主实例 `D:\AppData\Roaming\Antigravity\wsl_state.json` = `{"distro":"archlinux"}`，新实例 `D:\AGY-Profiles\WSL-Ubuntu\wsl_state.json` = `{"distro":"Ubuntu"}`。
7. `wsl.exe -l -q` 输出 `Ubuntu` / `archlinux` / `docker-desktop`（最后一个是 Docker 辅助发行版，需过滤）。
8. Powertools v2.20.20 的 `lib/paths.mjs` 只认 `ANTIGRAVITY_USER_DATA_DIR`，`.lnk` 无法设环境变量 → 当前两个窗口都没挂上 Sidecar。README 官方支持该变量及 `ANTIGRAVITY_CDP_PORT_FILE`。解决：启动器设置该环境变量。
9. 托盘图标固定取 `resources\app.asar.unpacked\icon.ico`，`new Tray(icon)` 无启动参数可改；`shouldShowTray()` 在 Windows 上由「后台运行」开关控制，默认 false。SSH 远程用 `ssh_windows.json`（最多 20 个独立窗口），天然并行，故 Mac/Linux 无此痛点。
10. 本机已装插件：agy-powertools 2.20.20、delete-guard 1.0.5、command-guard 1.0.0、chrome-devtools-plugin 1.14.0、context7 1.0.1、gemini-api 2.16.0、google-antigravity-sdk 0.0.9、stitch 1.2.6、github 0.0.18、superpowers 7.0.2-agy.a9b6a98c。
11. 托盘/任务栏区分替代方案：关闭「后台运行」隐藏原生托盘图标 + 启动器设置快捷方式图标与任务栏窗口图标（Win32 `WM_SETICON`）+ 可选管理器自绘代理托盘。
12. 三份 `~/.gemini` 彼此独立：Windows（`C:\Users\32188\.gemini`）、WSL Ubuntu（`/home/ikun/.gemini`）、WSL Arch（`/home/yua/.gemini`）。其中官方/合作伙伴市场插件（`chrome-devtools-plugin`、`context7`、`gemini-api`、`google-antigravity-sdk`、`superpowers`）会通过 `remote_plugin_sync_state.json` 自动同步到 WSL；本地手动安装的插件（`agy-powertools`、`delete-guard`、`command-guard`、`github`、`stitch`）以及 token、会话历史、设置、Rules、MCP、`config/skills`（如 `agent-browser`、`avoid-ai-writing`）**不会**自动同步。

## 核心架构决策

- 每个 profile 拥有独立 `--user-data-dir` + 可选独立 `HOME`（默认勾选） / `USERPROFILE`（谨慎勾选，避免影响 Windows 侧 Git/SSH/终端用户目录）。
- 启动参数：`--remote-debugging-port=0 --user-data-dir="<dir>" --wsl-distro=<distro>`（本地模式传空）。
- 启动环境：`ANTIGRAVITY_USER_DATA_DIR=<dir>`、`HOME=<profileHome>`（及可选 `USERPROFILE=<profileHome>`）。
- 插件按实例开关 = 改各自 `config.json`；新建/管理 profile 时可从主配置克隆并勾选要导入的插件。
- 「接管」边界：可发现并纳管进程与配置；退出接管后已启动实例继续运行，仅不能再创建或修改。
- 目录唯一性校验：禁止两个 profile 共用 `user-data-dir` 或 `HOME`。
- GUI 技术栈：零依赖原生 **C# WinForms**（系统自带 .NET Framework 4.x `csc.exe` 编译单文件 `AgyEnvManager.exe`，与 `yoga-lite` 轻量路线一致）。

### WSL 配置与 Skills 分层桥接策略（2026-12-25 补充）

- **原则**：绝不挂载/软链整个 `~/.gemini`（跨 `/mnt/c` 写 SQLite 有锁与性能风险，且破坏会话/token 隔离），按对象分层处理：
  - **官方市场插件**：不动，交由客户端 `remote_plugin_sync_state.json` 自动同步；按实例开关只改各自 `config.json`。
  - **自定义 Skills（纯文本/跨平台）**：用 Linux 路径 `/mnt/c/...` **按单个 skill 子目录**建符号链接（如 `ln -s /mnt/c/Users/32188/.gemini/config/skills/<name> ~/.gemini/config/skills/<name>`），避免整目录软链导致 Windows 专属 skill（如依赖 Windows 浏览器/路径的 `agent-browser`）污染 WSL；同时方便后续做按环境开关。
  - **MCP 配置（`mcp_config.json`）**：**不直接软链整份文件**（Windows 侧常含 `C:\...`、`npx.cmd`、`cmd /c` 等路径，且编辑器原子保存 `rename` 易静默断开单文件软链）。应各环境独立维护，仅在管理器里按需同步/合并跨平台或远程 HTTP 条目。
  - **Powertools**：仅挂 Windows Electron 窗口，不同步进 WSL。
  - **Guards（`delete-guard` / `command-guard`）**：不能简单归为“不同步”。连进 WSL 后 `language_server` 跑在发行版内，若这两个插件未在 WSL 生效则 WSL 侧相当于无护栏，需单独核实或准备 Linux/Node/Shell 兼容版。
  - **会话历史 / token / 缓存库**：绝不共享。

## 路线与当前进度（2026-12-25 更新）

### P0 验证（脚本已就绪，待本机双击实测）
- [x] 升级 `probe.ps1`（增加 Powertools Sidecar 进程、runtime 时间戳、隔离 Home 对比、`OutFile`）
- [x] 编写 `p0\run-p0.ps1`、`run-p0-home-only.cmd`、`run-p0-both.cmd`、`cleanup-p0.cmd`
- [ ] 本机实测仅改 `HOME` vs 同时改 `HOME` + `USERPROFILE`
- [ ] 本机确认 Windows 凭据管理器 `gemini:antigravity` 是否串号 / 需分别登录
- [ ] 本机确认 Powertools 与两个 guard（尤其 WSL 侧 `language_server` 读取路径）是否各自正常生效

### P1 主体（骨架已就绪，待 `build.bat` 编译验证）
- [x] `src\Program.cs` + `build.bat`：可视化窗口 + 托盘常驻
- [x] 启动时自动发现运行中实例（WMI 枚举进程命令行）+ 一键纳管
- [x] 新建 / 编辑 / 改名 / 图标路径 / 启停 / 删除（区分仅删配置与连数据目录）/ 退出接管
- [x] 目录唯一性校验
- [ ] 本机双击 `build.bat` 验证编译与运行

### P2 增强
- [x] 基础插件克隆与按实例开关（`PluginDialog` 读写目标 `config.json`）
- [x] 配置 JSON 导入导出
- [ ] **WSL Skills 桥接**：枚举 Windows `config/skills/*`，支持开关在 Ubuntu / Arch 中创建或移除**单个 skill 子目录**软链（建链前校验 `~/.gemini/config/skills` 存在且无同名冲突）
- [ ] **MCP 条目选择性合并/同步**（替代直接软链整份 `mcp_config.json`）
- [ ] 任务栏窗口标题/图标区分（Win32 `WM_SETICON` / 防 Electron 覆盖）
- [ ] 可选代理托盘自绘角标图标

## 关键风险记录

- `USERPROFILE` 重定向可能影响 Windows 侧终端工具（Git、SSH、npm 等），P0 优先测试「仅改 `HOME`」。
- `delete-guard` / `command-guard` 为 PreToolUse Hook，连进 WSL 后 `language_server` 读的是 WSL 侧 `~/.gemini`，未同步则 WSL 侧可能无危险命令拦截，需实测确认。
- 直接软链整份 `mcp_config.json` 可能因 Windows 专属路径失效或原子写入覆盖而静默断链；含脚本的 skill 软链进 WSL 时需留意 CRLF 换行符与执行权限。
- 本次构建阶段因远程命令执行通道受限，未直接在本机运行 `csc.exe` 或 `probe.ps1`，需本机跑一次确认。
