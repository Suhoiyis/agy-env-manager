import { memo, useEffect, useState } from 'react';
import { FolderOpen } from 'lucide-react';
import type {
  AppConfig,
  AppSettingsPatch,
  AutoUpdatePolicy,
  CloseBehavior,
  GlobalInstancePrefs,
  GlobalPrefsState,
  InstanceViewItem,
  LanguagePref,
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
import { useI18n } from '../i18n';

interface SettingsViewProps {
  config: AppConfig;
  managedInstances: InstanceViewItem[];
  globalPrefsState: GlobalPrefsState | null;
  language: LanguagePref;
  theme: ThemePref;
  reduceMotion: boolean;
  onLanguageChange: (next: LanguagePref) => void;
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

export const SettingsView = memo(function SettingsView({
  config,
  managedInstances,
  globalPrefsState,
  language,
  theme,
  reduceMotion,
  onLanguageChange,
  onThemeChange,
  onReduceMotionChange,
  onSaveGlobalPrefs,
  onSaveSettings,
  onExportBundle,
  onImportBundle,
  onExitManager,
  onNotify,
}: SettingsViewProps) {
  const { t } = useI18n();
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
      onNotify?.(next ? t('settings.autostartEnabled') : t('settings.autostartDisabled'), 'info');
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setAutostartBusy(false);
    }
  }

  const globalPrefs = globalPrefsState?.prefs ?? config.globalInstancePrefs ?? DEFAULT_GLOBAL_PREFS;
  const resolvedPrimaryName = globalPrefsState?.resolvedPrimaryName || t('settings.primaryUnset');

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
      includeAssets ? t('settings.exportZipFilter') : t('settings.exportJsonFilter'),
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
        <h2>{t('settings.appearance')}</h2>
      </div>
      <div className="list">
        <div className="list-item">
          <div className="pref-row">
            <div className="pref-who">
              <div className="pref-name">{t('settings.language')}</div>
              <div className="pref-sub">{t('settings.languageSub')}</div>
            </div>
            <div className="pref-ctl">
              <SegmentedControl<LanguagePref>
                variant="compact"
                value={language}
                onChange={onLanguageChange}
                ariaLabel={t('settings.language')}
                options={[
                  { value: 'system', label: t('settings.languageSystem') },
                  { value: 'zh-CN', label: '简体中文' },
                  { value: 'en-US', label: 'English' },
                ]}
              />
            </div>
          </div>
        </div>
        <div className="list-item">
          <div className="pref-row">
            <div className="pref-who">
              <div className="pref-name">{t('settings.theme')}</div>
              <div className="pref-sub">{t('settings.themeSub')}</div>
            </div>
            <div className="pref-ctl">
              <SegmentedControl
                variant="compact"
                value={theme}
                onChange={onThemeChange}
                options={[
                  { value: 'system', label: t('theme.system') },
                  { value: 'light', label: t('theme.light') },
                  { value: 'dark', label: t('theme.dark') },
                ]}
              />
            </div>
          </div>
        </div>
        <div className="list-item">
          <div className="pref-row">
            <div className="pref-who">
              <div className="pref-name">{t('settings.reduceMotion')}</div>
              <div className="pref-sub">{t('settings.reduceMotionSub')}</div>
            </div>
            <div className="pref-ctl">
              <SegmentedControl
                variant="compact"
                value={reduceMotion ? 'on' : 'off'}
                onChange={(v) => onReduceMotionChange(v === 'on')}
                options={[
                  { value: 'off', label: t('common.off') },
                  { value: 'on', label: t('common.on') },
                ]}
              />
            </div>
          </div>
        </div>
      </div>

      <div className="section-head">
        <h2>{t('settings.pathsAndPolicy')}</h2>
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
                  title={t('settings.pickExeTip')}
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
              <div className="pref-name">{t('settings.profilesRoot')}</div>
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
                  title={t('common.browseDir')}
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
              <div className="pref-name">{t('settings.libraryRoot')}</div>
              <div className="pref-sub">{t('settings.libraryRootSub')}</div>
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
                  title={t('common.browseDir')}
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
              <div className="pref-name">{t('settings.defaultWslMount')}</div>
              <div className="pref-sub">{t('settings.defaultWslMountSub')}</div>
            </div>
            <div className="pref-ctl">
              <SegmentedControl
                variant="compact"
                value={defaultWslMountMode}
                onChange={setDefaultWslMountMode}
                options={[
                  { value: 'symlink', label: t('common.symlink') },
                  { value: 'copy', label: t('matrix.mountCopyFull') },
                ]}
              />
            </div>
          </div>
        </div>
        <div className="list-item">
          <div className="pref-row">
            <div className="pref-who">
              <div className="pref-name">{t('settings.pollInterval')}</div>
              <div className="pref-sub">{t('settings.pollIntervalSub')}</div>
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
              <span className="hint-line">{t('settings.seconds')}</span>
            </div>
          </div>
        </div>
        <div className="list-item">
          <div className="pref-row">
            <div className="pref-who">
              <div className="pref-name">{t('settings.separateTaskbar')}</div>
              <div className="pref-sub">{t('settings.separateTaskbarSub')}</div>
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
              <div className="pref-name">{t('settings.autostart')}</div>
              <div className="pref-sub">{t('settings.autostartSub')}</div>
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
        <h2>{t('settings.globalPrefsTitle')}</h2>
        <button
          type="button"
          className="pill-btn ring sm"
          disabled={syncingGlobal || managedInstances.length === 0}
          onClick={() => void applyGlobalPatch({})}
        >
          {syncingGlobal ? t('common.syncing') : t('settings.alignAll')}
        </button>
      </div>
      <div className="list">
        <div className="list-item">
          <div className="pref-row">
            <div className="pref-who">
              <div className="pref-name">{t('settings.primaryInstance')}</div>
              <div className="pref-sub">{t('settings.primaryInstanceSub')}</div>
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
                  {t('settings.primaryAutoOption', { name: resolvedPrimaryName })}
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
              <div className="pref-name">{t('settings.keepAwake')}</div>
              <div className="pref-sub">{t('settings.keepAwakeSub')}</div>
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
              <div className="pref-name">{t('settings.runInBg')}</div>
              <div className="pref-sub">{t('settings.runInBgSub')}</div>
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
              <div className="pref-name">{t('settings.notifications')}</div>
              <div className="pref-sub">{t('settings.notificationsSub')}</div>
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
              <div className="pref-name">{t('settings.sounds')}</div>
              <div className="pref-sub">{t('settings.soundsSub')}</div>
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
              <div className="pref-name">{t('settings.autoUpdate')}</div>
              <div className="pref-sub">{t('settings.autoUpdateSub')}</div>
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
                  { value: 'primary-only', label: t('settings.autoUpdatePrimary') },
                  { value: 'all-on', label: t('settings.autoUpdateAllOn') },
                  { value: 'all-off', label: t('settings.autoUpdateAllOff') },
                ]}
              />
            </div>
          </div>
        </div>
      </div>

      <div className="section-head">
        <h2>{t('settings.defaultIsolationTitle')}</h2>
      </div>
      <div className="list">
        <div className="list-item">
          <div className="pref-row">
            <div className="pref-who">
              <div className="pref-name">{t('settings.isoConfig')}</div>
              <div className="pref-sub">{t('settings.isoConfigSub')}</div>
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
              <div className="pref-name">{t('settings.isoConv')}</div>
              <div className="pref-sub">{t('settings.isoConvSub')}</div>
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
              <div className="pref-name">{t('settings.isoUserProfile')}</div>
              <div className="pref-sub">{t('settings.isoUserProfileSub')}</div>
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
        <h2>{t('settings.backupTitle')}</h2>
      </div>
      <div className="list">
        <div className="list-item">
          <div className="pref-row">
            <div className="pref-who">
              <div className="pref-name">{t('settings.includeAssets')}</div>
              <div className="pref-sub">{t('settings.includeAssetsSub')}</div>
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
              <div className="pref-name">{t('settings.bundleRow')}</div>
              <div className="pref-sub">{t('settings.bundleRowSub')}</div>
            </div>
            <div className="pref-ctl">
              <button type="button" className="pill-btn ring sm" onClick={() => void handleImport()}>
                {t('settings.importBtn')}
              </button>
              <button type="button" className="pill-btn ring sm" onClick={() => void handleExport()}>
                {t('settings.exportBtn')}
              </button>
            </div>
          </div>
        </div>
      </div>

      <div className="section-head">
        <h2>{t('settings.managerTitle')}</h2>
      </div>
      <div className="list">
        <div className="list-item">
          <div className="pref-row">
            <div className="pref-who">
              <div className="pref-name">{t('settings.closeBehavior')}</div>
              <div className="pref-sub">{t('settings.closeBehaviorSub')}</div>
            </div>
            <div className="pref-ctl">
              <SegmentedControl<CloseBehavior>
                variant="compact"
                value={config.closeBehavior ?? 'ask'}
                onChange={(next) => {
                  void onSaveSettings({ closeBehavior: next });
                }}
                options={[
                  { value: 'ask', label: t('settings.closeAsk') },
                  { value: 'minimize-to-tray', label: t('settings.closeMinimize') },
                  { value: 'exit', label: t('settings.closeExit') },
                ]}
              />
            </div>
          </div>
        </div>
        <div className="list-item">
          <div className="pref-row">
            <div className="pref-who">
              <div className="pref-name">{t('settings.exitManager')}</div>
              <div className="pref-sub">{t('settings.exitManagerSub')}</div>
            </div>
            <div className="pref-ctl">
              <button type="button" className="pill-btn danger sm" onClick={() => void onExitManager()}>
                {t('settings.exitManager')}
              </button>
            </div>
          </div>
        </div>
      </div>

      {isDirty && (
        <div className="save-bar" role="status">
          <span className="save-bar-note">{t('settings.unsavedBar')}</span>
          <div style={{ display: 'flex', gap: 6 }}>
            <button type="button" className="pill-btn sm" onClick={handleDiscard}>
              {t('common.discard')}
            </button>
            <button
              type="button"
              className="pill-btn primary sm"
              onClick={() => void handleSave()}
              disabled={saving}
            >
              {saving ? t('common.saving') : t('common.saveChanges')}
            </button>
          </div>
        </div>
      )}
    </main>
  );
});
