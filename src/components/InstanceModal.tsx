import { useState } from 'react';
import { FolderOpen, X } from 'lucide-react';
import type {
  EnvPolicy,
  IconMode,
  InstanceProfile,
  InstanceViewItem,
  NewInstanceSyncOptions,
} from '../types/models';
import { pickDirectory, pickIconFile } from '../api/bridge';
import { IconPreviewBox } from './IconPreviewBox';
import { SegmentedControl } from './SegmentedControl';

export interface DefaultIsolationPrefs {
  isolateConfig: boolean;
  isolateConversations: boolean;
  isolateUserProfile: boolean;
}

interface InstanceModalProps {
  existing: InstanceProfile | null;
  wslDistros: string[];
  profilesRoot: string;
  defaultIsolation: DefaultIsolationPrefs;
  managedInstances: InstanceViewItem[];
  defaultTemplateId: string;
  onClose: () => void;
  onSave: (
    profile: InstanceProfile,
    templateInstanceId?: string | null,
    syncOptions?: NewInstanceSyncOptions | null,
    shortcutOptions?: { createDesktopShortcut?: boolean; createStartMenuShortcut?: boolean } | null,
  ) => Promise<void>;
}

export function InstanceModal({
  existing,
  wslDistros,
  profilesRoot,
  defaultIsolation,
  managedInstances,
  defaultTemplateId,
  onClose,
  onSave,
}: InstanceModalProps) {
  const isEdit = existing !== null;
  const defaultSlug = `Profile-${new Date().toISOString().slice(11, 19).replace(/:/g, '')}`;
  const defaultUd = isEdit ? existing.userDataDir : `${profilesRoot}\\${defaultSlug}`;

  const [name, setName] = useState(existing?.name ?? '');
  const [preferredDistro, setPreferredDistro] = useState(existing?.preferredDistro ?? '');
  const [envPolicy, setEnvPolicy] = useState<EnvPolicy>(existing?.envPolicy ?? 'auto-follow');
  const [userDataDir, setUserDataDir] = useState(defaultUd);
  const [showAdvanced, setShowAdvanced] = useState(Boolean(existing?.isolateHome));
  const [isolateHome, setIsolateHome] = useState(existing?.isolateHome ?? false);
  const [isolateConfig, setIsolateConfig] = useState(
    existing?.isolateConfig ?? defaultIsolation.isolateConfig,
  );
  const [isolateConversations, setIsolateConversations] = useState(
    existing?.isolateConversations ?? defaultIsolation.isolateConversations,
  );
  const [homeDir, setHomeDir] = useState(existing?.homeDir || `${defaultUd}\\Home`);
  const [wslHomeDir, setWslHomeDir] = useState(existing?.wslHomeDir ?? '');
  const [isolateUserProfile, setIsolateUserProfile] = useState(
    existing?.isolateUserProfile ?? defaultIsolation.isolateUserProfile,
  );
  const [templateInstanceId, setTemplateInstanceId] = useState(
    defaultTemplateId || managedInstances[0]?.profile.id || '__none__',
  );
  const [syncUserSettings, setSyncUserSettings] = useState(true);
  const [syncRules, setSyncRules] = useState(true);
  const [syncSkills, setSyncSkills] = useState(true);
  const [syncPlugins, setSyncPlugins] = useState(true);
  const [syncMcpTouched, setSyncMcpTouched] = useState(false);
  const [syncMcpManual, setSyncMcpManual] = useState(true);
  const [syncHooksTouched, setSyncHooksTouched] = useState(false);
  const [syncHooksManual, setSyncHooksManual] = useState(true);
  const [iconMode, setIconMode] = useState<IconMode>(existing?.iconMode ?? 'auto');
  const [iconPath, setIconPath] = useState(existing?.iconPath ?? '');
  const [createDesktopShortcut, setCreateDesktopShortcut] = useState(false);
  const [createStartMenuShortcut, setCreateStartMenuShortcut] = useState(false);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const isWsl = preferredDistro.trim().length > 0;
  const selectedTemplate = managedInstances.find((i) => i.profile.id === templateInstanceId);
  const templateIsWsl = Boolean(selectedTemplate?.liveDistro.trim());
  const isCrossOsTemplate =
    selectedTemplate !== undefined && selectedTemplate !== null && templateIsWsl !== isWsl;
  const effectiveSyncMcp = syncMcpTouched ? syncMcpManual : !isCrossOsTemplate;
  const effectiveSyncHooks = syncHooksTouched ? syncHooksManual : !isCrossOsTemplate;
  const needsIsolatedDir = isolateHome && (isolateConfig || isolateConversations);
  const distroOptions = [...wslDistros];
  if (preferredDistro && !distroOptions.includes(preferredDistro)) {
    distroOptions.push(preferredDistro);
  }

  async function handleBrowse(setter: (v: string) => void, current: string) {
    const selected = await pickDirectory(current || profilesRoot);
    if (selected) setter(selected);
  }

  function handleIsolateToggle(checked: boolean) {
    setIsolateHome(checked);
    if (checked && !existing) {
      setIsolateConfig(defaultIsolation.isolateConfig);
      setIsolateConversations(defaultIsolation.isolateConversations);
      setIsolateUserProfile(defaultIsolation.isolateUserProfile);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    if (!name.trim()) {
      setError('请填写实例名称');
      return;
    }
    if (!userDataDir.trim()) {
      setError('请填写 User Data 目录');
      return;
    }
    if (needsIsolatedDir && !isWsl && !homeDir.trim()) {
      setError('已开启 Windows 多开隔离，请填写隔离 Home 目录');
      return;
    }

    const next: InstanceProfile = {
      id: existing?.id ?? '',
      name: name.trim(),
      userDataDir: userDataDir.trim(),
      envPolicy,
      preferredDistro,
      lastSeenDistro: existing?.lastSeenDistro ?? preferredDistro,
      isolateHome,
      isolateConfig,
      isolateConversations,
      isolateUserProfile:
        isolateHome && !isWsl && isolateConfig && isolateConversations
          ? isolateUserProfile
          : false,
      homeDir: needsIsolatedDir && !isWsl ? homeDir.trim() : '',
      wslHomeDir: needsIsolatedDir && isWsl ? wslHomeDir.trim() : '',
      iconMode,
      iconPath: iconMode === 'auto' || iconMode === 'none' ? '' : iconPath.trim(),
      createdAt: existing?.createdAt ?? '',
    };

    setSaving(true);
    try {
      const chosenTemplate =
        !isEdit && templateInstanceId !== '__none__' ? templateInstanceId : null;
      const syncOptions: NewInstanceSyncOptions | null = chosenTemplate
        ? {
            syncUserSettings,
            syncSkills,
            syncPlugins,
            syncRules,
            syncMcp: effectiveSyncMcp,
            syncHooks: effectiveSyncHooks,
          }
        : null;
      await onSave(
        next,
        chosenTemplate,
        syncOptions,
        !isEdit ? { createDesktopShortcut, createStartMenuShortcut } : null,
      );
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" onClick={onClose}>
      <form
        className="modal-panel"
        onSubmit={handleSubmit}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <h3>{isEdit ? '编辑实例' : '新建实例'}</h3>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭">
            <X size={15} />
          </button>
        </div>
        <div className="modal-body">
          <div className="form-row">
            <label className="form-label" htmlFor="inst-name">实例名称</label>
            <input
              id="inst-name"
              className="field-input"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="例如：WSL-Ubuntu-1"
              autoFocus
            />
          </div>

          <div className="form-row">
            <label className="form-label" htmlFor="inst-env">运行环境</label>
            <select
              id="inst-env"
              className="field-select"
              value={preferredDistro}
              onChange={(e) => setPreferredDistro(e.target.value)}
            >
              <option value="">本地 Windows</option>
              {distroOptions.map((d) => (
                <option key={d} value={d}>WSL: {d}</option>
              ))}
            </select>
          </div>

          <div className="form-row">
            <span className="form-label">环境切换策略</span>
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
          </div>

          <div className="form-row">
            <label className="form-label" htmlFor="inst-ud">User Data 目录</label>
            <div className="inline-path">
              <input
                id="inst-ud"
                className="field-input mono"
                value={userDataDir}
                onChange={(e) => setUserDataDir(e.target.value)}
              />
              <button
                type="button"
                className="browse-btn"
                title="浏览目录"
                onClick={() => handleBrowse(setUserDataDir, userDataDir)}
              >
                <FolderOpen size={14} />
              </button>
            </div>
          </div>

          {!isEdit && managedInstances.length > 0 && (
            <div className="form-row">
              <label className="form-label" htmlFor="inst-template">继承设置模板</label>
              <select
                id="inst-template"
                className="field-select"
                value={templateInstanceId}
                onChange={(e) => setTemplateInstanceId(e.target.value)}
              >
                {managedInstances.map((item) => (
                  <option key={item.profile.id} value={item.profile.id}>
                    {item.profile.name}
                    {item.profile.id === defaultTemplateId ? '（基准主实例）' : ''}
                  </option>
                ))}
                <option value="__none__">仅应用全局统一基线（不继承其他偏好）</option>
              </select>
              <span className="hint-line">
                自动写入防休眠、托盘、通知、提示音与更新策略；继承模板时会安全剥离远程控制与窗口运行态（跨 OS 自动跳过 shell 启动脚本）。
              </span>
              {templateInstanceId !== '__none__' && (
                <>
                  <div className="sync-check-grid">
                    <label className="check-row">
                      <input
                        type="checkbox"
                        checked={syncUserSettings}
                        onChange={(e) => setSyncUserSettings(e.target.checked)}
                      />
                      <span>通用偏好（主题/语言/沙盒等）</span>
                    </label>
                    <label className="check-row">
                      <input
                        type="checkbox"
                        checked={syncRules}
                        onChange={(e) => setSyncRules(e.target.checked)}
                      />
                      <span>全局 Rules（GEMINI.md / rules）</span>
                    </label>
                    <label className="check-row">
                      <input
                        type="checkbox"
                        checked={syncSkills}
                        onChange={(e) => setSyncSkills(e.target.checked)}
                      />
                      <span>Skills</span>
                    </label>
                    <label className="check-row">
                      <input
                        type="checkbox"
                        checked={syncPlugins}
                        onChange={(e) => setSyncPlugins(e.target.checked)}
                      />
                      <span>插件</span>
                    </label>
                    <label className="check-row">
                      <input
                        type="checkbox"
                        checked={effectiveSyncMcp}
                        onChange={(e) => {
                          setSyncMcpTouched(true);
                          setSyncMcpManual(e.target.checked);
                        }}
                      />
                      <span>独立 MCP（mcp_config.json）</span>
                    </label>
                    <label className="check-row">
                      <input
                        type="checkbox"
                        checked={effectiveSyncHooks}
                        onChange={(e) => {
                          setSyncHooksTouched(true);
                          setSyncHooksManual(e.target.checked);
                        }}
                      />
                      <span>全局 Hooks（hooks.json）</span>
                    </label>
                  </div>
                  {isCrossOsTemplate && (effectiveSyncMcp || effectiveSyncHooks) && (
                    <span className="warn-line">
                      跨 Windows / WSL 同步时，本地 stdio MCP 或 Hook 命令路径可能需要手动调整。
                    </span>
                  )}
                </>
              )}
            </div>
          )}

          <div style={{ paddingTop: 2 }}>
            <button
              type="button"
              className="text-btn accent"
              onClick={() => setShowAdvanced((v) => !v)}
            >
              {showAdvanced ? '收起高级选项' : '同环境多开（自定义隔离项）'}
            </button>
            {showAdvanced && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 9, marginTop: 10 }}>
                <label className="check-row">
                  <input
                    type="checkbox"
                    checked={isolateHome}
                    onChange={(e) => handleIsolateToggle(e.target.checked)}
                  />
                  <span>
                    启用多开隔离
                    <br />
                    <span className="hint-line">
                      {isWsl
                        ? '通过 WSLENV 透传对应目录环境变量，不影响发行版 ~/.bashrc 与 ~/.ssh。'
                        : '同 Windows 环境多开时，按下方勾选项独立隔离对应目录。'}
                    </span>
                  </span>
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
                      <div className="form-row" style={{ marginTop: 2 }}>
                        <label className="form-label" htmlFor="inst-wsl-home">
                          WSL 隔离目录（Linux 路径，可选）
                        </label>
                        <input
                          id="inst-wsl-home"
                          className="field-input mono"
                          value={wslHomeDir}
                          onChange={(e) => setWslHomeDir(e.target.value)}
                          placeholder="留空自动使用 ~/.agy-instances/<实例ID>"
                        />
                      </div>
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
                            onClick={() => handleBrowse(setHomeDir, homeDir)}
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
                            <span className="warn-line">
                              同时隔离 USERPROFILE（推荐开启，因 Node os.homedir() 读取 USERPROFILE）
                            </span>
                          </label>
                        )}
                      </>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="form-row">
            <span className="form-label">窗口图标</span>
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
                ? '保持 Antigravity 原版图标，不叠加角标。'
                : iconMode === 'auto'
                  ? '自动按 Windows / WSL 发行版生成右下角 Logo 角标。'
                  : iconMode === 'custom-badge'
                    ? '将所选 .png / .ico 图片裁成圆形徽章贴在右下角。'
                    : '使用所选 .png / .ico 图片完整替换窗口与快捷方式图标。'}
            </span>
          </div>

          {!isEdit && (
            <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', paddingTop: 2 }}>
              <label className="check-row">
                <input
                  type="checkbox"
                  checked={createDesktopShortcut}
                  onChange={(e) => setCreateDesktopShortcut(e.target.checked)}
                />
                <span>创建桌面快捷方式</span>
              </label>
              <label className="check-row">
                <input
                  type="checkbox"
                  checked={createStartMenuShortcut}
                  onChange={(e) => setCreateStartMenuShortcut(e.target.checked)}
                />
                <span>添加到开始菜单</span>
              </label>
            </div>
          )}

          {error && (
            <div className="notice-bar warn">
              <i className="dot" />
              <span>{error}</span>
            </div>
          )}
        </div>
        <div className="modal-footer">
          <button type="button" className="pill-btn" onClick={onClose} disabled={saving}>取消</button>
          <button type="submit" className="pill-btn primary" disabled={saving}>
            {saving ? '保存中…' : '保存'}
          </button>
        </div>
      </form>
    </div>
  );
}
