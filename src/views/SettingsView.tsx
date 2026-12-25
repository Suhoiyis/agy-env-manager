import { useEffect, useState } from 'react';
import { FolderOpen } from 'lucide-react';
import type { AppConfig, AppSettingsPatch, MountMode } from '../types/models';
import {
  pickDirectory,
  pickExecutable,
  pickOpenBundleFile,
  pickSaveFile,
} from '../api/bridge';
import { SegmentedControl } from '../components/SegmentedControl';
import type { ThemePref } from '../components/ThemeManager';

interface SettingsViewProps {
  config: AppConfig;
  theme: ThemePref;
  reduceMotion: boolean;
  onThemeChange: (next: ThemePref) => void;
  onReduceMotionChange: (next: boolean) => void;
  onSaveSettings: (patch: AppSettingsPatch) => Promise<void>;
  onExportBundle: (targetPath: string, includeLibraryAssets: boolean) => Promise<void>;
  onImportBundle: (sourcePath: string) => Promise<void>;
  onExitManager: () => Promise<void>;
}

export function SettingsView({
  config,
  theme,
  reduceMotion,
  onThemeChange,
  onReduceMotionChange,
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
  const [defaultIsolateConfig, setDefaultIsolateConfig] = useState(
    config.defaultIsolateConfig ?? true,
  );
  const [defaultIsolateConversations, setDefaultIsolateConversations] = useState(
    config.defaultIsolateConversations ?? true,
  );
  const [defaultIsolateUserProfile, setDefaultIsolateUserProfile] = useState(
    config.defaultIsolateUserProfile ?? true,
  );
  const [includeAssets, setIncludeAssets] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setAntigravityExe(config.antigravityExe);
    setProfilesRoot(config.profilesRoot);
    setLibraryRoot(config.libraryRoot);
    setDefaultWslMountMode(config.defaultWslMountMode);
    setPollIntervalSeconds(config.pollIntervalSeconds);
    setDefaultIsolateConfig(config.defaultIsolateConfig ?? true);
    setDefaultIsolateConversations(config.defaultIsolateConversations ?? true);
    setDefaultIsolateUserProfile(config.defaultIsolateUserProfile ?? true);
  }, [config]);

  const isDirty =
    antigravityExe !== config.antigravityExe ||
    profilesRoot !== config.profilesRoot ||
    libraryRoot !== config.libraryRoot ||
    defaultWslMountMode !== config.defaultWslMountMode ||
    Number(pollIntervalSeconds) !== config.pollIntervalSeconds ||
    defaultIsolateConfig !== (config.defaultIsolateConfig ?? true) ||
    defaultIsolateConversations !== (config.defaultIsolateConversations ?? true) ||
    defaultIsolateUserProfile !== (config.defaultIsolateUserProfile ?? true);

  async function handleSave() {
    setSaving(true);
    try {
      await onSaveSettings({
        antigravityExe: antigravityExe.trim(),
        profilesRoot: profilesRoot.trim(),
        libraryRoot: libraryRoot.trim(),
        defaultWslMountMode,
        pollIntervalSeconds: Math.max(1, Number(pollIntervalSeconds) || 3),
        defaultIsolateConfig,
        defaultIsolateConversations,
        defaultIsolateUserProfile,
      });
    } finally {
      setSaving(false);
    }
  }

  function handleDiscard() {
    setAntigravityExe(config.antigravityExe);
    setProfilesRoot(config.profilesRoot);
    setLibraryRoot(config.libraryRoot);
    setDefaultWslMountMode(config.defaultWslMountMode);
    setPollIntervalSeconds(config.pollIntervalSeconds);
    setDefaultIsolateConfig(config.defaultIsolateConfig ?? true);
    setDefaultIsolateConversations(config.defaultIsolateConversations ?? true);
    setDefaultIsolateUserProfile(config.defaultIsolateUserProfile ?? true);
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
    <main className="view">
      <div className="section-head">
        <h2>外观</h2>
      </div>
      <div className="list">
        <div className="list-item">
          <div className="pref-row">
            <div className="pref-who">
              <div className="pref-name">主题外观</div>
              <div className="pref-sub">跟随系统自动切换浅色或深色</div>
            </div>
            <div className="pref-ctl">
              <SegmentedControl
                variant="compact"
                value={theme}
                onChange={onThemeChange}
                options={[
                  { value: 'system', label: '跟随系统' },
                  { value: 'light', label: '浅色' },
                  { value: 'dark', label: '深色' },
                ]}
              />
            </div>
          </div>
        </div>
        <div className="list-item">
          <div className="pref-row">
            <div className="pref-who">
              <div className="pref-name">减弱动效</div>
              <div className="pref-sub">关闭滑块弹簧、图标微动效和页面过渡</div>
            </div>
            <div className="pref-ctl">
              <SegmentedControl
                variant="compact"
                value={reduceMotion ? 'on' : 'off'}
                onChange={(v) => onReduceMotionChange(v === 'on')}
                options={[
                  { value: 'off', label: '关' },
                  { value: 'on', label: '开' },
                ]}
              />
            </div>
          </div>
        </div>
      </div>

      <div className="section-head">
        <h2>路径与运行策略</h2>
      </div>
      <div className="list">
        <div className="list-item">
          <div className="pref-row">
            <div className="pref-who">
              <div className="pref-name">Antigravity.exe</div>
            </div>
            <div className="pref-ctl">
              <div className="inline-path">
                <input
                  className="field-input mono"
                  value={antigravityExe}
                  onChange={(e) => setAntigravityExe(e.target.value)}
                />
                <button
                  type="button"
                  className="browse-btn"
                  title="选择可执行文件"
                  onClick={async () => {
                    const p = await pickExecutable(antigravityExe);
                    if (p) setAntigravityExe(p);
                  }}
                >
                  <FolderOpen size={14} />
                </button>
              </div>
            </div>
          </div>
        </div>
        <div className="list-item">
          <div className="pref-row">
            <div className="pref-who">
              <div className="pref-name">Profiles 根目录</div>
            </div>
            <div className="pref-ctl">
              <div className="inline-path">
                <input
                  className="field-input mono"
                  value={profilesRoot}
                  onChange={(e) => setProfilesRoot(e.target.value)}
                />
                <button
                  type="button"
                  className="browse-btn"
                  title="浏览目录"
                  onClick={async () => {
                    const p = await pickDirectory(profilesRoot);
                    if (p) setProfilesRoot(p);
                  }}
                >
                  <FolderOpen size={14} />
                </button>
              </div>
            </div>
          </div>
        </div>
        <div className="list-item">
          <div className="pref-row">
            <div className="pref-who">
              <div className="pref-name">独立资产总库</div>
              <div className="pref-sub">存放跨环境复用的 Skills 与插件副本</div>
            </div>
            <div className="pref-ctl">
              <div className="inline-path">
                <input
                  className="field-input mono"
                  value={libraryRoot}
                  onChange={(e) => setLibraryRoot(e.target.value)}
                />
                <button
                  type="button"
                  className="browse-btn"
                  title="浏览目录"
                  onClick={async () => {
                    const p = await pickDirectory(libraryRoot);
                    if (p) setLibraryRoot(p);
                  }}
                >
                  <FolderOpen size={14} />
                </button>
              </div>
            </div>
          </div>
        </div>
        <div className="list-item">
          <div className="pref-row">
            <div className="pref-who">
              <div className="pref-name">WSL Skill 默认挂载</div>
              <div className="pref-sub">单目录软链可一处修改多处生效</div>
            </div>
            <div className="pref-ctl">
              <SegmentedControl
                variant="compact"
                value={defaultWslMountMode}
                onChange={setDefaultWslMountMode}
                options={[
                  { value: 'symlink', label: '软链' },
                  { value: 'copy', label: '实体复制' },
                ]}
              />
            </div>
          </div>
        </div>
        <div className="list-item">
          <div className="pref-row">
            <div className="pref-who">
              <div className="pref-name">进程对账间隔</div>
              <div className="pref-sub">wsl_state.json 变更仍由文件监听实时触发</div>
            </div>
            <div className="pref-ctl">
              <input
                type="number"
                min={1}
                max={60}
                className="field-input tabular"
                style={{ width: 76, textAlign: 'center' }}
                value={pollIntervalSeconds}
                onChange={(e) => setPollIntervalSeconds(Number(e.target.value))}
              />
              <span className="hint-line">秒</span>
            </div>
          </div>
        </div>
      </div>

      <div className="section-head">
        <h2>多开默认隔离项</h2>
      </div>
      <div className="list">
        <div className="list-item">
          <div className="pref-row">
            <div className="pref-who">
              <div className="pref-name">插件与 Skills 配置（.gemini/config）</div>
              <div className="pref-sub">隔离插件列表、Skills 挂载与 config.json，各实例互不影响</div>
            </div>
            <div className="pref-ctl">
              <button
                type="button"
                role="switch"
                aria-checked={defaultIsolateConfig}
                className={`lib-switch ${defaultIsolateConfig ? 'on' : ''}`}
                onClick={() => setDefaultIsolateConfig((v) => !v)}
              >
                <i />
              </button>
            </div>
          </div>
        </div>
        <div className="list-item">
          <div className="pref-row">
            <div className="pref-who">
              <div className="pref-name">会话记录与产物（.gemini/antigravity）</div>
              <div className="pref-sub">隔离历史对话、brain 产物与插件数据；关闭则同环境多开共享会话</div>
            </div>
            <div className="pref-ctl">
              <button
                type="button"
                role="switch"
                aria-checked={defaultIsolateConversations}
                className={`lib-switch ${defaultIsolateConversations ? 'on' : ''}`}
                onClick={() => setDefaultIsolateConversations((v) => !v)}
              >
                <i />
              </button>
            </div>
          </div>
        </div>
        <div className="list-item">
          <div className="pref-row">
            <div className="pref-who">
              <div className="pref-name">Windows 用户目录（USERPROFILE）</div>
              <div className="pref-sub">仅本地 Windows 全隔离时生效，使 Electron 主进程目录一并隔离；关闭可保留终端 %USERPROFILE%</div>
            </div>
            <div className="pref-ctl">
              <button
                type="button"
                role="switch"
                aria-checked={defaultIsolateUserProfile}
                className={`lib-switch ${defaultIsolateUserProfile ? 'on' : ''}`}
                onClick={() => setDefaultIsolateUserProfile((v) => !v)}
              >
                <i />
              </button>
            </div>
          </div>
        </div>
      </div>

      <div className="section-head">
        <h2>备份与迁移</h2>
      </div>
      <div className="list">
        <div className="list-item">
          <div className="pref-row">
            <div className="pref-who">
              <div className="pref-name">打包总库实体文件</div>
              <div className="pref-sub">导出为 ZIP，包含本地 Skills 与插件副本</div>
            </div>
            <div className="pref-ctl">
              <button
                type="button"
                role="switch"
                aria-checked={includeAssets}
                className={`lib-switch ${includeAssets ? 'on' : ''}`}
                onClick={() => setIncludeAssets((v) => !v)}
              >
                <i />
              </button>
            </div>
          </div>
        </div>
        <div className="list-item">
          <div className="pref-row">
            <div className="pref-who">
              <div className="pref-name">跨环境配置包</div>
              <div className="pref-sub">包含实例列表与资产开关状态</div>
            </div>
            <div className="pref-ctl">
              <button type="button" className="pill-btn ring sm" onClick={() => void handleImport()}>
                导入备份
              </button>
              <button type="button" className="pill-btn ring sm" onClick={() => void handleExport()}>
                导出备份
              </button>
            </div>
          </div>
        </div>
      </div>

      <div className="section-head">
        <h2>管理器</h2>
      </div>
      <div className="list">
        <div className="list-item">
          <div className="pref-row">
            <div className="pref-who">
              <div className="pref-name">退出接管</div>
              <div className="pref-sub">关闭管理器进程，已运行的 Antigravity 实例不受影响</div>
            </div>
            <div className="pref-ctl">
              <button type="button" className="pill-btn danger sm" onClick={() => void onExitManager()}>
                退出接管
              </button>
            </div>
          </div>
        </div>
      </div>

      {isDirty && (
        <div className="save-bar" role="status">
          <span className="save-bar-note">有未保存的设置更改</span>
          <div style={{ display: 'flex', gap: 6 }}>
            <button type="button" className="pill-btn sm" onClick={handleDiscard}>
              还原
            </button>
            <button
              type="button"
              className="pill-btn primary sm"
              onClick={() => void handleSave()}
              disabled={saving}
            >
              {saving ? '保存中…' : '保存更改'}
            </button>
          </div>
        </div>
      )}
    </main>
  );
}
