import { memo, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronRight,
  FolderOpen,
  Lock,
  Monitor,
  Plus,
  Search,
  Terminal,
  Trash2,
  Unlock,
} from 'lucide-react';
import type {
  EnvPolicy,
  GuardHealthItem,
  GuardHealthReport,
  IconMode,
  InstancePrefsStatus,
  InstanceProfile,
  InstanceProxyMode,
  InstancesSnapshot,
  InstanceViewItem,
  NewInstanceSyncOptions,
  ProxyConfig,
  ProxyTestResult,
  RemoteControlSettings,
  RunningInstance,
  ShortcutStatus,
} from '../types/models';
import {
  createInstanceShortcut,
  getInstancePrefsStatus,
  getInstanceRemoteControl,
  getInstanceShortcuts,
  openPathInExplorer,
  pickDirectory,
  pickIconFile,
  removeInstanceShortcut,
  syncInstancePrefs,
  testProxyConnection,
  updateInstanceRemoteControl,
} from '../api/bridge';
import { EnvBadge } from '../components/EnvBadge';
import { GuardHealthBanner } from '../components/GuardHealthBanner';
import { IconPreviewBox } from '../components/IconPreviewBox';
import { SegmentedControl } from '../components/SegmentedControl';
import { InstanceModal, type DefaultIsolationPrefs } from '../components/InstanceModal';
import { DeleteInstanceModal } from '../components/DeleteInstanceModal';
import { ConfirmActionModal } from '../components/ConfirmActionModal';
import { localizeDriftLabel, useI18n } from '../i18n';

interface InstancesViewProps {
  snapshot: InstancesSnapshot;
  profilesRoot: string;
  defaultIsolation: DefaultIsolationPrefs;
  globalProxy?: ProxyConfig;
  resolvedPrimaryId: string;
  guardHealth?: GuardHealthReport;
  createSignal?: number;
  onEnableGuards: (item: GuardHealthItem) => Promise<void>;
  onDismissGuardWarning: (instanceId: string) => Promise<void>;
  onSaveProfile: (
    profile: InstanceProfile,
    templateInstanceId?: string | null,
    syncOptions?: NewInstanceSyncOptions | null,
    shortcutOptions?: { createDesktopShortcut?: boolean; createStartMenuShortcut?: boolean } | null,
  ) => Promise<void>;
  onNotify?: (message: string, kind?: 'info' | 'warn' | 'error') => void;
  onRemoteControlSaved?: (message: string) => void;
  onDeleteProfile: (instanceId: string, deleteData: boolean) => Promise<void>;
  onAdopt: (running: RunningInstance) => Promise<void>;
  onLaunch: (instanceId: string) => Promise<void>;
  onFocus: (instanceId: string) => Promise<void>;
  onRestart: (instanceId: string) => Promise<void>;
  onStop: (instanceId: string) => Promise<void>;
  onSyncEnv: (instanceId: string, action: 'adopt-live' | 'restart-locked') => Promise<void>;
}

function InlineInstanceEditor({
  profile,
  running,
  wslDistros,
  managedInstances,
  globalProxy,
  resolvedPrimaryId,
  profilesRoot,
  onSave,
  onNotify,
  onRemoteControlSaved,
  onRequestDelete,
}: {
  profile: InstanceProfile;
  running: boolean;
  wslDistros: string[];
  managedInstances: InstanceViewItem[];
  globalProxy?: ProxyConfig;
  resolvedPrimaryId: string;
  profilesRoot: string;
  onSave: (p: InstanceProfile) => Promise<void>;
  onNotify?: (message: string, kind?: 'info' | 'warn' | 'error') => void;
  onRemoteControlSaved?: (message: string) => void;
  onRequestDelete: () => void;
}) {
  const { t } = useI18n();
  const [name, setName] = useState(profile.name);
  const [preferredDistro, setPreferredDistro] = useState(profile.preferredDistro);
  const [envPolicy, setEnvPolicy] = useState<EnvPolicy>(profile.envPolicy);
  const [userDataDir, setUserDataDir] = useState(profile.userDataDir);
  const [isolateHome, setIsolateHome] = useState(profile.isolateHome);
  const [isolateConfig, setIsolateConfig] = useState(profile.isolateConfig ?? true);
  const [isolateConversations, setIsolateConversations] = useState(
    profile.isolateConversations ?? true,
  );
  const [homeDir, setHomeDir] = useState(profile.homeDir || `${profile.userDataDir}\\Home`);
  const [wslHomeDir, setWslHomeDir] = useState(profile.wslHomeDir || '');
  const [isolateUserProfile, setIsolateUserProfile] = useState(profile.isolateUserProfile);
  const [iconMode, setIconMode] = useState<IconMode>(profile.iconMode ?? 'auto');
  const [iconPath, setIconPath] = useState(profile.iconPath ?? '');
  const [proxyMode, setProxyMode] = useState<InstanceProxyMode>(profile.proxy?.mode ?? 'inherit');
  const [proxyUrl, setProxyUrl] = useState(profile.proxy?.url ?? '');
  const [proxyNoProxy, setProxyNoProxy] = useState(profile.proxy?.noProxy ?? '');
  const [proxyTesting, setProxyTesting] = useState(false);
  const [proxyTestResult, setProxyTestResult] = useState<ProxyTestResult | null>(null);
  const [shortcutStatus, setShortcutStatus] = useState<ShortcutStatus | null>(null);
  const [shortcutBusy, setShortcutBusy] = useState(false);
  const [rcMeta, setRcMeta] = useState<RemoteControlSettings | null>(null);
  const [rcEnabled, setRcEnabled] = useState(false);
  const [rcHostname, setRcHostname] = useState('');
  const [rcLoading, setRcLoading] = useState(true);
  const [rcError, setRcError] = useState('');
  const [prefsStatus, setPrefsStatus] = useState<InstancePrefsStatus | null>(null);
  const [prefsLoading, setPrefsLoading] = useState(true);
  const [prefsSyncing, setPrefsSyncing] = useState(false);
  const [prefsError, setPrefsError] = useState('');
  const otherInstances = useMemo(
    () => managedInstances.filter((item) => item.profile.id !== profile.id),
    [managedInstances, profile.id],
  );
  const [prefSourceId, setPrefSourceId] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (otherInstances.length === 0) {
      setPrefSourceId('');
      return;
    }
    setPrefSourceId((cur) => {
      if (cur && otherInstances.some((i) => i.profile.id === cur)) return cur;
      const primary = otherInstances.find((i) => i.profile.id === resolvedPrimaryId);
      return primary?.profile.id ?? otherInstances[0].profile.id;
    });
  }, [otherInstances, resolvedPrimaryId]);

  const profileEditKey = useMemo(
    () =>
      JSON.stringify([
        profile.id,
        profile.name,
        profile.preferredDistro,
        profile.envPolicy,
        profile.userDataDir,
        profile.isolateHome,
        profile.isolateConfig ?? true,
        profile.isolateConversations ?? true,
        profile.homeDir || `${profile.userDataDir}\\Home`,
        profile.wslHomeDir || '',
        profile.isolateUserProfile,
        profile.iconMode ?? 'auto',
        profile.iconPath ?? '',
        profile.proxy?.mode ?? 'inherit',
        profile.proxy?.url ?? '',
        profile.proxy?.noProxy ?? '',
      ]),
    [profile],
  );
  const lastProfileEditKeyRef = useRef(profileEditKey);

  useEffect(() => {
    if (lastProfileEditKeyRef.current === profileEditKey) return;
    lastProfileEditKeyRef.current = profileEditKey;
    setName(profile.name);
    setPreferredDistro(profile.preferredDistro);
    setEnvPolicy(profile.envPolicy);
    setUserDataDir(profile.userDataDir);
    setIsolateHome(profile.isolateHome);
    setIsolateConfig(profile.isolateConfig ?? true);
    setIsolateConversations(profile.isolateConversations ?? true);
    setHomeDir(profile.homeDir || `${profile.userDataDir}\\Home`);
    setWslHomeDir(profile.wslHomeDir || '');
    setIsolateUserProfile(profile.isolateUserProfile);
    setIconMode(profile.iconMode ?? 'auto');
    setIconPath(profile.iconPath ?? '');
    setProxyMode(profile.proxy?.mode ?? 'inherit');
    setProxyUrl(profile.proxy?.url ?? '');
    setProxyNoProxy(profile.proxy?.noProxy ?? '');
    setProxyTestResult(null);
  }, [profile, profileEditKey]);

  useEffect(() => {
    let active = true;
    getInstanceShortcuts(profile.id)
      .then((res) => {
        if (active) setShortcutStatus(res);
      })
      .catch(() => {
        // Non-fatal
      });
    return () => {
      active = false;
    };
  }, [profile.id]);

  async function toggleShortcut(target: 'desktop' | 'start-menu') {
    if (!shortcutStatus) return;
    const exists = target === 'desktop' ? shortcutStatus.desktopExists : shortcutStatus.startMenuExists;
    setShortcutBusy(true);
    try {
      const next = exists
        ? await removeInstanceShortcut(profile.id, target)
        : await createInstanceShortcut(profile.id, target);
      setShortcutStatus(next);
      onNotify?.(
        exists
          ? target === 'desktop'
            ? t('editor.shortcutRemovedDesktop')
            : t('editor.shortcutRemovedStartMenu')
          : target === 'desktop'
            ? profile.iconMode === 'none'
              ? t('editor.shortcutCreatedDesktop')
              : t('editor.shortcutCreatedDesktopStyled')
            : t('editor.shortcutCreatedStartMenu'),
        'info',
      );
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setShortcutBusy(false);
    }
  }

  useEffect(() => {
    let active = true;
    setRcLoading(true);
    setRcError('');
    getInstanceRemoteControl(profile.id)
      .then((res) => {
        if (!active) return;
        setRcMeta(res);
        setRcEnabled(res.enabled);
        setRcHostname(res.hostname);
      })
      .catch((err) => {
        if (!active) return;
        setRcError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (active) setRcLoading(false);
      });
    return () => {
      active = false;
    };
  }, [profile.id]);

  useEffect(() => {
    let active = true;
    setPrefsLoading(true);
    setPrefsError('');
    getInstancePrefsStatus(profile.id)
      .then((res) => {
        if (active) setPrefsStatus(res);
      })
      .catch((err) => {
        if (active) setPrefsError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (active) setPrefsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [profile.id]);

  async function handleSyncPrefs(templateId: string | null) {
    setPrefsSyncing(true);
    setPrefsError('');
    try {
      const res = await syncInstancePrefs(profile.id, templateId);
      setPrefsStatus(res.status);
      const parts = [
        templateId
          ? t('editor.prefsSyncedInherited', { count: res.inheritedKeys })
          : t('editor.prefsSyncedBaseline'),
      ];
      if (res.runningNeedRestart) parts.push(t('editor.prefsNeedRestart'));
      onNotify?.(parts.join(t('guard.joinSep') === '、' ? '，' : ', '), 'info');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setPrefsError(msg);
      onNotify?.(msg, 'error');
    } finally {
      setPrefsSyncing(false);
    }
  }

  const isWsl = preferredDistro.trim().length > 0;
  const needsIsolatedDir = isolateHome && (isolateConfig || isolateConversations);
  const effectiveHomeDir = needsIsolatedDir && !isWsl ? homeDir.trim() : '';
  const effectiveWslHomeDir = needsIsolatedDir && isWsl ? wslHomeDir.trim() : '';
  const effectiveIsolateUserProfile =
    isolateHome && !isWsl && isolateConfig && isolateConversations
      ? isolateUserProfile
      : false;
  const effectiveIconPath = iconMode === 'auto' || iconMode === 'none' ? '' : iconPath.trim();
  const effProxyUrl = proxyMode === 'custom' ? proxyUrl.trim() : '';
  const effProxyNoProxy = proxyMode === 'custom' || proxyMode === 'system' ? proxyNoProxy.trim() : '';
  const proxyDirty =
    proxyMode !== (profile.proxy?.mode ?? 'inherit') ||
    effProxyUrl !== (profile.proxy?.url ?? '') ||
    effProxyNoProxy !== (profile.proxy?.noProxy ?? '');
  const rcDirty =
    rcMeta !== null &&
    (rcEnabled !== rcMeta.enabled || rcHostname.trim() !== rcMeta.hostname.trim());
  const isDirty =
    rcDirty ||
    proxyDirty ||
    (name.trim() || profile.name) !== profile.name ||
    preferredDistro !== profile.preferredDistro ||
    envPolicy !== profile.envPolicy ||
    userDataDir.trim() !== profile.userDataDir ||
    isolateHome !== profile.isolateHome ||
    isolateConfig !== (profile.isolateConfig ?? true) ||
    isolateConversations !== (profile.isolateConversations ?? true) ||
    effectiveHomeDir !== (profile.homeDir || '') ||
    effectiveWslHomeDir !== (profile.wslHomeDir || '') ||
    effectiveIsolateUserProfile !== profile.isolateUserProfile ||
    iconMode !== (profile.iconMode ?? 'auto') ||
    effectiveIconPath !== (profile.iconPath ?? '');

  function handleReset() {
    setName(profile.name);
    setPreferredDistro(profile.preferredDistro);
    setEnvPolicy(profile.envPolicy);
    setUserDataDir(profile.userDataDir);
    setIsolateHome(profile.isolateHome);
    setIsolateConfig(profile.isolateConfig ?? true);
    setIsolateConversations(profile.isolateConversations ?? true);
    setHomeDir(profile.homeDir || `${profile.userDataDir}\\Home`);
    setWslHomeDir(profile.wslHomeDir || '');
    setIsolateUserProfile(profile.isolateUserProfile);
    setIconMode(profile.iconMode ?? 'auto');
    setIconPath(profile.iconPath ?? '');
    setProxyMode(profile.proxy?.mode ?? 'inherit');
    setProxyUrl(profile.proxy?.url ?? '');
    setProxyNoProxy(profile.proxy?.noProxy ?? '');
    setProxyTestResult(null);
    if (rcMeta) {
      setRcEnabled(rcMeta.enabled);
      setRcHostname(rcMeta.hostname);
    }
    setRcError('');
  }
  const distroOptions = [...wslDistros];
  if (preferredDistro && !distroOptions.includes(preferredDistro)) {
    distroOptions.push(preferredDistro);
  }

  async function handleSubmit() {
    setSaving(true);
    try {
      await onSave({
        ...profile,
        name: name.trim() || profile.name,
        preferredDistro,
        envPolicy,
        userDataDir: userDataDir.trim(),
        isolateHome,
        isolateConfig,
        isolateConversations,
        homeDir: needsIsolatedDir && !isWsl ? homeDir.trim() : '',
        wslHomeDir: needsIsolatedDir && isWsl ? wslHomeDir.trim() : '',
        isolateUserProfile:
          isolateHome && !isWsl && isolateConfig && isolateConversations
            ? isolateUserProfile
            : false,
        iconMode,
        iconPath: iconMode === 'auto' || iconMode === 'none' ? '' : iconPath.trim(),
        proxy: {
          mode: proxyMode,
          url: effProxyUrl,
          noProxy: effProxyNoProxy,
        },
      });
      if (proxyDirty && running) {
        onNotify?.(t('editor.proxyRestartHint'), 'info');
      }
      if (rcDirty) {
        const updatedRc = await updateInstanceRemoteControl({
          instanceId: profile.id,
          enabled: rcEnabled,
          hostname: rcHostname.trim(),
        });
        setRcMeta(updatedRc);
        setRcEnabled(updatedRc.enabled);
        setRcHostname(updatedRc.hostname);
        onRemoteControlSaved?.(
          updatedRc.enabled
            ? t('editor.rcSavedOn', { name: updatedRc.hostname || profile.name })
            : t('editor.rcSavedOff'),
        );
      }
    } catch (err) {
      setRcError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  async function handleTestInstanceProxy() {
    setProxyTesting(true);
    setProxyTestResult(null);
    try {
      const gMode = globalProxy?.mode ?? 'system';
      const gUrl = globalProxy?.url ?? '';
      const gNoProxy = globalProxy?.noProxy ?? 'localhost,127.0.0.1,::1';
      const gAutoAdapt = globalProxy?.autoAdaptWslNat ?? true;
      const effectiveMode = proxyMode === 'inherit' ? gMode : proxyMode;
      const effectiveUrl = proxyMode === 'inherit' ? gUrl : effProxyUrl;
      const effectiveNoProxy = effProxyNoProxy || gNoProxy;
      const res = await testProxyConnection({
        mode: effectiveMode,
        url: effectiveUrl,
        noProxy: effectiveNoProxy,
        autoAdaptWslNat: gAutoAdapt,
        distro: preferredDistro || null,
      });
      setProxyTestResult(res);
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setProxyTesting(false);
    }
  }

  const globalModeLabel =
    (globalProxy?.mode ?? 'system') === 'custom'
      ? t('editor.proxyCustom')
      : (globalProxy?.mode ?? 'system') === 'direct'
        ? t('editor.proxyDirect')
        : t('editor.proxySystem');
  const globalUrlSuffix =
    (globalProxy?.mode ?? 'system') === 'custom' && globalProxy?.url
      ? ` (${globalProxy.url})`
      : '';

  return (
    <div className="exp-body">
      <div className="exp-grid">
        <span className="exp-label">{t('editor.name')}</span>
        <input className="field-input" value={name} onChange={(e) => setName(e.target.value)} />

        <span className="exp-label">{t('editor.targetEnv')}</span>
        <select
          className="field-select"
          value={preferredDistro}
          onChange={(e) => setPreferredDistro(e.target.value)}
        >
          <option value="">{t('common.localWindows')}</option>
          {distroOptions.map((d) => (
            <option key={d} value={d}>WSL: {d}</option>
          ))}
        </select>

        <span className="exp-label">{t('editor.policy')}</span>
        <div>
          <SegmentedControl
            variant="compact"
            value={envPolicy}
            onChange={setEnvPolicy}
            options={[
              { value: 'auto-follow', label: t('instModal.policyAuto') },
              { value: 'locked', label: t('instModal.policyLocked') },
            ]}
          />
        </div>

        <span className="exp-label">{t('editor.userData')}</span>
        <div className="inline-path">
          <input
            className="field-input mono"
            value={userDataDir}
            onChange={(e) => setUserDataDir(e.target.value)}
          />
          <button
            type="button"
            className="browse-btn"
            title={t('common.browseDir')}
            onClick={async () => {
              const p = await pickDirectory(userDataDir || profilesRoot);
              if (p) setUserDataDir(p);
            }}
          >
            <FolderOpen size={14} />
          </button>
        </div>

        <span className="exp-label">{t('editor.isolation')}</span>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <label className="check-row exp-check-top">
            <input
              type="checkbox"
              checked={isolateHome}
              onChange={(e) => setIsolateHome(e.target.checked)}
            />
            <span>{t('editor.isolateToggle')}</span>
          </label>
          {isolateHome && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, paddingLeft: 20 }}>
              <label className="check-row">
                <input
                  type="checkbox"
                  checked={isolateConfig}
                  onChange={(e) => setIsolateConfig(e.target.checked)}
                />
                <span>{t('instModal.isolateConfig')}</span>
              </label>
              <label className="check-row">
                <input
                  type="checkbox"
                  checked={isolateConversations}
                  onChange={(e) => setIsolateConversations(e.target.checked)}
                />
                <span>{t('instModal.isolateConversations')}</span>
              </label>
              {!isolateConfig && !isolateConversations && (
                <span className="hint-line">
                  {t('instModal.isolateNoneHint')}
                </span>
              )}
              {needsIsolatedDir && isWsl && (
                <>
                  <input
                    className="field-input mono"
                    value={wslHomeDir}
                    onChange={(e) => setWslHomeDir(e.target.value)}
                    placeholder={t('instModal.wslHomePlaceholder')}
                  />
                  <span className="hint-line">
                    {t('instModal.isolateWslHint')}
                  </span>
                </>
              )}
              {needsIsolatedDir && !isWsl && (
                <>
                  <div className="inline-path">
                    <input
                      className="field-input mono"
                      value={homeDir}
                      onChange={(e) => setHomeDir(e.target.value)}
                      placeholder={t('instModal.winHomePlaceholder')}
                    />
                    <button
                      type="button"
                      className="browse-btn"
                      title={t('common.browseDir')}
                      onClick={async () => {
                        const p = await pickDirectory(homeDir || profilesRoot);
                        if (p) setHomeDir(p);
                      }}
                    >
                      <FolderOpen size={14} />
                    </button>
                  </div>
                  {isolateConfig && isolateConversations && (
                    <label className="check-row">
                      <input
                        type="checkbox"
                        checked={isolateUserProfile}
                        onChange={(e) => setIsolateUserProfile(e.target.checked)}
                      />
                      <span className="warn-line">{t('editor.isolateUserProfileShort')}</span>
                    </label>
                  )}
                </>
              )}
            </div>
          )}
        </div>

        <span className="exp-label">{t('editor.baseline')}</span>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {prefsLoading ? (
            <span className="hint-line">{t('editor.baselineLoading')}</span>
          ) : prefsStatus ? (
            <>
              <div className="inline-sync-bar">
                {prefsStatus.isPrimary && (
                  <span className="sync-pill primary-tag">{t('editor.primaryTag')}</span>
                )}
                <span className={`sync-pill ${prefsStatus.aligned ? 'ok' : 'drift'}`}>
                  {prefsStatus.aligned
                    ? t('editor.aligned')
                    : t('editor.drifted', {
                        items: prefsStatus.driftLabels
                          .map((d) => localizeDriftLabel(d, t))
                          .join(t('guard.joinSep')),
                      })}
                </span>
                <button
                  type="button"
                  className="pill-btn sm"
                  disabled={prefsSyncing}
                  onClick={() => void handleSyncPrefs(null)}
                >
                  {prefsSyncing ? t('common.syncing') : t('editor.syncBaseline')}
                </button>
              </div>
              {otherInstances.length > 0 && (
                <div className="inline-sync-bar">
                  <span className="hint-line">{t('editor.fromLabel')}</span>
                  <select
                    className="field-select compact-select"
                    value={prefSourceId}
                    disabled={prefsSyncing}
                    onChange={(e) => setPrefSourceId(e.target.value)}
                  >
                    {otherInstances.map((item) => (
                      <option key={item.profile.id} value={item.profile.id}>
                        {item.profile.name}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="pill-btn ring sm"
                    disabled={prefsSyncing || !prefSourceId}
                    onClick={() => void handleSyncPrefs(prefSourceId)}
                  >
                    {t('editor.syncPrefsFromSource')}
                  </button>
                </div>
              )}
              {prefsStatus.sharedConfigWith.length > 0 && (
                <span className="hint-line">
                  {t('editor.sharedConfig', { names: prefsStatus.sharedConfigWith.join(t('guard.joinSep')) })}
                </span>
              )}
            </>
          ) : null}
          {prefsError && <span className="warn-line">{prefsError}</span>}
        </div>

        <span className="exp-label">{t('editor.proxyLabel')}</span>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div className="inline-sync-bar">
            <SegmentedControl<InstanceProxyMode>
              variant="compact"
              value={proxyMode}
              onChange={(next) => {
                setProxyMode(next);
                setProxyTestResult(null);
              }}
              ariaLabel={t('editor.proxyLabel')}
              options={[
                { value: 'inherit', label: t('editor.proxyInherit') },
                { value: 'system', label: t('editor.proxySystem') },
                { value: 'custom', label: t('editor.proxyCustom') },
                { value: 'direct', label: t('editor.proxyDirect') },
              ]}
            />
            <button
              type="button"
              className="pill-btn ring sm"
              disabled={proxyTesting}
              onClick={() => void handleTestInstanceProxy()}
            >
              {proxyTesting ? t('settings.proxyTesting') : t('editor.proxyTestBtn')}
            </button>
          </div>
          {proxyMode === 'inherit' && (
            <span className="hint-line">
              {t('editor.proxyInheritHint', { mode: globalModeLabel, url: globalUrlSuffix })}
            </span>
          )}
          {proxyMode === 'direct' && (
            <span className="hint-line">{t('editor.proxyDirectHint')}</span>
          )}
          {proxyMode === 'custom' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <input
                className="field-input mono"
                value={proxyUrl}
                onChange={(e) => {
                  setProxyUrl(e.target.value);
                  setProxyTestResult(null);
                }}
                placeholder={t('editor.proxyUrlPlaceholder')}
              />
              <input
                className="field-input mono"
                value={proxyNoProxy}
                onChange={(e) => setProxyNoProxy(e.target.value)}
                placeholder={t('editor.proxyNoProxyPlaceholder')}
              />
            </div>
          )}
          {proxyMode === 'system' && (
            <input
              className="field-input mono"
              value={proxyNoProxy}
              onChange={(e) => setProxyNoProxy(e.target.value)}
              placeholder={t('editor.proxyNoProxyPlaceholder')}
            />
          )}
          {proxyTestResult && (
            <div className={`notice-bar ${proxyTestResult.ok ? 'info' : 'warn'}`}>
              <i className="dot" />
              <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                <span>
                  {proxyTestResult.ok
                    ? t('proxy.testOk', { latency: proxyTestResult.latencyMs })
                    : t('proxy.testFail', { latency: proxyTestResult.latencyMs })}{' '}
                  ·{' '}
                  {proxyTestResult.effectiveUrl
                    ? t('proxy.testVia', { url: proxyTestResult.effectiveUrl })
                    : t('proxy.testDirect')}
                </span>
                {!proxyTestResult.ok && proxyTestResult.message && (
                  <span className="hint-line mono">{proxyTestResult.message}</span>
                )}
                {proxyTestResult.hint && (
                  <span className="hint-line">{proxyTestResult.hint}</span>
                )}
              </div>
            </div>
          )}
        </div>

        <span className="exp-label">{t('editor.rcLabel')}</span>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {rcLoading ? (
            <span className="hint-line">{t('editor.rcLoading')}</span>
          ) : (
            <>
              <label className="check-row">
                <input
                  type="checkbox"
                  checked={rcEnabled}
                  onChange={(e) => setRcEnabled(e.target.checked)}
                />
                <span>{t('editor.rcEnable')}</span>
              </label>
              <div className="inline-path">
                <input
                  className="field-input mono"
                  value={rcHostname}
                  onChange={(e) => setRcHostname(e.target.value)}
                  placeholder={t('editor.rcPlaceholder')}
                />
                <button
                  type="button"
                  className="pill-btn sm"
                  onClick={() => setRcHostname(name.trim() || profile.name)}
                  title={t('editor.rcSameAsNameTip')}
                >
                  {t('editor.rcSameAsName')}
                </button>
              </div>
              {rcMeta && rcMeta.sharedWith.length > 0 && (
                <span className="hint-line">
                  {t('editor.rcShared', { names: rcMeta.sharedWith.join(t('guard.joinSep')) })}
                </span>
              )}
              <span className="hint-line">
                {t('editor.rcHint')}
              </span>
            </>
          )}
          {rcError && <span className="warn-line">{rcError}</span>}
        </div>

        <span className="exp-label">{t('instModal.iconLabel')}</span>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div className="icon-mode-row">
            <IconPreviewBox
              iconMode={iconMode}
              iconPath={iconPath}
              distro={preferredDistro}
            />
            <SegmentedControl<IconMode>
              variant="compact"
              value={iconMode}
              onChange={setIconMode}
              ariaLabel={t('instModal.iconModeAria')}
              options={[
                { value: 'none', label: t('instModal.iconNone') },
                { value: 'auto', label: t('instModal.iconAuto') },
                { value: 'custom-badge', label: t('instModal.iconCustomBadge') },
                { value: 'custom-full', label: t('instModal.iconCustomFull') },
              ]}
            />
          </div>
          {(iconMode === 'custom-badge' || iconMode === 'custom-full') && (
            <div className="inline-path">
              <input
                className="field-input mono"
                value={iconPath}
                onChange={(e) => setIconPath(e.target.value)}
                placeholder={t('instModal.iconPathPlaceholder')}
              />
              <button
                type="button"
                className="browse-btn"
                title={t('instModal.iconPickTitle')}
                onClick={async () => {
                  const p = await pickIconFile(iconPath);
                  if (p) setIconPath(p);
                }}
              >
                <FolderOpen size={14} />
              </button>
            </div>
          )}
          <span className="hint-line">
            {iconMode === 'none'
              ? t('editor.iconHintNone')
              : iconMode === 'auto'
                ? t('editor.iconHintAuto')
                : iconMode === 'custom-badge'
                  ? t('editor.iconHintBadge')
                  : t('editor.iconHintFull')}
          </span>
        </div>

        <span className="exp-label">{t('editor.shortcuts')}</span>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div className="inline-sync-bar">
            <button
              type="button"
              className={`pill-btn sm ${shortcutStatus?.desktopExists ? 'ring' : ''}`}
              disabled={shortcutBusy || !shortcutStatus}
              onClick={() => void toggleShortcut('desktop')}
            >
              {shortcutStatus?.desktopExists
                ? t('editor.removeDesktopShortcut')
                : t('editor.createDesktopShortcut')}
            </button>
            <button
              type="button"
              className={`pill-btn sm ${shortcutStatus?.startMenuExists ? 'ring' : ''}`}
              disabled={shortcutBusy || !shortcutStatus}
              onClick={() => void toggleShortcut('start-menu')}
            >
              {shortcutStatus?.startMenuExists
                ? t('editor.removeStartMenu')
                : t('editor.addStartMenu')}
            </button>
            {shortcutStatus?.startMenuExists && (
              <button
                type="button"
                className="icon-btn"
                title={t('editor.openStartMenuDir')}
                onClick={() => {
                  const dir = shortcutStatus.startMenuPath.replace(/[\\/][^\\/]+$/, '');
                  void openPathInExplorer(dir);
                }}
              >
                <FolderOpen size={14} />
              </button>
            )}
          </div>
          <span className="hint-line">
            {t('editor.shortcutsHint')}
          </span>
        </div>
      </div>

      <div className="exp-foot">
        <button type="button" className="text-btn" style={{ color: 'var(--red)' }} onClick={onRequestDelete}>
          <Trash2 size={13} /> {t('editor.removeInstance')}
        </button>
        <div className="exp-foot-right">
          {isDirty && (
            <>
              <span className="dirty-pill">{t('common.unsavedChanges')}</span>
              <button type="button" className="pill-btn sm" onClick={handleReset} disabled={saving}>
                {t('common.discard')}
              </button>
            </>
          )}
          <button
            type="button"
            className="pill-btn primary sm"
            onClick={handleSubmit}
            disabled={saving || !isDirty}
          >
            {saving ? t('common.saving') : t('common.saveChanges')}
          </button>
        </div>
      </div>
    </div>
  );
}

export const InstancesView = memo(function InstancesView({
  snapshot,
  profilesRoot,
  defaultIsolation,
  globalProxy,
  resolvedPrimaryId,
  guardHealth,
  createSignal = 0,
  onEnableGuards,
  onDismissGuardWarning,
  onSaveProfile,
  onNotify,
  onRemoteControlSaved,
  onDeleteProfile,
  onAdopt,
  onLaunch,
  onFocus,
  onRestart,
  onStop,
  onSyncEnv,
}: InstancesViewProps) {
  const { t } = useI18n();
  const [query, setQuery] = useState('');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [flashId, setFlashId] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [deleting, setDeleting] = useState<InstanceProfile | null>(null);
  const [stopping, setStopping] = useState<InstanceProfile | null>(null);
  const [busyById, setBusyById] = useState<Record<string, 'launch' | 'stop' | 'restart' | 'focus'>>({});
  const [stuck, setStuck] = useState(false);

  useEffect(() => {
    if (createSignal > 0) {
      setCreateOpen(true);
    }
  }, [createSignal]);

  async function runInstanceAction(
    id: string,
    kind: 'launch' | 'stop' | 'restart' | 'focus',
    fn: () => Promise<void>,
  ) {
    setBusyById((prev) => ({ ...prev, [id]: kind }));
    try {
      await fn();
    } finally {
      setBusyById((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
    }
  }

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return snapshot.managed;
    return snapshot.managed.filter((item) => {
      const p = item.profile;
      return (
        p.name.toLowerCase().includes(q) ||
        item.liveDistro.toLowerCase().includes(q) ||
        p.userDataDir.toLowerCase().includes(q)
      );
    });
  }, [snapshot.managed, query]);

  async function handleInlineSave(updated: InstanceProfile) {
    await onSaveProfile(updated);
    setFlashId(updated.id);
    window.setTimeout(() => setFlashId((cur) => (cur === updated.id ? null : cur)), 1100);
  }

  async function togglePolicy(profile: InstanceProfile, e: React.MouseEvent) {
    e.stopPropagation();
    await handleInlineSave({
      ...profile,
      envPolicy: profile.envPolicy === 'auto-follow' ? 'locked' : 'auto-follow',
    });
  }

  return (
    <main
      className="view"
      onScroll={(e) => setStuck(e.currentTarget.scrollTop > 4)}
    >
      <div className={`view-bar ${stuck ? 'stuck' : ''}`}>
        <div className="view-bar-left">
          <div className="pm-find">
            <Search size={13} />
            <input
              type="search"
              placeholder={t('instances.searchPlaceholder')}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
        </div>
        <div className="view-bar-right">
          <button type="button" className="pill-btn primary" onClick={() => setCreateOpen(true)}>
            <Plus size={13} /> {t('instances.newBtn')}
          </button>
        </div>
      </div>

      {snapshot.wslError && (
        <div className="notice-bar warn">
          <i className="dot" />
          <span>{t('instances.wslError', { error: snapshot.wslError })}</span>
        </div>
      )}

      <GuardHealthBanner
        report={guardHealth}
        onEnableGuards={onEnableGuards}
        onDismiss={onDismissGuardWarning}
      />

      {snapshot.unmanaged.length > 0 && (
        <>
          <div className="section-head">
            <h2>{t('instances.unmanagedTitle')}</h2>
            <span className="note">{snapshot.unmanaged.length}</span>
          </div>
          <div className="list">
            {snapshot.unmanaged.map((item) => {
              const live = item.stateDistro || item.distro;
              return (
                <div className="list-item" key={`${item.pid}-${item.userDataDir}`}>
                  <div className="row">
                    <div className="row-glyph">
                      {live ? <Terminal size={15} /> : <Monitor size={15} />}
                      <span className="live-dot" />
                    </div>
                    <div className="row-who">
                      <div className="row-title-line">
                        <span className="row-name">{t('instances.unmanagedName')}</span>
                        <EnvBadge distro={live} />
                        <span className="mono hint-line">PID {item.pid}</span>
                        {item.cdpPort && <span className="mono hint-line">:{item.cdpPort}</span>}
                      </div>
                      <div className="row-sub mono">
                        <span className="row-sub-path" title={item.userDataDir}>
                          {item.userDataDir}
                        </span>
                      </div>
                    </div>
                    <div className="row-acts">
                      <button
                        type="button"
                        className="pill-btn ring sm"
                        onClick={() => onAdopt(item)}
                      >
                        {t('instances.adoptBtn')}
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}

      <div className="section-head">
        <h2>{t('instances.managedTitle')}</h2>
        <span className="note">{filtered.length}</span>
      </div>

      <div className="list">
        {filtered.length === 0 ? (
          <div className="empty-state">
            {query ? t('instances.emptySearch') : t('instances.emptyList')}
          </div>
        ) : (
          filtered.map((item) => {
            const { profile } = item;
            const isOpen = expandedId === profile.id;
            const isFlashing = flashId === profile.id;

            return (
              <div className="list-item" key={profile.id}>
                <div
                  className={`row clickable ${isOpen ? 'open' : ''} ${isFlashing ? 'flash' : ''}`}
                  onClick={() => setExpandedId(isOpen ? null : profile.id)}
                >
                  <div className="row-glyph">
                    {item.liveDistro ? <Terminal size={15} /> : <Monitor size={15} />}
                    <span className={`live-dot ${item.running ? '' : 'off'}`} />
                  </div>

                  <div className="row-who">
                    <div className="row-title-line">
                      <span className="row-name">{profile.name}</span>
                      <EnvBadge distro={item.liveDistro} isolated={profile.isolateHome} />
                      {item.running && (
                        <>
                          <span className="mono hint-line">PID {item.pid}</span>
                          {item.cdpPort && <span className="mono hint-line">CDP {item.cdpPort}</span>}
                        </>
                      )}
                      {item.envMismatch && (
                        <span className="drift-pill">
                          {t('instances.envMismatch', { env: profile.preferredDistro || 'Windows' })}
                        </span>
                      )}
                    </div>
                    <div className="row-sub">
                      <span className="row-sub-path mono" title={profile.userDataDir}>
                        {profile.userDataDir}
                      </span>
                      {item.envMismatch && (
                        <span
                          style={{ display: 'inline-flex', gap: 6, flexShrink: 0 }}
                          onClick={(e) => e.stopPropagation()}
                        >
                          <button
                            type="button"
                            className="text-btn accent"
                            onClick={() => onSyncEnv(profile.id, 'adopt-live')}
                          >
                            {t('instances.syncBtn')}
                          </button>
                          <button
                            type="button"
                            className="text-btn accent"
                            onClick={() => onSyncEnv(profile.id, 'restart-locked')}
                          >
                            {t('instances.switchBackBtn')}
                          </button>
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="row-acts" onClick={(e) => e.stopPropagation()}>
                    <button
                      type="button"
                      className="text-btn"
                      onClick={(e) => togglePolicy(profile, e)}
                      title={t('instances.togglePolicyTip')}
                    >
                      {profile.envPolicy === 'locked' ? (
                        <>
                          <Lock size={12} /> {t('instances.lockedShort')}
                        </>
                      ) : (
                        <>
                          <Unlock size={12} /> {t('instances.autoShort')}
                        </>
                      )}
                    </button>

                    {item.running ? (
                      <>
                        <button
                          type="button"
                          className="pill-btn ring sm"
                          disabled={Boolean(busyById[profile.id])}
                          onClick={() =>
                            void runInstanceAction(profile.id, 'focus', () => onFocus(profile.id))
                          }
                          title={t('instances.focusTip')}
                        >
                          {busyById[profile.id] === 'focus' ? t('common.focusing') : t('common.focus')}
                        </button>
                        <button
                          type="button"
                          className="pill-btn sm"
                          disabled={Boolean(busyById[profile.id])}
                          onClick={() =>
                            void runInstanceAction(profile.id, 'restart', () => onRestart(profile.id))
                          }
                          title={t('instances.restartTip')}
                        >
                          {busyById[profile.id] === 'restart' ? t('common.restarting') : t('common.restart')}
                        </button>
                        <button
                          type="button"
                          className="pill-btn sm"
                          disabled={Boolean(busyById[profile.id])}
                          onClick={() => setStopping(profile)}
                        >
                          {busyById[profile.id] === 'stop' ? t('common.stopping') : t('common.stop')}
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        className="pill-btn ring sm"
                        disabled={Boolean(busyById[profile.id])}
                        onClick={() =>
                          void runInstanceAction(profile.id, 'launch', () => onLaunch(profile.id))
                        }
                      >
                        {busyById[profile.id] === 'launch' ? t('common.launching') : t('common.launch')}
                      </button>
                    )}

                    <button
                      type="button"
                      className={`row-chev ${isOpen ? 'open' : ''}`}
                      onClick={() => setExpandedId(isOpen ? null : profile.id)}
                      aria-label={isOpen ? t('instances.collapseConfig') : t('instances.expandConfig')}
                    >
                      <ChevronRight size={15} />
                    </button>
                  </div>
                </div>

                <div className={`exp-wrap ${isOpen ? 'open' : ''}`}>
                  <div className="exp-inner">
                    <InlineInstanceEditor
                      profile={profile}
                      running={item.running}
                      wslDistros={snapshot.wslDistros}
                      managedInstances={snapshot.managed}
                      globalProxy={globalProxy}
                      resolvedPrimaryId={resolvedPrimaryId}
                      profilesRoot={profilesRoot}
                      onSave={handleInlineSave}
                      onNotify={onNotify}
                      onRemoteControlSaved={onRemoteControlSaved}
                      onRequestDelete={() => setDeleting(profile)}
                    />
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>

      {createOpen && (
        <InstanceModal
          existing={null}
          wslDistros={snapshot.wslDistros}
          profilesRoot={profilesRoot}
          defaultIsolation={defaultIsolation}
          managedInstances={snapshot.managed}
          defaultTemplateId={resolvedPrimaryId}
          onClose={() => setCreateOpen(false)}
          onSave={onSaveProfile}
        />
      )}

      {deleting && (
        <DeleteInstanceModal
          profile={deleting}
          onClose={() => setDeleting(null)}
          onConfirm={async (deleteData) => {
            await onDeleteProfile(deleting.id, deleteData);
            setDeleting(null);
            if (expandedId === deleting.id) setExpandedId(null);
          }}
        />
      )}

      {stopping && (
        <ConfirmActionModal
          title={t('instances.stopConfirmTitle', { name: stopping.name })}
          description={t('instances.stopConfirmDesc')}
          confirmLabel={t('instances.stopConfirmBtn')}
          danger
          onCancel={() => setStopping(null)}
          onConfirm={() => {
            const target = stopping;
            setStopping(null);
            void runInstanceAction(target.id, 'stop', () => onStop(target.id));
          }}
        />
      )}
    </main>
  );
});
