# Antigravity WSL 环境管理器（Tauri v2）实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the Tauri v2 (Rust + React/TypeScript) desktop control center for managing multi-environment Antigravity instances, non-invasive plugin/Skill libraries, and read-only cross-environment conversation browsing.

**Architecture:** React 18 + TypeScript + Vite frontend communicates with a modular Rust Tauri v2 backend over 19 typed commands and 2 push events (`instances-updated`, `env-switched`). A standalone mock fallback inside `src/api/bridge.ts` lets the full UI be built, tested, and previewed immediately in a browser while Rust/MSVC finishes installing.

**Tech Stack:** Tauri v2, Rust (serde, notify, rusqlite bundled, zip, chrono, uuid, dirs), React 18, TypeScript 5.7, Vite 6, Vitest 2, lucide-react.

**Spec:** `docs/superpowers/specs/2026-12-25-agy-env-manager-tauri-design.md`

## Global Constraints

- All JSON and Markdown writes must use **UTF-8 without BOM** and atomic temp-file + rename replacement for config files.
- Never patch `app.asar`, inject into processes, or write to Antigravity's `conversation_summaries.db`.
- Never hijack, move, or overwrite external symlinks or directories; disabling a local physical Skill moves it to sibling `.skills-disabled/<name>`.
- `wsl.exe -l -q` must decode UTF-16LE, verify exit code `0`, and filter `docker-desktop` plus error lines containing `Wsl/` or `:`.
- `agy-powertools` must be marked Windows-only (`windowsOnly: true`) and blocked from toggling on in WSL environments.
- Every instance launch must inject `ANTIGRAVITY_USER_DATA_DIR=<userDataDir>`; `HOME`/`USERPROFILE` are only injected when `isolateHome` is explicitly enabled.
- Closing the main window hides to system tray; "退出接管" exits without killing running Antigravity instances.

## Review Focus

1. **`wsl.exe` access denied or error output**: When `wsl.exe -l -q` exits non-zero (e.g., `Wsl/E_ACCESSDENIED`), `wslDistros` must remain `[]` and `wslError` must surface cleanly without corrupting UI state.
2. **Duplicate `userDataDir` or isolated `homeDir` equal to `%USERPROFILE%`**: Saving/editing an instance must reject collisions without mutating the existing profile in memory.
3. **Zip-slip path traversal on config bundle import**: Malicious `../` entries inside imported `.zip` bundles must be rejected before writing to disk.
4. **External `config.json` key preservation**: Toggling a plugin's `enabled` field must preserve all unrelated keys in target `.gemini/config/config.json`.
5. **Offline / locked `conversation_summaries.db` or schema drift**: Conversation browsing must query a temp snapshot (`-wal`/`-shm` copied alongside), open strictly read-only, and fall back to scanning `brain/<id>/transcript.jsonl` if the DB is missing or unreadable.

---

### Task 1: Project Scaffold & App Icons
**Files:**
- Create: `.gitignore`, `package.json`, `tsconfig.json`, `tsconfig.node.json`, `vite.config.ts`, `index.html`
- Create: `src-tauri/icons/32x32.png`, `src-tauri/icons/128x128.png`, `src-tauri/icons/icon.png`, `src-tauri/icons/icon.ico`

- [x] Create root Vite/TS/Tauri configuration files.
- [x] Generate valid RGBA PNG and PNG-embedded ICO icons via Node.js built-in `zlib`.

### Task 2: Shared IPC Contract & Frontend UI (`src/`)
**Files:**
- Create: `src/types/models.ts`
- Create: `src/api/mockData.ts`, `src/api/bridge.ts`, `src/api/bridge.test.ts`
- Create: `src/styles/tokens.css`, `src/styles/app.css`
- Create: `src/components/EnvBadge.tsx`, `src/components/InstanceModal.tsx`, `src/components/DeleteInstanceModal.tsx`
- Create: `src/views/InstancesView.tsx`, `src/views/MatrixView.tsx`, `src/views/ConversationsView.tsx`, `src/views/SettingsView.tsx`
- Create: `src/App.tsx`, `src/main.tsx`

- [x] Define TypeScript models matching Rust `camelCase` serde structs.
- [x] Implement dual-mode bridge (`invoke` in Tauri, stateful mock in browser) for all 19 commands and 2 event streams.
- [x] Build all 4 views with native Windows 11 developer workbench aesthetic.
- [x] Verify `npx tsc --noEmit`, `npx vitest run`, and `npm run build` pass.

### Task 3: Rust Backend (`src-tauri/`)
**Files:**
- Create: `src-tauri/Cargo.toml`, `src-tauri/build.rs`, `src-tauri/tauri.conf.json`, `src-tauri/capabilities/default.json`
- Create: `src-tauri/src/models.rs`, `src-tauri/src/wsl.rs`, `src-tauri/src/config_io.rs`
- Create: `src-tauri/src/instances.rs`, `src-tauri/src/assets_library.rs`, `src-tauri/src/conversations.rs`
- Create: `src-tauri/src/tray.rs`, `src-tauri/src/lib.rs`, `src-tauri/src/main.rs`

- [x] Implement all core modules and unit tests (covering all 5 Review Focus cases).
- [x] Run `cargo check --manifest-path src-tauri/Cargo.toml` and `cargo test --manifest-path src-tauri/Cargo.toml` once Rust + MSVC finish installing.

### Task 4: Desktop Integration Verification
- [ ] Launch `npm run tauri dev` and verify live instance discovery, `wsl_state.json` follow/lock switching, Skill symlink/copy toggles, read-only conversation snapshots, tray hide/exit, and config bundle export/import.
