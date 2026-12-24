# Antigravity WSL 环境管理器

面向 **Windows + WSL 多环境并行开发**的 Antigravity 桌面控制中心。

当前正从早期的 C# WinForms 原型转向正式的 **Tauri v2（Rust + React/TypeScript）** 桌面端；在正式脚手架搭建前，旧版 WinForms 工具已修复并编译归档到 `legacy-winforms/` 供过渡使用。

## 目录结构

- `docs/superpowers/specs/2026-12-25-agy-env-manager-tauri-design.md`：**Tauri v2 正式设计文档**（待审阅确认，且需本机安装 Rust 工具链与 MSVC C++ 构建工具后再启动脚手架）
- `legacy-winforms/`：已修复已知问题并编译验证的过渡版 C# WinForms 管理器
  - `AgyEnvManager.exe`：单文件可执行程序（可直接运行）
  - `src/Program.cs`：源码（UTF-8 无 BOM、编辑冲突保护、外部 `HomeDir` 清理、动态 `Antigravity.exe` 路径与 WSL 退出码校验）
  - `build.bat`：一键重新编译（传 `--nopause` 可跳过末尾暂停）
- `probe.ps1`：只读环境探测脚本（已修复 `wsl.exe` 错误过滤与无 BOM `-OutFile` 输出）
- `p0/`：P0 隔离对比验证包（仅使用 `D:\AGY-Profiles\_P0-Test`，不会动现有实例）
  - `run-p0-home-only.cmd` / `run-p0-both.cmd` / `run-p0.ps1` / `cleanup-p0.cmd`
- `PLAN.md`：早期调研记录与事实底稿

## 快速使用

1. **审阅 Tauri v2 设计并准备环境**：查看 [设计文档](docs/superpowers/specs/2026-12-25-agy-env-manager-tauri-design.md)，安装 Rust（`rustup`）与 Visual Studio Build Tools（勾选「使用 C++ 的桌面开发」）。
2. **过渡使用旧版管理器**：直接运行 `legacy-winforms\AgyEnvManager.exe`；若需重新编译，执行 `legacy-winforms\build.bat`。
3. **只读探测本机环境**：运行 `powershell -NoProfile -ExecutionPolicy Bypass -File .\probe.ps1`。
4. **P0 隔离对照测试**：按需双击 `p0\run-p0-home-only.cmd` 或 `p0\run-p0-both.cmd`，测完双击 `p0\cleanup-p0.cmd`。
