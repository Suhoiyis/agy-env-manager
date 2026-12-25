import { useState } from 'react';
import { FolderOpen, X } from 'lucide-react';
import type { EnvPolicy, InstanceProfile } from '../types/models';
import { pickDirectory } from '../api/bridge';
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
  onClose: () => void;
  onSave: (profile: InstanceProfile) => Promise<void>;
}

export function InstanceModal({
  existing,
  wslDistros,
  profilesRoot,
  defaultIsolation,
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
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const isWsl = preferredDistro.trim().length > 0;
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
      iconPath: existing?.iconPath ?? '',
      createdAt: existing?.createdAt ?? '',
    };

    setSaving(true);
    try {
      await onSave(next);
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
