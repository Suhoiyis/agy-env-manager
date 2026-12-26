import { useEffect, useMemo, useState } from 'react';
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
  InstancesSnapshot,
  InstanceViewItem,
  NewInstanceSyncOptions,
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
  updateInstanceRemoteControl,
} from '../api/bridge';
import { EnvBadge } from '../components/EnvBadge';
import { GuardHealthBanner } from '../components/GuardHealthBanner';
import { IconPreviewBox } from '../components/IconPreviewBox';
import { SegmentedControl } from '../components/SegmentedControl';
import { InstanceModal, type DefaultIsolationPrefs } from '../components/InstanceModal';
import { DeleteInstanceModal } from '../components/DeleteInstanceModal';
import { ConfirmActionModal } from '../components/ConfirmActionModal';

interface InstancesViewProps {
  snapshot: InstancesSnapshot;
  profilesRoot: string;
  defaultIsolation: DefaultIsolationPrefs;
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
  wslDistros,
  managedInstances,
  resolvedPrimaryId,
  profilesRoot,
  onSave,
  onNotify,
  onRemoteControlSaved,
  onRequestDelete,
}: {
  profile: InstanceProfile;
  wslDistros: string[];
  managedInstances: InstanceViewItem[];
  resolvedPrimaryId: string;
  profilesRoot: string;
  onSave: (p: InstanceProfile) => Promise<void>;
  onNotify?: (message: string, kind?: 'info' | 'warn' | 'error') => void;
  onRemoteControlSaved?: (message: string) => void;
  onRequestDelete: () => void;
}) {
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

  useEffect(() => {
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
  }, [profile]);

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
            ? '已移除桌面快捷方式'
            : '已移除开始菜单快捷方式'
          : target === 'desktop'
            ? profile.iconMode === 'none'
              ? '已创建桌面快捷方式'
              : '已创建桌面快捷方式（按实例图标样式生成）'
            : '已添加到开始菜单',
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
      const parts = [templateId ? `已同步全局基线并继承 ${res.inheritedKeys} 项通用偏好` : '已对齐全局基线'];
      if (res.runningNeedRestart) parts.push('重启该实例后生效');
      onNotify?.(parts.join('，'), 'info');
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
  const rcDirty =
    rcMeta !== null &&
    (rcEnabled !== rcMeta.enabled || rcHostname.trim() !== rcMeta.hostname.trim());
  const isDirty =
    rcDirty ||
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
      });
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
            ? `已开启远程控制（${updatedRc.hostname || profile.name}），重启对应实例后生效`
            : '已关闭该实例远程控制被控端，重启对应实例后生效',
        );
      }
    } catch (err) {
      setRcError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="exp-body">
      <div className="exp-grid">
        <span className="exp-label">名称</span>
        <input className="field-input" value={name} onChange={(e) => setName(e.target.value)} />

        <span className="exp-label">目标环境</span>
        <select
          className="field-select"
          value={preferredDistro}
          onChange={(e) => setPreferredDistro(e.target.value)}
        >
          <option value="">本地 Windows</option>
          {distroOptions.map((d) => (
            <option key={d} value={d}>WSL: {d}</option>
          ))}
        </select>

        <span className="exp-label">切换策略</span>
        <div>
          <SegmentedControl
            variant="compact"
            value={envPolicy}
            onChange={setEnvPolicy}
            options={[
              { value: 'auto-follow', label: '自动跟随' },
              { value: 'locked', label: '锁定环境' },
            ]}
          />
        </div>

        <span className="exp-label">User Data</span>
        <div className="inline-path">
          <input
            className="field-input mono"
            value={userDataDir}
            onChange={(e) => setUserDataDir(e.target.value)}
          />
          <button
            type="button"
            className="browse-btn"
            title="浏览目录"
            onClick={async () => {
              const p = await pickDirectory(userDataDir || profilesRoot);
              if (p) setUserDataDir(p);
            }}
          >
            <FolderOpen size={14} />
          </button>
        </div>

        <span className="exp-label">多开隔离</span>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <label className="check-row exp-check-top">
            <input
              type="checkbox"
              checked={isolateHome}
              onChange={(e) => setIsolateHome(e.target.checked)}
            />
            <span>启用多开隔离（可自选下方隔离项）</span>
          </label>
          {isolateHome && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, paddingLeft: 20 }}>
              <label className="check-row">
                <input
                  type="checkbox"
                  checked={isolateConfig}
                  onChange={(e) => setIsolateConfig(e.target.checked)}
                />
                <span>隔离插件与 Skills 配置（.gemini/config）</span>
              </label>
              <label className="check-row">
                <input
                  type="checkbox"
                  checked={isolateConversations}
                  onChange={(e) => setIsolateConversations(e.target.checked)}
                />
                <span>隔离会话记录与产物（.gemini/antigravity）</span>
              </label>
              {!isolateConfig && !isolateConversations && (
                <span className="hint-line">
                  未选择隔离项，仅隔离窗口 User Data（登录态与窗口状态）。
                </span>
              )}
              {needsIsolatedDir && isWsl && (
                <>
                  <input
                    className="field-input mono"
                    value={wslHomeDir}
                    onChange={(e) => setWslHomeDir(e.target.value)}
                    placeholder="留空自动使用 ~/.agy-instances/<实例ID>"
                  />
                  <span className="hint-line">
                    通过 WSLENV 透传对应环境变量，不改动发行版 ~/.bashrc 与 ~/.ssh。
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
                      placeholder="Windows 隔离 Home 目录"
                    />
                    <button
                      type="button"
                      className="browse-btn"
                      title="浏览目录"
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
                      <span className="warn-line">同时隔离 USERPROFILE（推荐）</span>
                    </label>
                  )}
                </>
              )}
            </div>
          )}
        </div>

        <span className="exp-label">全局基线</span>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {prefsLoading ? (
            <span className="hint-line">正在读取全局基线同步状态…</span>
          ) : prefsStatus ? (
            <>
              <div className="inline-sync-bar">
                {prefsStatus.isPrimary && (
                  <span className="sync-pill primary-tag">基准主实例</span>
                )}
                <span className={`sync-pill ${prefsStatus.aligned ? 'ok' : 'drift'}`}>
                  {prefsStatus.aligned
                    ? '已与全局同步'
                    : `与全局有差异：${prefsStatus.driftLabels.join('、')}`}
                </span>
                <button
                  type="button"
                  className="pill-btn sm"
                  disabled={prefsSyncing}
                  onClick={() => void handleSyncPrefs(null)}
                >
                  {prefsSyncing ? '同步中…' : '同步全局基线'}
                </button>
              </div>
              {otherInstances.length > 0 && (
                <div className="inline-sync-bar">
                  <span className="hint-line">从</span>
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
                    同步通用偏好
                  </button>
                </div>
              )}
              {prefsStatus.sharedConfigWith.length > 0 && (
                <span className="hint-line">
                  与 {prefsStatus.sharedConfigWith.join('、')} 共享同一份 config.json，通知与通用偏好会同步生效。
                </span>
              )}
            </>
          ) : null}
          {prefsError && <span className="warn-line">{prefsError}</span>}
        </div>

        <span className="exp-label">远程控制</span>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {rcLoading ? (
            <span className="hint-line">正在读取该实例的 config.json…</span>
          ) : (
            <>
              <label className="check-row">
                <input
                  type="checkbox"
                  checked={rcEnabled}
                  onChange={(e) => setRcEnabled(e.target.checked)}
                />
                <span>允许作为远程控制被控端（remoteControlEnabled）</span>
              </label>
              <div className="inline-path">
                <input
                  className="field-input mono"
                  value={rcHostname}
                  onChange={(e) => setRcHostname(e.target.value)}
                  placeholder="远端显示设备名（如 Win-主力 / WSL-Arch）"
                />
                <button
                  type="button"
                  className="pill-btn sm"
                  onClick={() => setRcHostname(name.trim() || profile.name)}
                  title="将实例名称填入设备名"
                >
                  同实例名
                </button>
              </div>
              {rcMeta && rcMeta.sharedWith.length > 0 && (
                <span className="hint-line">
                  与 {rcMeta.sharedWith.join('、')} 共享同一份 config.json，修改会同步生效。
                </span>
              )}
              <span className="hint-line">
                保存后重启对应 Antigravity 实例生效；设备名用于在手机/网页端与多实例间一眼区分。
              </span>
            </>
          )}
          {rcError && <span className="warn-line">{rcError}</span>}
        </div>

        <span className="exp-label">窗口图标</span>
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
              ariaLabel="窗口图标模式"
              options={[
                { value: 'none', label: '原版无角标' },
                { value: 'auto', label: '自动角标' },
                { value: 'custom-badge', label: '自定义角标' },
                { value: 'custom-full', label: '替换整图' },
              ]}
            />
          </div>
          {(iconMode === 'custom-badge' || iconMode === 'custom-full') && (
            <div className="inline-path">
              <input
                className="field-input mono"
                value={iconPath}
                onChange={(e) => setIconPath(e.target.value)}
                placeholder="选择本地 .png 或 .ico 图片"
              />
              <button
                type="button"
                className="browse-btn"
                title="选择图标图片"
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
              ? '保持 Antigravity 原版图标，不叠加角标（运行窗口与快捷方式均使用原版图标）。'
              : iconMode === 'auto'
                ? '自动识别 Windows / Arch / Ubuntu / Fedora / Kali / openSUSE / Alpine 等发行版 Logo，贴在原图标右下角。'
                : iconMode === 'custom-badge'
                  ? '将所选 .png / .ico 图片裁成圆形徽章，贴在原图标右下角。'
                  : '使用所选 .png / .ico 图片完整替换该实例的窗口与快捷方式图标。'}
          </span>
        </div>

        <span className="exp-label">快捷方式</span>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div className="inline-sync-bar">
            <button
              type="button"
              className={`pill-btn sm ${shortcutStatus?.desktopExists ? 'ring' : ''}`}
              disabled={shortcutBusy || !shortcutStatus}
              onClick={() => void toggleShortcut('desktop')}
            >
              {shortcutStatus?.desktopExists ? '移除桌面快捷方式' : '创建桌面快捷方式'}
            </button>
            <button
              type="button"
              className={`pill-btn sm ${shortcutStatus?.startMenuExists ? 'ring' : ''}`}
              disabled={shortcutBusy || !shortcutStatus}
              onClick={() => void toggleShortcut('start-menu')}
            >
              {shortcutStatus?.startMenuExists ? '移除开始菜单' : '添加到开始菜单'}
            </button>
            {shortcutStatus?.startMenuExists && (
              <button
                type="button"
                className="icon-btn"
                title="打开开始菜单快捷方式目录"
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
            添加到开始菜单后，按 Win 键搜索实例名并右键即可固定到「开始」屏幕或任务栏。
          </span>
        </div>
      </div>

      <div className="exp-foot">
        <button type="button" className="text-btn" style={{ color: 'var(--red)' }} onClick={onRequestDelete}>
          <Trash2 size={13} /> 移除实例
        </button>
        <div className="exp-foot-right">
          {isDirty && (
            <>
              <span className="dirty-pill">有未保存更改</span>
              <button type="button" className="pill-btn sm" onClick={handleReset} disabled={saving}>
                还原
              </button>
            </>
          )}
          <button
            type="button"
            className="pill-btn primary sm"
            onClick={handleSubmit}
            disabled={saving || !isDirty}
          >
            {saving ? '保存中…' : '保存更改'}
          </button>
        </div>
      </div>
    </div>
  );
}

export function InstancesView({
  snapshot,
  profilesRoot,
  defaultIsolation,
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
              placeholder="搜索实例、环境或目录"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
        </div>
        <div className="view-bar-right">
          <button type="button" className="pill-btn primary" onClick={() => setCreateOpen(true)}>
            <Plus size={13} /> 新建实例
          </button>
        </div>
      </div>

      {snapshot.wslError && (
        <div className="notice-bar warn">
          <i className="dot" />
          <span>WSL 枚举异常：{snapshot.wslError}</span>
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
            <h2>发现未纳管实例</h2>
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
                        <span className="row-name">运行中实例</span>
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
                        一键纳管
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
        <h2>已纳管实例</h2>
        <span className="note">{filtered.length}</span>
      </div>

      <div className="list">
        {filtered.length === 0 ? (
          <div className="empty-state">
            {query ? '没有匹配的实例。' : '暂未纳管实例，点击右上角「新建实例」开始配置。'}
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
                          偏离锁定：{profile.preferredDistro || 'Windows'}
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
                            同步
                          </button>
                          <button
                            type="button"
                            className="text-btn accent"
                            onClick={() => onSyncEnv(profile.id, 'restart-locked')}
                          >
                            切回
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
                      title="点击切换自动跟随 / 锁定"
                    >
                      {profile.envPolicy === 'locked' ? (
                        <>
                          <Lock size={12} /> 锁定
                        </>
                      ) : (
                        <>
                          <Unlock size={12} /> 自动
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
                          title="将此实例窗口切换到最前面"
                        >
                          {busyById[profile.id] === 'focus' ? '切换中…' : '前置'}
                        </button>
                        <button
                          type="button"
                          className="pill-btn sm"
                          disabled={Boolean(busyById[profile.id])}
                          onClick={() =>
                            void runInstanceAction(profile.id, 'restart', () => onRestart(profile.id))
                          }
                          title="安全停止并重新启动此实例"
                        >
                          {busyById[profile.id] === 'restart' ? '重启中…' : '重启'}
                        </button>
                        <button
                          type="button"
                          className="pill-btn sm"
                          disabled={Boolean(busyById[profile.id])}
                          onClick={() => setStopping(profile)}
                        >
                          {busyById[profile.id] === 'stop' ? '停止中…' : '停止'}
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
                        {busyById[profile.id] === 'launch' ? '启动中…' : '启动'}
                      </button>
                    )}

                    <button
                      type="button"
                      className={`row-chev ${isOpen ? 'open' : ''}`}
                      onClick={() => setExpandedId(isOpen ? null : profile.id)}
                      aria-label={isOpen ? '收起配置' : '展开配置'}
                    >
                      <ChevronRight size={15} />
                    </button>
                  </div>
                </div>

                <div className={`exp-wrap ${isOpen ? 'open' : ''}`}>
                  <div className="exp-inner">
                    <InlineInstanceEditor
                      profile={profile}
                      wslDistros={snapshot.wslDistros}
                      managedInstances={snapshot.managed}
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
          title={`停止实例「${stopping.name}」？`}
          description="停止会关闭该实例当前的 Antigravity 窗口，请确认没有未保存的内容。不会删除你的对话或配置文件。"
          confirmLabel="确认停止"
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
}
