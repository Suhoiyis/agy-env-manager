<p align="center">
  <img src="src-tauri/icons/icon.png" width="108" height="108" alt="Antigravity WSL 环境管理器 Logo" />
</p>

<h1 align="center">Antigravity WSL 环境管理器</h1>

<p align="center">
  面向 <strong>Windows + 多 WSL 并行开发</strong>的 Antigravity 桌面控制中心，基于 <strong>Tauri v2（Rust + React/TypeScript）</strong> 构建。<br />
  采用原创 <strong>Windows 11 Fluent Mist</strong> 视觉语言，低常驻内存，支持系统托盘驻留与 Windows 自动化打包分发。
</p>

## 核心功能

### 1. 实例接管与多开隔离
- **自动发现与接管**：实时枚举运行中的 `Antigravity.exe` 主进程、CDP 端口与 `wsl_state.json`，支持一键纳管。
- **动态环境追踪**：支持「自动跟随」与「锁定环境」（偏离时告警并提供同步 / 切回重启）。
- **日常操作手感**：运行中实例支持一键 **前置**（切到前台）、一键 **重启**、防误触确认 **停止** 与按钮加载态；系统托盘实时区分运行中 / 未运行，双击桌面快捷方式已运行时直接前置原窗口。
- **自定义多开隔离**：支持在 Windows 与多个 WSL 发行版下各自多开；可分别勾选隔离 `.gemini/config`（插件与 Skills）、`.gemini/antigravity`（会话与产物）以及 `USERPROFILE`。
- **WSL 租约自动恢复**：扫描或同步完成后，自动关闭扫描前处于 `Stopped` 状态的发行版，不打扰原本就在运行的发行版。
- **远程控制按实例独立管理**：单独开关各实例的 `remoteControlEnabled` 与设备显示名，避免本地多实例之间串对话。
- **开机静默自启**：设置页支持「开机自动启动（静默驻留托盘）」（通过 `--minimized` 写入当前用户启动项，无需管理员权限）。

### 2. 全局与按实例网络代理（含 WSL 适配与送中检测）
- **全局策略与单实例覆盖**：支持「跟随系统 / 自定义 / 直连」，并在每个实例上独立覆盖为不同代理端口（支持 `http` / `https` / `socks5` / `socks5h`），实现“一实例一节点”。
- **无侵入进程注入**：启动实例时同时传入 Chromium 参数（`--proxy-server` / `--proxy-bypass-list` / `--no-proxy-server`）与进程环境变量（`HTTP_PROXY` / `HTTPS_PROXY` / `NO_PROXY` / `ALL_PROXY`），强制保留 `localhost, 127.0.0.1, ::1` 直连白名单，不修改系统设置或 WSL `~/.bashrc`。
- **WSL NAT 自动网关映射**：自动读取 `~/.wslconfig` 判断 `NAT` / `Mirrored` 模式；NAT 模式下自动将 `127.0.0.1` / `localhost` 改写为宿主机默认网关 IP 并经由 `WSLENV` 透传进发行版，Mirrored 模式保持回环地址。
- **Antigravity 后端与送中三态探测**：支持从 Windows 宿主机或 WSL 发行版内部一键实测，并行检测 Google 连通性、Antigravity 后端（`cloudcode-pa.googleapis.com`）可达性与 Google 出口地区（识别 `CN` 疑似送中及不支持地区并黄灯告警，对 `HK`/`MO` 温和标注），无需登录凭证。

### 3. 自绘融合顶栏、托盘关闭策略与实用工具
- **Win11 极简融合自绘顶栏（44px）**：取消系统原生标题栏，保留原生阴影与边缘缩放；右侧提供 Win11 风格最小化 / 最大化 / 关闭三键与 `⋯` 应用菜单。
- **托盘常驻与关闭行为策略**：运行时常驻托盘，左键单击切换主窗口显隐；首次点击关闭弹出提示框选择「最小化到托盘」或「直接退出程序」（支持记住选择、设置页随时调整），彻底退出时主动移除托盘图标避免残留。
- **命令与快速搜索（`Ctrl+K` / `Ctrl+Shift+P`）**：支持一键搜索并启动/前置实例、跳转历史会话或执行应用动作。
- **进程资源管理器**：按实例聚合展示管理器自身（含 WebView2）与各运行中 `Antigravity.exe` 的内存占用、子进程数与明细，支持每 3 秒自动刷新、一键前置或停止。
- **关于、反馈与合规信息**：内置「关于」（版本号、Git Commit、提交/构建日期、技术栈版本、作者与仓库链接及复制诊断信息）、GitHub 问题反馈预填、快捷键与贴士、本地隐私说明与 MIT 许可证查看。

### 4. 任务栏独立图标与快捷方式
- **每个实例独立四选一（含实时预览）**：在新建或编辑实例时，可分别为每个实例选择 **原版无角标**、**自动角标**（来自 **Simple Icons（CC0 公共领域）** 的发行版标准 Logo：Windows / Arch / Ubuntu / Debian / Fedora / Kali / openSUSE / Alpine / NixOS / Manjaro / CentOS / Rocky / 通用 Linux）、**自定义角标**（上传 `.png` / `.ico` 裁成圆形徽章）或 **替换整图**，并实时预览合成效果；实例详情页提供「有未保存更改」提示与一键「还原」。
- **任务栏独立分组**：可在设置页开关「任务栏拆分为独立分组」，开启后不同实例各自独立成组，不再叠成同一个按钮。
- **桌面 & 开始菜单快捷方式**：新建或编辑实例时可一键创建桌面 / 开始菜单快捷方式（通过 `--launch-instance <id>` 轻量直启，自动带齐环境变量并应用对应实例图标）。添加到开始菜单后，按 `Win` 键搜索实例名右键即可固定到「开始」屏幕或任务栏。

### 5. 全链路资产同步与独立总库
- **完整覆盖 Antigravity 五大自定义体系**：**Skills**、**插件**、**独立 MCP（`mcp_config.json`）**、**全局 Rules（`GEMINI.md` / `AGENTS.md` / `rules/*.md`）** 与 **全局 Hooks（`hooks.json`）**。
- **全部无损停用**：Skill 移入 `.skills-disabled/`、Rule 移入 `.rules-disabled/`、插件写 `enabled: false`、MCP 写 `disabled: true`、Hook 写 `enabled: false`，绝不删除用户源文件与密钥。
- **合并 / 镜像同步与差异检测**：默认「合并」模式保留目标独有资产，可选「镜像」模式完全对齐（带二次确认）；支持基于规范化内容哈希检测差异并一键覆盖更新。
- **安全护栏提醒与总库备份**：当 Windows 已启用 `delete-guard` / `command-guard` 而某 WSL 实例未启用时，显示安静的顶部提示条（支持一键开启或忽略）；支持一键全部入库、刷新总库以及导出/导入含实体文件的 ZIP 备份包。

### 6. 全局统一设置与新建实例继承
- **统一系统偏好**：一键同步防止休眠（`keepComputerAwake`）、保留在托盘（`runInBackground`）、系统通知与事件提示音。
- **仅主实例自动更新**：避免多个共享安装目录的实例重复下载更新缓存。
- **新建实例一站式模板继承**：创建时可一次性勾选继承 `通用偏好 / 全局 Rules / Skills / 插件 / 独立 MCP / 全局 Hooks`（自动剥离远程控制与窗口运行态）。

### 7. 只读跨环境会话中心
- 离线快照读取各环境 `conversation_summaries.db`（自动过滤 `tempmediaStorage` 等非会话目录），不持有数据库文件锁，绝不改写原数据；支持搜索、筛选、预览对话与产物、复制 ID 及导出 Markdown。

## 目录结构

```text
agy-env-manager/
├── .github/workflows/build-release.yml  # GitHub Actions Windows 自动打包与 Release 发布
├── public/                              # 网页端 favicon.svg
├── src/                                 # React + TypeScript + Vite 前端
│   ├── api/                             # Tauri IPC 封装、浏览器预览 Mock 与 Vitest 测试
│   ├── components/                      # 侧栏、分段控件、弹窗、护栏提示条与代理检测横幅
│   ├── i18n/                            # 中英文双语国际化文案
│   ├── styles/                          # Fluent Mist 设计令牌与样式
│   ├── types/                           # 前后端共享数据模型类型
│   └── views/                           # 实例与环境 / 资产与配置 / 会话中心 / 设置与备份
├── src-tauri/                           # Rust Tauri v2 后端
│   ├── icons/                           # 应用原创图标矢量源（app-icon.svg）、多尺寸 PNG 与混合格式 icon.ico
│   ├── assets/distro-badges/            # CC0 Simple Icons 发行版角标 PNG 与归属说明
│   └── src/
│       ├── assets_library.rs            # 五大资产扫描、无损开关、合并/镜像同步、护栏体检
│       ├── config_io.rs                 # UTF-8 无 BOM 原子读写与 ZIP 导入导出
│       ├── conversations.rs             # 只读快照会话浏览器与 Markdown 导出
│       ├── instance_prefs.rs            # 全局统一设置、主实例策略与模板继承
│       ├── instances.rs                 # 进程发现、环境监听、启停与多开隔离注入
│       ├── proxy.rs                     # 全局与单实例代理策略、WSL NAT 网关映射与 Antigravity/送中探测
│       ├── tray.rs                      # 系统托盘驻留与菜单
│       ├── window_icons.rs              # 图标合成、Win32 任务栏分组与快捷方式管理
│       └── wsl.rs                       # WSL 单飞缓存、租约自动恢复与安全路径转换
├── docs/superpowers/                    # 设计文档与实施计划归档
├── legacy-winforms/                     # 早期 C# WinForms 过渡原型归档
└── PLAN.md                              # 早期调研事实底稿
```

## 开发与验证

### 前端检查与测试
```bash
npm install
npx tsc --noEmit
npx vitest run
npm run build
```

### Rust 后端检查与测试
```bash
cargo check --manifest-path src-tauri/Cargo.toml
cargo test --manifest-path src-tauri/Cargo.toml
```

### Windows 发布打包
项目通过 [build-release.yml](.github/workflows/build-release.yml) 在 GitHub Actions（`windows-latest`）自动编译打包：
- 推送 `main` 会生成 `agy-env-manager-windows-x64` 构建产物（包含 NSIS 安装版 `*_x64-setup.exe` 与便携版 `agy-env-manager-portable-x64.exe`）。
- 推送 `v*` 标签会自动创建 GitHub Release 并挂载上述文件。

## 致谢与许可

- 本项目基于 [MIT License](LICENSE) 开源（Copyright © 2026 Suhoiyis）。
- 应用主图标（`src-tauri/icons/app-icon.svg`、`public/favicon.svg` 及导出的 PNG / `icon.ico`）为本项目原创矢量设计。
- Linux 发行版角标 PNG 光栅化自 [Simple Icons](https://github.com/simple-icons/simple-icons)（CC0 1.0 Universal Public Domain），详请参阅 `src-tauri/assets/distro-badges/ATTRIBUTION.txt`。
