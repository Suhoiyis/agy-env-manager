import { useState } from 'react';
import { FolderOpen, X } from 'lucide-react';
import type {
  EnvPolicy,
  IconMode,
  InstanceProfile,
  InstanceProxyMode,
  InstanceViewItem,
  NewInstanceSyncOptions,
} from '../types/models';
import { pickDirectory, pickIconFile } from '../api/bridge';
import { IconPreviewBox } from './IconPreviewBox';
import { SegmentedControl } from './SegmentedControl';
import { useI18n } from '../i18n';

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
  const { t } = useI18n();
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
  const [proxyMode, setProxyMode] = useState<InstanceProxyMode>(existing?.proxy?.mode ?? 'inherit');
  const [proxyUrl, setProxyUrl] = useState(existing?.proxy?.url ?? '');
  const [proxyNoProxy, setProxyNoProxy] = useState(existing?.proxy?.noProxy ?? '');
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
      setError(t('instModal.errNameRequired'));
      return;
    }
    if (!userDataDir.trim()) {
      setError(t('instModal.errUdRequired'));
      return;
    }
    if (needsIsolatedDir && !isWsl && !homeDir.trim()) {
      setError(t('instModal.errHomeRequired'));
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
      proxy: {
        mode: proxyMode,
        url: proxyMode === 'custom' ? proxyUrl.trim() : '',
        noProxy: proxyMode === 'custom' || proxyMode === 'system' ? proxyNoProxy.trim() : '',
      },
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
          <h3>{isEdit ? t('instModal.editTitle') : t('instModal.createTitle')}</h3>
          <button type="button" className="icon-btn" onClick={onClose} aria-label={t('common.close')}>
            <X size={15} />
          </button>
        </div>
        <div className="modal-body">
          <div className="form-row">
            <label className="form-label" htmlFor="inst-name">{t('instModal.name')}</label>
            <input
              id="inst-name"
              className="field-input"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t('instModal.namePlaceholder')}
              autoFocus
            />
          </div>

          <div className="form-row">
            <label className="form-label" htmlFor="inst-env">{t('instModal.env')}</label>
            <select
              id="inst-env"
              className="field-select"
              value={preferredDistro}
              onChange={(e) => setPreferredDistro(e.target.value)}
            >
              <option value="">{t('common.localWindows')}</option>
              {distroOptions.map((d) => (
                <option key={d} value={d}>WSL: {d}</option>
              ))}
            </select>
          </div>

          <div className="form-row">
            <span className="form-label">{t('instModal.policy')}</span>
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
          </div>

          <div className="form-row">
            <label className="form-label" htmlFor="inst-ud">{t('instModal.userData')}</label>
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
                title={t('common.browseDir')}
                onClick={() => handleBrowse(setUserDataDir, userDataDir)}
              >
                <FolderOpen size={14} />
              </button>
            </div>
          </div>

          {!isEdit && managedInstances.length > 0 && (
            <div className="form-row">
              <label className="form-label" htmlFor="inst-template">{t('instModal.template')}</label>
              <select
                id="inst-template"
                className="field-select"
                value={templateInstanceId}
                onChange={(e) => setTemplateInstanceId(e.target.value)}
              >
                {managedInstances.map((item) => (
                  <option key={item.profile.id} value={item.profile.id}>
                    {item.profile.name}
                    {item.profile.id === defaultTemplateId ? t('instModal.templatePrimaryTag') : ''}
                  </option>
                ))}
                <option value="__none__">{t('instModal.templateNone')}</option>
              </select>
              <span className="hint-line">
                {t('instModal.templateHint')}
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
                      <span>{t('instModal.syncUserSettings')}</span>
                    </label>
                    <label className="check-row">
                      <input
                        type="checkbox"
                        checked={syncRules}
                        onChange={(e) => setSyncRules(e.target.checked)}
                      />
                      <span>{t('instModal.syncRules')}</span>
                    </label>
                    <label className="check-row">
                      <input
                        type="checkbox"
                        checked={syncSkills}
                        onChange={(e) => setSyncSkills(e.target.checked)}
                      />
                      <span>{t('instModal.syncSkills')}</span>
                    </label>
                    <label className="check-row">
                      <input
                        type="checkbox"
                        checked={syncPlugins}
                        onChange={(e) => setSyncPlugins(e.target.checked)}
                      />
                      <span>{t('instModal.syncPlugins')}</span>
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
                      <span>{t('instModal.syncMcp')}</span>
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
                      <span>{t('instModal.syncHooks')}</span>
                    </label>
                  </div>
                  {isCrossOsTemplate && (effectiveSyncMcp || effectiveSyncHooks) && (
                    <span className="warn-line">
                      {t('instModal.crossOsWarn')}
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
              {showAdvanced ? t('instModal.hideAdvanced') : t('instModal.showAdvanced')}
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
                    {t('instModal.isolateEnable')}
                    <br />
                    <span className="hint-line">
                      {isWsl ? t('instModal.isolateWslHint') : t('instModal.isolateWinHint')}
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
                      <div className="form-row" style={{ marginTop: 2 }}>
                        <label className="form-label" htmlFor="inst-wsl-home">
                          {t('instModal.wslHomeLabel')}
                        </label>
                        <input
                          id="inst-wsl-home"
                          className="field-input mono"
                          value={wslHomeDir}
                          onChange={(e) => setWslHomeDir(e.target.value)}
                          placeholder={t('instModal.wslHomePlaceholder')}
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
                            placeholder={t('instModal.winHomePlaceholder')}
                          />
                          <button
                            type="button"
                            className="browse-btn"
                            title={t('common.browseDir')}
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
                              {t('instModal.isolateUserProfile')}
                            </span>
                          </label>
                        )}
                      </>
                    )}
                  </div>
                )}

                <div className="form-row" style={{ marginTop: 4 }}>
                  <span className="form-label">{t('instModal.proxyLabel')}</span>
                  <div>
                    <SegmentedControl<InstanceProxyMode>
                      variant="compact"
                      value={proxyMode}
                      onChange={setProxyMode}
                      ariaLabel={t('instModal.proxyLabel')}
                      options={[
                        { value: 'inherit', label: t('editor.proxyInherit') },
                        { value: 'system', label: t('editor.proxySystem') },
                        { value: 'custom', label: t('editor.proxyCustom') },
                        { value: 'direct', label: t('editor.proxyDirect') },
                      ]}
                    />
                  </div>
                  {proxyMode === 'custom' && (
                    <>
                      <input
                        className="field-input mono"
                        value={proxyUrl}
                        onChange={(e) => setProxyUrl(e.target.value)}
                        placeholder={t('editor.proxyUrlPlaceholder')}
                      />
                      <input
                        className="field-input mono"
                        value={proxyNoProxy}
                        onChange={(e) => setProxyNoProxy(e.target.value)}
                        placeholder={t('editor.proxyNoProxyPlaceholder')}
                      />
                    </>
                  )}
                  <span className="hint-line">{t('instModal.proxyHint')}</span>
                </div>
              </div>
            )}
          </div>

          <div className="form-row">
            <span className="form-label">{t('instModal.iconLabel')}</span>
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
                ? t('instModal.iconHintNone')
                : iconMode === 'auto'
                  ? t('instModal.iconHintAuto')
                  : iconMode === 'custom-badge'
                    ? t('instModal.iconHintBadge')
                    : t('instModal.iconHintFull')}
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
                <span>{t('instModal.createDesktopShortcut')}</span>
              </label>
              <label className="check-row">
                <input
                  type="checkbox"
                  checked={createStartMenuShortcut}
                  onChange={(e) => setCreateStartMenuShortcut(e.target.checked)}
                />
                <span>{t('instModal.createStartMenuShortcut')}</span>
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
          <button type="button" className="pill-btn" onClick={onClose} disabled={saving}>
            {t('common.cancel')}
          </button>
          <button type="submit" className="pill-btn primary" disabled={saving}>
            {saving ? t('common.saving') : t('common.save')}
          </button>
        </div>
      </form>
    </div>
  );
}
