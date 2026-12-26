# 系统托盘关闭策略与 Win11 融合自绘顶栏设计文档

- **日期**：2026-12-27
- **状态**：已确认（方案一：纯 Tauri v2 原生能力 + 零新增依赖）
- **仓库**：`https://github.com/Suhoiyis/agy-env-manager`

## 1. 背景与目标

本项目当前存在两项体验缺口：
1. 关闭主窗口时无条件静默隐藏到系统托盘，用户无法得知程序仍在后台运行，也无法选择「直接退出」或记住偏好；且托盘左键点击仅唤出窗口，不能切换显隐。
2. 窗口使用 Windows 原生标题栏，与内部 46px 顶栏形成双层头部，占用纵向空间且缺乏正规桌面软件的全局搜索、进程资源查看、关于/许可证/隐私说明与问题反馈入口。

目标：
- 提供完整的**托盘常驻与关闭退出策略**（首次关闭询问、记住选择、设置页随时修改、彻底退出时移除托盘图标防幽灵残留）。
- 取消系统原生标题栏，升级为 **44px Win11 极简融合自绘顶栏**，延续项目现有 Fluent Mist 设计体系（`tokens.css` / `app.css`）。
- 剔除与侧栏/设置页重复的 VS Code 式菜单项，收口为干净的 **`⋯` 下拉菜单**，并提供 **三合一命令与快速搜索面板（`Ctrl+K`）** 与 **按实例聚合的进程资源管理器**。
- 补齐仓库根目录 **MIT License**（`Copyright (c) 2026 Suhoiyis`）。

## 2. 非目标

- 不在自绘顶栏复制侧栏导航项（实例 / 资产 / 会话 / 设置）或编辑器专属项（选区、打开/保存文件、复制工作区、终端启动器等）。
- 不引入 `sysinfo`、`tauri-plugin-opener`、Tailwind、Radix 或 cmdk 等新依赖。
- 不实现 Win32 `WM_NCHITTEST` 子类化的最大化按钮 Snap Layout 悬停气泡（仍支持系统 `Win+方向键` 与拖边贴靠）。
- 退出管理器绝不强制关闭用户已运行的 `Antigravity.exe` 实例。

## 3. 方案选择

- **方案一（已选）：纯 Tauri v2 原生能力 + 零新增依赖**
  - `tauri.conf.json` 设置 `decorations: false`、`shadow: true`，配合 `@tauri-apps/api/window` 与 `data-tauri-drag-region` 实现拖拽、双击最大化及自绘 `─ □ ×`。
  - 进程资源管理器复用项目现有的 `hidden_command("powershell")` + `Get-CimInstance Win32_Process` 模式，在 Rust 中单次查询并按 `ParentProcessId` 聚合进程树。
  - `build.rs` 静态注入 Git commit / commit date / 构建日期 / rustc 版本；`vite.config.ts` 注入 React 与 Vite 版本。
  - 外链在 Rust 中严格校验 `https://` 协议与长度、无控制字符后调用 `explorer.exe <url>`（避免 `cmd /c start` 截断 `&` 参数）。
- **方案二（未选）：引入 `sysinfo`、`tauri-plugin-opener` 与 Win32 子类化补丁**
  - 虽可加速进程采样并支持最大化悬停气泡，但增加依赖体积与 WebView2 子类化维护成本。

## 4. 模块设计

### 4.1 后端（`src-tauri/`）
- `build.rs`：静态注入 `AGY_GIT_COMMIT`、`AGY_GIT_COMMIT_DATE`、`AGY_BUILD_DATE`（纯 Rust `SystemTime` 转 UTC `YYYY-MM-DD`）、`AGY_RUSTC_VERSION`，失败统一降级 `"unknown"`。
- `models.rs`：新增 `CloseBehavior`（`ask` 默认 / `minimize-to-tray` / `exit`）、`AppConfig.close_behavior`、`AppSettingsPatch.close_behavior`、`AppMetaInfo`、`ProcessChildEntry`、`ProcessTreeEntry`、`ProcessExplorerSnapshot`。
- `config_io.rs`：默认 `close_behavior = CloseBehavior::Ask`，旧配置反序列化通过 `#[serde(default)]` 自动兼容。
- `app_info.rs`：组装 `AppMetaInfo` 与严格校验的 `open_external_url`。
- `tray.rs`：
  - `toggle_main_window`：仅判断 `is_visible() && !is_minimized()`，可见时隐藏，否则唤出并聚焦（不依赖 `is_focused()`）。
  - `cleanup_tray_and_exit`：设置 `allow_exit = true`，先 `set_visible(false)` 再 `remove_tray_by_id("main-tray")`，最后 `app.exit(0)`。
- `process_explorer.rs`：单次 PowerShell 查询 `Win32_Process`，同批结果解析运行中的 `Antigravity.exe` 主进程并按 `ParentProcessId` 聚合管理器自身（含 WebView2）与各实例进程树，带 `visited` 防环，子进程按内存降序排列。
- `lib.rs`：
  - `WindowEvent::CloseRequested` 根据 `close_behavior` 决定直接隐藏、清理托盘并退出，或聚焦窗口并发射 `app://close-requested`。
  - 新增 IPC 命令：`get_app_meta_info`、`open_external_url`、`get_process_explorer`、`resolve_close_request`。

### 4.2 前端（`src/`）
- 沿用 React 18 + TypeScript 5 + Vite 6 + 原生 CSS Tokens + `lucide-react` + `@tauri-apps/api`。
- `TitleBar.tsx`：44px 融合自绘顶栏，与 `.side-top` 齐平；侧栏展开时居中放紧凑 `Ctrl+K` 搜索条，侧栏收起时让位给分段导航并收敛搜索按钮到右侧；窗口三键 `46px × 44px` 贴边，关闭悬浮 `#c42b1c` 白字，失焦柔和降透明度。
- `AppMenu.tsx`：`⋯` 触发 Fluent MenuFlyout，包含：
  - 组 1：命令与快速搜索、进程资源管理器、打开数据目录（配置目录 / 独立总库 / Profiles 根目录）
  - 组 2：快捷键与使用提示、项目文档、报告问题（预填版本/Commit/OS/WSL 摘要）、查看许可证（MIT + Simple Icons 致谢）、本地隐私说明、关于（版本/Commit/日期/技术栈/作者 `Suhoiyis`/仓库链接 + 复制诊断信息）
  - 组 3：彻底退出程序
- `CommandPalette.tsx`：`Ctrl+K` / `Ctrl+Shift+P` 三合一搜索面板（实例 / 历史会话 / 应用动作），支持 `↑/↓/Enter/Esc`，高亮行带左侧 3px 强调色竖条。
- `CloseConfirmModal.tsx`：单选卡片（默认「最小化到托盘」）+「记住我的选择，下次不再询问」（默认不勾选）+「取消 / 确定」。
- `ProcessExplorerModal.tsx`：按实例聚合可展开表格，每 3 秒自动刷新，关闭即停，支持前置/停止实例。
- `AboutModal.tsx` / `InfoModal.tsx`：关于、MIT 许可证、隐私说明、快捷键与贴士弹窗。
- `SettingsView.tsx`：在「管理器」分组新增「关闭窗口时的行为」分段控件。

## 5. 边界与安全约束

- `open_external_url` 仅允许 `https://`、长度 ≤ 4096、无空白及控制字符。
- `process_explorer` 防止 PID 父子环导致的无限递归，且跨实例不重复计入同一子进程。
- 所有新增动效遵守 `@media (prefers-reduced-motion: reduce)` 和 `:root[data-motion="reduce"]`。
- 浏览器预览模式提供完整 Mock，支持无 Tauri 环境下测试关闭确认框、搜索面板、进程资源管理器与关于弹窗。
