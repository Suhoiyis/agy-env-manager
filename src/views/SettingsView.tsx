import { useEffect, useState } from 'react';
import { FolderOpen } from 'lucide-react';
import type {
  AppConfig,
  AppSettingsPatch,
  AutoUpdatePolicy,
  CloseBehavior,
  GlobalInstancePrefs,
  GlobalPrefsState,
  InstanceViewItem,
  MountMode,
} from '../types/models';
import {
  getAutostartEnabled,
  pickDirectory,
  pickExecutable,
  pickOpenBundleFile,
  pickSaveFile,
  setAutostartEnabled,
} from '../api/bridge';
import { SegmentedControl } from '../components/SegmentedControl';
import type { ThemePref } from '../components/ThemeManager';

interface SettingsViewProps {
  config: AppConfig;
  managedInstances: InstanceViewItem[];
  globalPrefsState: GlobalPrefsState | null;
  theme: ThemePref;
  reduceMotion: boolean;
  onThemeChange: (next: ThemePref) => void;
  onReduceMotionChange: (next: boolean) => void;
  onSaveGlobalPrefs: (prefs: GlobalInstancePrefs) => Promise<void>;
  onSaveSettings: (patch: AppSettingsPatch) => Promise<void>;
  onExportBundle: (targetPath: string, includeLibraryAssets: boolean) => Promise<void>;
  onImportBundle: (sourcePath: string) => Promise<void>;
  onExitManager: () => Promise<void>;
  onNotify?: (message: string, kind?: 'info' | 'warn' | 'error') => void;
}

const DEFAULT_GLOBAL_PREFS: GlobalInstancePrefs = {
  initialized: false,
  keepComputerAwake: false,
  runInBackground: false,
  enableNotifications: true,
  enableSounds: true,
  autoUpdatePolicy: 'primary-only',
  primaryInstanceId: '',
};

export function SettingsView({
  config,
  managedInstances,
  globalPrefsState,
  theme,
  reduceMotion,
  onThemeChange,
  onReduceMotionChange,
  onSaveGlobalPrefs,
  onSaveSettings,
  onExportBundle,
  onImportBundle,
  onExitManager,
  onNotify,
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
  const [separateTaskbarIcons, setSeparateTaskbarIcons] = useState(
    config.separateTaskbarIcons ?? true,
  );
  const [autostart, setAutostart] = useState(false);
  const [autostartBusy, setAutostartBusy] = useState(false);
  const [includeAssets, setIncludeAssets] = useState(true);
  const [saving, setSaving] = useState(false);
  const [syncingGlobal, setSyncingGlobal] = useState(false);

  useEffect(() => {
    let active = true;
    getAutostartEnabled()
      .then((enabled) => {
        if (active) setAutostart(enabled);
      })
      .catch(() => {
        // Non-fatal
      });
    return () => {
      active = false;
    };
  }, []);

  async function handleToggleAutostart() {
    setAutostartBusy(true);
    try {
      const next = await setAutostartEnabled(!autostart);
      setAutostart(next);
      onNotify?.(next ? '已开启开机自动启动（静默驻留托盘）' : '已关闭开机自动启动', 'info');
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setAutostartBusy(false);
    }
  }

  const globalPrefs = globalPrefsState?.prefs ?? config.globalInstancePrefs ?? DEFAULT_GLOBAL_PREFS;
  const resolvedPrimaryName = globalPrefsState?.resolvedPrimaryName || '未指定';

  async function applyGlobalPatch(patch: Partial<GlobalInstancePrefs>) {
    setSyncingGlobal(true);
    try {
      await onSaveGlobalPrefs({
        ...globalPrefs,
        ...patch,
      });
    } finally {
      setSyncingGlobal(false);
    }
  }

  useEffect(() => {
    setAntigravityExe(config.antigravityExe);
    setProfilesRoot(config.profilesRoot);
    setLibraryRoot(config.libraryRoot);
    setDefaultWslMountMode(config.defaultWslMountMode);
    setPollIntervalSeconds(config.pollIntervalSeconds);
    setDefaultIsolateConfig(config.defaultIsolateConfig ?? true);
    setDefaultIsolateConversations(config.defaultIsolateConversations ?? true);
    setDefaultIsolateUserProfile(config.defaultIsolateUserProfile ?? true);
    setSeparateTaskbarIcons(config.separateTaskbarIcons ?? true);
  }, [config]);

  const isDirty =
    antigravityExe !== config.antigravityExe ||
    profilesRoot !== config.profilesRoot ||
    libraryRoot !== config.libraryRoot ||
    defaultWslMountMode !== config.defaultWslMountMode ||
    Number(pollIntervalSeconds) !== config.pollIntervalSeconds ||
    defaultIsolateConfig !== (config.defaultIsolateConfig ?? true) ||
    defaultIsolateConversations !== (config.defaultIsolateConversations ?? true) ||
    defaultIsolateUserProfile !== (config.defaultIsolateUserProfile ?? true) ||
    separateTaskbarIcons !== (config.separateTaskbarIcons ?? true);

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
        separateTaskbarIcons,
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
    setSeparateTaskbarIcons(config.separateTaskbarIcons ?? true);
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
        <div className="list-item">
          <div className="pref-row">
            <div className="pref-who">
              <div className="pref-name">任务栏拆分为独立分组</div>
              <div className="pref-sub">开启后不同实例在任务栏各自独立成组、不再叠在一起；每个实例的图标样式（原版 / 自动角标 / 自定义）可在实例详情中单独选择</div>
            </div>
            <div className="pref-ctl">
              <button
                type="button"
                role="switch"
                aria-checked={separateTaskbarIcons}
                className={`lib-switch ${separateTaskbarIcons ? 'on' : ''}`}
                onClick={() => setSeparateTaskbarIcons((v) => !v)}
              >
                <i />
              </button>
            </div>
          </div>
        </div>
        <div className="list-item">
          <div className="pref-row">
            <div className="pref-who">
              <div className="pref-name">开机自动启动（静默驻留托盘）</div>
              <div className="pref-sub">登录 Windows 后自动在后台启动并收进托盘，确保任务栏分组、图标角标与环境追踪持续生效</div>
            </div>
            <div className="pref-ctl">
              <button
                type="button"
                role="switch"
                aria-checked={autostart}
                disabled={autostartBusy}
                className={`lib-switch ${autostart ? 'on' : ''}`}
                onClick={() => void handleToggleAutostart()}
              >
                <i />
              </button>
            </div>
          </div>
        </div>
      </div>

      <div className="section-head">
        <h2>Antigravity 全局统一设置</h2>
        <button
          type="button"
          className="pill-btn ring sm"
          disabled={syncingGlobal || managedInstances.length === 0}
          onClick={() => void applyGlobalPatch({})}
        >
          {syncingGlobal ? '同步中…' : '立即对齐全部'}
        </button>
      </div>
      <div className="list">
        <div className="list-item">
          <div className="pref-row">
            <div className="pref-who">
              <div className="pref-name">基准主实例</div>
              <div className="pref-sub">
                用于「仅主实例自动更新」及新建实例的默认设置模板源
              </div>
            </div>
            <div className="pref-ctl">
              <select
                className="field-select"
                style={{ minWidth: 210 }}
                value={globalPrefs.primaryInstanceId}
                disabled={syncingGlobal}
                onChange={(e) => void applyGlobalPatch({ primaryInstanceId: e.target.value })}
              >
                <option value="">
                  自动（优先 Windows，当前：{resolvedPrimaryName}）
                </option>
                {managedInstances.map((item) => (
                  <option key={item.profile.id} value={item.profile.id}>
                    {item.profile.name}
                    {item.liveDistro ? ` (WSL: ${item.liveDistro})` : ' (Windows)'}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>
        <div className="list-item">
          <div className="pref-row">
            <div className="pref-who">
              <div className="pref-name">防止休眠</div>
              <div className="pref-sub">
                统一写入各实例 app_storage.json 的 keepComputerAwake；修改后立即同步全部实例
              </div>
            </div>
            <div className="pref-ctl">
              <button
                type="button"
                role="switch"
                aria-checked={globalPrefs.keepComputerAwake}
                disabled={syncingGlobal}
                className={`lib-switch ${globalPrefs.keepComputerAwake ? 'on' : ''} ${syncingGlobal ? 'busy' : ''}`}
                onClick={() =>
                  void applyGlobalPatch({ keepComputerAwake: !globalPrefs.keepComputerAwake })
                }
              >
                <i />
              </button>
            </div>
          </div>
        </div>
        <div className="list-item">
          <div className="pref-row">
            <div className="pref-who">
              <div className="pref-name">保留在菜单栏 / 托盘中</div>
              <div className="pref-sub">
                统一写入 runInBackground；关闭窗口后实例继续后台运行，运行中实例重启后生效
              </div>
            </div>
            <div className="pref-ctl">
              <button
                type="button"
                role="switch"
                aria-checked={globalPrefs.runInBackground}
                disabled={syncingGlobal}
                className={`lib-switch ${globalPrefs.runInBackground ? 'on' : ''} ${syncingGlobal ? 'busy' : ''}`}
                onClick={() =>
                  void applyGlobalPatch({ runInBackground: !globalPrefs.runInBackground })
                }
              >
                <i />
              </button>
            </div>
          </div>
        </div>
        <div className="list-item">
          <div className="pref-row">
            <div className="pref-who">
              <div className="pref-name">系统通知提醒</div>
              <div className="pref-sub">
                统一写入各实例 config.json 的 enableNotificationsForSpecialEvents，避免遗漏消息
              </div>
            </div>
            <div className="pref-ctl">
              <button
                type="button"
                role="switch"
                aria-checked={globalPrefs.enableNotifications}
                disabled={syncingGlobal}
                className={`lib-switch ${globalPrefs.enableNotifications ? 'on' : ''} ${syncingGlobal ? 'busy' : ''}`}
                onClick={() =>
                  void applyGlobalPatch({ enableNotifications: !globalPrefs.enableNotifications })
                }
              >
                <i />
              </button>
            </div>
          </div>
        </div>
        <div className="list-item">
          <div className="pref-row">
            <div className="pref-who">
              <div className="pref-name">事件提示音</div>
              <div className="pref-sub">
                统一写入各实例 config.json 的 enableSoundsForSpecialEvents
              </div>
            </div>
            <div className="pref-ctl">
              <button
                type="button"
                role="switch"
                aria-checked={globalPrefs.enableSounds}
                disabled={syncingGlobal}
                className={`lib-switch ${globalPrefs.enableSounds ? 'on' : ''} ${syncingGlobal ? 'busy' : ''}`}
                onClick={() =>
                  void applyGlobalPatch({ enableSounds: !globalPrefs.enableSounds })
                }
              >
                <i />
              </button>
            </div>
          </div>
        </div>
        <div className="list-item">
          <div className="pref-row">
            <div className="pref-who">
              <div className="pref-name">自动检查更新</div>
              <div className="pref-sub">
                所有实例共享同一安装目录与下载缓存，建议仅由基准主实例负责自动更新
              </div>
            </div>
            <div className="pref-ctl">
              <SegmentedControl<AutoUpdatePolicy>
                variant="compact"
                value={globalPrefs.autoUpdatePolicy}
                onChange={(policy) => {
                  if (!syncingGlobal) {
                    void applyGlobalPatch({ autoUpdatePolicy: policy });
                  }
                }}
                options={[
                  { value: 'primary-only', label: '仅主实例' },
                  { value: 'all-on', label: '全部开启' },
                  { value: 'all-off', label: '全部关闭' },
                ]}
              />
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
              <div className="pref-name">关闭窗口时的行为</div>
              <div className="pref-sub">
                点击右上角「×」或按 Alt+F4 时的默认动作；直接退出时托盘图标会一并移除
              </div>
            </div>
            <div className="pref-ctl">
              <SegmentedControl<CloseBehavior>
                variant="compact"
                value={config.closeBehavior ?? 'ask'}
                onChange={(next) => {
                  void onSaveSettings({ closeBehavior: next });
                }}
                options={[
                  { value: 'ask', label: '每次询问' },
                  { value: 'minimize-to-tray', label: '最小化到托盘' },
                  { value: 'exit', label: '直接退出' },
                ]}
              />
            </div>
          </div>
        </div>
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
