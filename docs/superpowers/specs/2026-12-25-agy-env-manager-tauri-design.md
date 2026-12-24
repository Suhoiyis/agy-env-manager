# Antigravity WSL 环境管理器（Tauri v2）设计文档

> 日期：2026-12-25  
> 状态：待用户审阅确认（确认且本机安装 Rust + MSVC 构建工具后，再进入实现计划与脚手架搭建）

## 1. 目标与背景

面向 **Windows + WSL 多环境并行开发**的 Antigravity 用户，提供一个**低内存占用、便于打包分发的原生桌面控制中心**。在同一 Google 账号下，统一接管并调度本地 Windows 与多个 WSL 发行版中的 Antigravity 实例、插件/Skills 资产与历史会话。

- 核心诉求：
  1. 桌面端安装包小、常驻内存低（约 30–50MB），适合长期驻留系统托盘。
  2. 能接管当前已运行的 Antigravity 实例并实时识别它跑在哪个环境；用户在客户端内切换环境时能跟着识别并同步。
  3. 对不同环境的插件和 Skills 做非侵入式迁移、挂载与独立开关，不与外部配置/Skill 管理工具冲突。
  4. 聚合读取并只读预览各环境中的历史会话，避免跨环境来回翻找。

## 2. 技术路线对比与选型

| 方案 | 优点 | 代价 | 结论 |
| --- | --- | --- | --- |
| **Electron + React/TS** | 本机 Node 20 直接开工，JS 生态开发快 | 安装包 ~70–100MB，常驻内存 ~100MB+ | 未选 |
| **Tauri v2（Rust + React/TS）** | 复用 Windows WebView2，安装包 ~5–10MB，常驻内存 ~30–50MB，原生托盘与文件系统能力强 | 需先安装 Rust/Cargo 与 MSVC C++ 构建工具，后端胶水代码开发调试成本略高 | **已选定** |
| **C# WinForms** | 零依赖单文件编译（仅保留在 `legacy-winforms/` 作过渡） | 复杂开关矩阵、会话全文预览 UI 维护成本高，不利于分发迭代 | 仅归档过渡 |

## 3. 范围划分（V1 / V2 / 明确不做）

### V1 首版目标
1. **实例接管与动态环境追踪**：
   - 自动枚举运行中的 `Antigravity.exe` 主进程，一键纳管。
   - **默认「一环境一实例」模型**：利用 Windows 与各 WSL 发行版各自天然独立的 `~/.gemini`，默认不强改 Windows `HOME` / `USERPROFILE`；同时提供**高级单实例 `HOME` 隔离选项**，兼容同环境多开场景。
   - **动态环境切换跟随**：以 `userDataDir` 为实例主键，监听 `<userDataDir>/wsl_state.json` 并配合后台轮询进程。支持每实例配置策略：
     - `auto-follow`（默认）：客户端手动切换环境后，管理器实时更新关联环境与下次启动默认参数。
     - `locked`：锁定初始预设环境，检测到被手动切走后标记告警，提供“同步为新环境”或“按锁定环境重启”操作。
   - **启停与 Powertools 保障**：启动时自动注入 `ANTIGRAVITY_USER_DATA_DIR=<userDataDir>` 环境变量，确保 Powertools Sidecar 能正确挂载到对应实例窗口；按需传递 `--remote-debugging-port=0 --user-data-dir="..." --wsl-distro=<distro>`（本地 Windows 模式传空）。
2. **非侵入式插件 & Skill 独立总库与跨环境开关矩阵**：
   - 独立总库目录：`%APPDATA%\AgyEnvManager\library\`（下分 `skills/` 和 `plugins/`），不借用 Windows `~/.gemini/config/skills/`，避免“只给 WSL 用的 Skill”污染 Windows 原生环境。
   - **尊重外部工具**：扫描各环境时，若某 Skill/插件是外部工具创建的软链或独立目录，仅做识别和来源标注（`external` / `local` / `library` / `auto-sync`），绝不抢占、搬移或覆盖原文件；提供「收纳复制进总库」或「按源路径挂载」动作。
   - **Skill 开关策略**：
     - WSL 侧默认采用**按单个 skill 子目录软链**（`ln -s /mnt/c/... ~/.gemini/config/skills/<name>`），支持全局默认与单条目覆盖为**实体复制**（`copy`）。
     - **无损关闭**：软链挂载项直接 `unlink`（删除符号链接，不删总库源文件）；本地实体目录关闭时移入同级 `.skills-disabled/<name>` 暂存目录，再次打开移回，绝不直接删除用户文件。
   - **插件开关策略**：
     - 官方/市场插件交由客户端 `remote_plugin_sync_state.json` 自动同步，管理器只读写目标环境 `~/.gemini/config/config.json` 中 `plugins.<id>.enabled`。
     - 本地/手动安装插件支持收纳进总库并复制到目标环境 `~/.gemini/config/plugins/<id>` 后改写 `enabled`。
3. **跨环境配置导入/导出**：
   - 一键导出/导入实例配置、各环境的插件/Skill 开关清单（可选附带打进 zip 包的本地总库 Skills/Plugins 实体资产），方便备份与迁移。
4. **多环境会话聚合浏览器（严格只读）**：
   - 汇总 Windows、所有已检测 WSL 发行版以及启用 `HOME` 隔离的实例中的会话。
   - 离线安全读取：从 `~/.gemini/antigravity/conversation_summaries.db`（及并存的 `-wal` / `-shm`）**复制到应用临时快照目录**后用 bundled SQLite 只读打开，彻底规避跨 `\\wsl.localhost` 的 WAL 文件锁与损坏风险。
   - 支持按环境筛选、关键词搜索、按更新时间排序；选中会话后懒加载预览 `brain/<id>/.system_generated/logs/transcript.jsonl` 对话记录与产物列表（`brain/<id>/*.md`）。
   - 快捷操作：复制会话 ID、在资源管理器/WSL 中打开对应目录、导出单个会话为 Markdown。
   - **绝不改写 Antigravity 的会话数据库**。
5. **系统托盘常驻与安全退出**：
   - 关闭主窗口默认最小化到托盘；托盘菜单提供各实例快捷启动与「退出接管」。
   - 退出接管不会终止任何已运行的 Antigravity 实例。

### V2 路线图（本版延后）
- `mcp_config.json` 条目级跨环境对比与选择性合并（避免整文件软链导致的路径失效与原子写入断链）。
- Win32 `WM_SETICON` 为不同实例窗口设置任务栏自定义图标 / 代理托盘角标。
- Guards（`delete-guard` / `command-guard`）在 WSL 侧生效状态体检与缺失告警。

### 明确不做 / 反目标
- 不修改 `app.asar`，不对 Antigravity 进程进行代码注入。
- 不将整个 `~/.gemini`、整个 `skills/` 目录或整份 `mcp_config.json` 软链跨 Windows 与 WSL。
- 不做多账号切号器 / 额度池工具。
- 不直接向 `conversation_summaries.db` 写入或删除会话记录。

## 4. 架构与目录规划

### 仓库目录布局（批准后创建 Tauri 脚手架时使用）
```text
agy-env-manager/
├── src/                         # React + TypeScript + Vite 前端
│   ├── views/
│   │   ├── InstancesView.tsx
│   │   ├── MatrixView.tsx
│   │   ├── ConversationsView.tsx
│   │   └── SettingsView.tsx
│   ├── components/
│   ├── api/                     # Tauri invoke/event 类型封装
│   └── types/
├── src-tauri/                   # Rust 后端
│   ├── Cargo.toml
│   ├── tauri.conf.json
│   └── src/
│       ├── main.rs
│       ├── lib.rs
│       ├── models.rs            # 统一数据结构
│       ├── config_io.rs         # app_config / library_manifest 读写与导入导出 (zip)
│       ├── wsl.rs               # WSL 发行版探测、路径转换、安全命令执行
│       ├── instances.rs         # 进程扫描、启动/停止、wsl_state.json 监听
│       ├── assets_library.rs    # 总库管理、外部资产扫描、软链/复制挂载与无损开关
│       ├── conversations.rs     # DB 快照缓存、SQLite 只读查询、transcript 懒加载、MD 导出
│       └── tray.rs              # 系统托盘与窗口驻留
├── docs/superpowers/specs/      # 设计文档
├── legacy-winforms/             # 已修复并编译归档的旧版 C# WinForms 过渡工具
├── p0/                          # P0 隔离对比验证脚本
└── probe.ps1                    # 只读环境探测脚本（已修复 WSL 错误过滤与无 BOM 输出）
```

### 关键 Rust 依赖选型
- `tauri` v2 + `tauri-plugin-dialog` / `tauri-plugin-shell` / `tauri-plugin-fs`
- `serde` / `serde_json`：配置与清单序列化（统一 UTF-8 无 BOM）
- `notify`：监听各实例 `<userDataDir>/wsl_state.json` 文件变更
- `rusqlite`（开启 `bundled` 特性）：离线只读查询快照化后的 `conversation_summaries.db`
- `windows` / `wmi`（或安全调用 PowerShell/Win32 `Toolhelp` + `NtQueryInformationProcess`）：读取 `Antigravity.exe` 命令行参数以识别 `--user-data-dir` / `--wsl-distro`
- `zip`：可选打包总库资产的导出/导入归档

## 5. 核心模块与数据结构设计

### 5.1 应用配置（`%APPDATA%\AgyEnvManager\app_config.json`）
```json
{
  "schemaVersion": 1,
  "antigravityExe": "%LOCALAPPDATA%\\Programs\\antigravity\\Antigravity.exe",
  "profilesRoot": "D:\\AGY-Profiles",
  "libraryRoot": "%APPDATA%\\AgyEnvManager\\library",
  "defaultWslMountMode": "symlink",
  "pollIntervalSeconds": 3,
  "instances": [
    {
      "id": "a1b2c3d4",
      "name": "WSL-Arch",
      "userDataDir": "D:\\AppData\\Roaming\\Antigravity",
      "envPolicy": "auto-follow",
      "preferredDistro": "archlinux",
      "lastSeenDistro": "archlinux",
      "isolateHome": false,
      "isolateUserProfile": false,
      "homeDir": "",
      "iconPath": "",
      "createdAt": "2026-12-25T04:00:00+08:00"
    }
  ]
}
```
- **唯一性校验**：禁止两个实例共用同一个规范化后的 `userDataDir`；仅当 `isolateHome: true` 时校验 `homeDir` 不与其他隔离实例或系统默认 `%USERPROFILE%` 冲突。
- **环境主键**：`preferredDistro` / `lastSeenDistro` 为 `""` 表示本地 Windows，非空表示对应 WSL 发行版名称。

### 5.2 资产总库清单（`%APPDATA%\AgyEnvManager\library\library_manifest.json`）
```json
{
  "schemaVersion": 1,
  "items": [
    {
      "id": "skill:academic-humanizer",
      "kind": "skill",
      "name": "academic-humanizer",
      "origin": "library",
      "sourcePath": "%APPDATA%\\AgyEnvManager\\library\\skills\\academic-humanizer",
      "version": "",
      "envBindings": {
        "windows": { "enabled": true, "mountMode": "copy" },
        "wsl:Ubuntu": { "enabled": true, "mountMode": "symlink" },
        "wsl:archlinux": { "enabled": false, "mountMode": "symlink" }
      }
    }
  ]
}
```
- `kind`: `"skill" | "plugin"`
- `origin`: `"library"`（总库托管）| `"external"`（外部目录/软链，只读识别不抢占）| `"auto-sync"`（官方市场插件，随 `remote_plugin_sync_state.json` 同步）
- `mountMode`: `"symlink" | "copy"`
- **开关执行逻辑**：
  - **Skill 启用**：确保目标环境 `skills/` 目录存在，按 `mountMode` 创建单目录软链或复制目录；若 `.skills-disabled/<name>` 中存在同名本地目录且用户切回启用本地副本，则移回 `skills/<name>`。
  - **Skill 禁用**：若目标处是软链且指向总库或用户确认的源，直接 `unlink`；若是本地实体目录，原子 `rename` 到同级 `.skills-disabled/<name>`；若是未纳入总库的外部软链，弹窗提示或仅提供“断开此软链”确认，不删除其源目标。
  - **Plugin 启停**：写入目标 `~/.gemini/config/config.json`（UTF-8 无 BOM，原子写入临时文件再 `rename`），仅修改 `plugins.<name>.enabled`，完整保留其他键。

### 5.3 WSL 桥接规则
- **枚举发行版**：执行 `wsl.exe -l -q`，按 UTF-16LE 解码 stdout/stderr，**必须校验退出码为 0**，过滤 `docker-desktop` 与含 `Wsl/`、`:` 的异常提示行。失败时返回空列表并在 UI 展示 `wslError`。
- **获取发行版用户主目录**：执行 `wsl.exe -d <distro> -- sh -lc 'printf %s "$HOME"'` 并在会话内缓存（如 Ubuntu -> `/home/ikun`，Arch -> `/home/yua`）。
- **路径双向转换**：
  - Windows `C:\foo\bar` ↔ WSL `/mnt/c/foo/bar`（盘符转小写）
  - WSL `/home/user/...` ↔ Windows `\\wsl.localhost\<distro>\home\user\...`
- **安全执行原则**：所有传给 `wsl.exe` 的 shell 操作均通过位置参数 `-- sh -c '...' _ "$arg1" "$arg2"` 传递，杜绝路径含空格/中文/特殊字符导致命令注入或截断；写入 WSL 的脚本避免 CRLF。

### 5.4 实例监听与动态环境追踪流程
1. 启动时执行一次完整扫描：枚举 WSL 发行版、扫描 `Antigravity.exe` 主进程（忽略含 `--type=` 的渲染/GPU 子进程）、读取各自 `wsl_state.json` 与 `DevToolsActivePort`。
2. 为所有已纳管实例与发现的运行实例的 `<userDataDir>/wsl_state.json` 挂载 `notify` 文件监听器，并启动后台低频对账任务（默认每 3 秒扫描一次进程存活与 PID 变化）。
3. 当 `wsl_state.json` 中的 `distro` 发生变化：
   - 若 `envPolicy == "auto-follow"`：自动更新 `lastSeenDistro` 与 `preferredDistro`，持久化并向前端推送 `env-switched` + `instances-updated` 事件。
   - 若 `envPolicy == "locked"`：更新 `lastSeenDistro` 并标记 `envMismatch: true`，推送告警提示。

### 5.5 多环境会话聚合与只读预览
1. **数据源清单**：
   - Windows 默认 `~/.gemini/antigravity/`
   - 每个 WSL 发行版 `\\wsl.localhost\<distro>\<wslHome>\.gemini\antigravity\`
   - 每个 `isolateHome: true` 实例的 `<homeDir>\.gemini\antigravity\`
2. **快照缓存策略**：
   - 在 `%TEMP%\AgyEnvManager\db-snapshots\<envKey>\` 下维护副本，按源 DB 主文件及 `-wal` 文件的 `(size, mtime)` 判断是否需要刷新复制。
   - 用 `rusqlite` 以 `SQLITE_OPEN_READ_ONLY` 打开临时副本，读取会话摘要列表（若某个未来版本的表结构发生变动，降级回扫描 `brain/<id>/` 目录与 `transcript.jsonl` 首行提取元数据，确保健壮性）。
3. **预览与导出**：
   - 点击会话时才按需读取 `brain/<id>/.system_generated/logs/transcript.jsonl`（按行解析，超长字段做分页/折叠展示）与 `brain/<id>/` 下的产物 `.md` 文件。
   - 「导出 Markdown」将对话摘要与整理后的轮次内容输出为用户选择的 `.md` 文件。

## 6. 界面结构草图（4 个主视图）

```text
+-----------------------------------------------------------------------+
| [图标] Antigravity WSL 控制中心                   [刷新] [最小化到托盘] |
+-----------------+-----------------------------------------------------+
| > 实例与环境    |                                                     |
|   插件与 Skills |  (主内容区)                                          |
|   会话中心      |                                                     |
|   设置与备份    |  1. 实例与环境:                                      |
|                 |     - 顶部: 已运行未纳管实例横幅 -> [一键纳管]       |
|                 |     - 卡片列表: 名称 / 运行状态 / 当前环境徽章 /     |
|                 |       PID & CDP 端口 / [自动跟随|锁定] / 启停/编辑   |
|                 |                                                     |
|                 |  2. 插件与 Skills 矩阵:                              |
|                 |     - 筛选: [全部|Skill|插件] [搜索] [收纳外部]      |
|                 |     - 矩阵表: 行=资产(标注来源) 列=Windows/Ubuntu/   |
|                 |       Arch/隔离Home; 单元格=开关+挂载方式(链/复/外)  |
|                 |                                                     |
|                 |  3. 会话中心:                                        |
|                 |     - 左栏: 环境筛选 + 搜索 + 会话卡片列表           |
|                 |     - 右栏: 只读对话记录 & 产物标签页                |
|                 |       [复制 ID] [打开目录] [导出 Markdown]           |
|                 |                                                     |
|                 |  4. 设置与备份:                                      |
|                 |     - exe 路径 / Profiles 根目录 / 总库目录          |
|                 |     - WSL 默认挂载模式 (软链/复制)                   |
|                 |     - 配置导入 / 导出 (可选打包总库资产 zip)         |
+-----------------+-----------------------------------------------------+
| 状态栏: WSL [Ubuntu, archlinux] | 运行中 2 实例 | 总库 21 Skills       |
+-----------------------------------------------------------------------+
```

## 7. 设计中的默认工程决策（供审阅微调）

以下细节由设计阶段给出合理默认值，如有偏好随时调整：
1. **默认配置与总库根目录**：`%APPDATA%\AgyEnvManager\`（符合 Windows 应用规范，可在设置中改到 D 盘）。
2. **后台进程对账周期**：默认 3 秒（文件变更由 `notify` 实时触发，无需高频扫进程，兼顾低 CPU/内存占用）。
3. **文件编码规范**：所有由本管理器写入的 JSON、清单与导出文件一律使用 **UTF-8 无 BOM**，避免 Node/Electron 侧 `JSON.parse` 失败。
4. **原子写入**：更新任意环境的 `config.json` 与管理器自身配置时，采用“写临时文件 → 原子重命名”策略，防止意外退出写坏 JSON。
5. **非目标插件保护**：`agy-powertools` 仅作用于 Windows Electron 窗口，矩阵中在 WSL 列默认禁用/标注“仅 Windows”，避免误装进 WSL。

## 8. 下一步启动条件

1. 用户审阅并确认本设计文档。
2. 本机完成安装 **Rust 工具链**（`rustc -V`、`cargo -V` 可用）与 **Visual Studio Build Tools（使用 C++ 的桌面开发）**。
3. 以上就绪后，按 `superpowers:writing-plans` 产出分阶段实施计划并正式初始化 Tauri v2 工程。
