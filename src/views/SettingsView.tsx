import { useState } from 'react';
import { Download, FolderOpen, LogOut, Save, Upload } from 'lucide-react';
import type { AppConfig, AppSettingsPatch, MountMode } from '../types/models';
import {
  pickDirectory,
  pickExecutable,
  pickOpenBundleFile,
  pickSaveFile,
} from '../api/bridge';

interface SettingsViewProps {
  config: AppConfig;
  onSaveSettings: (patch: AppSettingsPatch) => Promise<void>;
  onExportBundle: (targetPath: string, includeLibraryAssets: boolean) => Promise<void>;
  onImportBundle: (sourcePath: string) => Promise<void>;
  onExitManager: () => Promise<void>;
}

export function SettingsView({
  config,
  onSaveSettings,
  onExportBundle,
  onImportBundle,
  onExitManager,
}: SettingsViewProps) {
  const [antigravityExe, setAntigravityExe] = useState(config.antigravityExe);
  const [profilesRoot, setProfilesRoot] = useState(config.profilesRoot);
  const [libraryRoot, setLibraryRoot] = useState(config.libraryRoot);
  const [defaultWslMountMode, setDefaultWslMountMode] = useState<MountMode>(
    config.defaultWslMountMode,
  );
  const [pollIntervalSeconds, setPollIntervalSeconds] = useState(config.pollIntervalSeconds);
  const [includeAssets, setIncludeAssets] = useState(true);
  const [saving, setSaving] = useState(false);

  async function handleSave() {
    setSaving(true);
    try {
      await onSaveSettings({
        antigravityExe: antigravityExe.trim(),
        profilesRoot: profilesRoot.trim(),
        libraryRoot: libraryRoot.trim(),
        defaultWslMountMode,
        pollIntervalSeconds: Math.max(1, Number(pollIntervalSeconds) || 3),
      });
    } finally {
      setSaving(false);
    }
  }

  async function handleExport() {
    const ext = includeAssets ? 'zip' : 'json';
    const file = await pickSaveFile(
      `agy-env-backup.${ext}`,
      ext,
      includeAssets ? '配置与总库备份 (ZIP)' : '配置文件 (JSON)',
    );
    if (file) {
      await onExportBundle(file, includeAssets);
    }
  }

  async function handleImport() {
    const file = await pickOpenBundleFile();
    if (file) {
      await onImportBundle(file);
    }
  }

  return (
    <>
      <div className="view-header">
        <div>
          <h1 className="view-title">设置与备份</h1>
          <p className="view-desc">管理路径配置、默认 WSL 挂载策略、跨环境配置包导入导出与托盘退出。</p>
        </div>
        <div className="view-actions">
          <button type="button" className="btn btn-primary" onClick={handleSave} disabled={saving}>
            <Save size={14} /> {saving ? '保存中…' : '保存设置'}
          </button>
        </div>
      </div>

      <div className="view-scroll">
        <div className="settings-grid">
          <section className="settings-section">
            <h3>核心路径</h3>
            <div className="field-row">
              <span className="field-label">Antigravity.exe</span>
              <input
                className="input mono"
                value={antigravityExe}
                onChange={(e) => setAntigravityExe(e.target.value)}
              />
              <button
                type="button"
                className="btn"
                onClick={async () => {
                  const p = await pickExecutable(antigravityExe);
                  if (p) setAntigravityExe(p);
                }}
              >
                <FolderOpen size={14} /> 选择
              </button>
            </div>
            <div className="field-row">
              <span className="field-label">Profiles 根目录</span>
              <input
                className="input mono"
                value={profilesRoot}
                onChange={(e) => setProfilesRoot(e.target.value)}
              />
              <button
                type="button"
                className="btn"
                onClick={async () => {
                  const p = await pickDirectory(profilesRoot);
                  if (p) setProfilesRoot(p);
                }}
              >
                <FolderOpen size={14} /> 浏览
              </button>
            </div>
            <div className="field-row">
              <span className="field-label">独立资产总库目录</span>
              <input
                className="input mono"
                value={libraryRoot}
                onChange={(e) => setLibraryRoot(e.target.value)}
              />
              <button
                type="button"
                className="btn"
                onClick={async () => {
                  const p = await pickDirectory(libraryRoot);
                  if (p) setLibraryRoot(p);
                }}
              >
                <FolderOpen size={14} /> 浏览
              </button>
            </div>
          </section>

          <section className="settings-section">
            <h3>运行与挂载默认策略</h3>
            <div className="field-row">
              <span className="field-label">WSL Skill 默认挂载</span>
              <select
                className="select"
                value={defaultWslMountMode}
                onChange={(e) => setDefaultWslMountMode(e.target.value as MountMode)}
              >
                <option value="symlink">单目录软链（一处更新，多处生效）</option>
                <option value="copy">实体复制（完全独立脱耦）</option>
              </select>
              <span />
            </div>
            <div className="field-row">
              <span className="field-label">进程对账间隔（秒）</span>
              <input
                type="number"
                min={1}
                max={60}
                className="input"
                style={{ maxWidth: 120 }}
                value={pollIntervalSeconds}
                onChange={(e) => setPollIntervalSeconds(Number(e.target.value))}
              />
              <span className="hint-text">wsl_state.json 变更由监听实时触发</span>
            </div>
          </section>

          <section className="settings-section">
            <h3>配置与总库备份</h3>
            <label className="checkbox-row" style={{ marginBottom: 12 }}>
              <input
                type="checkbox"
                checked={includeAssets}
                onChange={(e) => setIncludeAssets(e.target.checked)}
              />
              <span>
                导出时一并打包本地总库 Skills / 插件实体文件（ZIP 格式）
              </span>
            </label>
            <div style={{ display: 'flex', gap: 10 }}>
              <button type="button" className="btn" onClick={handleExport}>
                <Download size={14} /> 导出备份
              </button>
              <button type="button" className="btn" onClick={handleImport}>
                <Upload size={14} /> 导入备份
              </button>
            </div>
          </section>

          <section className="settings-section">
            <h3>管理器退出</h3>
            <p className="hint-text" style={{ marginTop: 0 }}>
              关闭主窗口默认最小化到系统托盘。点击下方按钮将退出管理器进程，已运行的 Antigravity 实例不会受到影响。
            </p>
            <button type="button" className="btn btn-danger" onClick={onExitManager}>
              <LogOut size={14} /> 退出接管
            </button>
          </section>
        </div>
      </div>
    </>
  );
}
