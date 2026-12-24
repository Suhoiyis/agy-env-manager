import { useState } from 'react';
import { FolderOpen, X } from 'lucide-react';
import type { EnvPolicy, InstanceProfile } from '../types/models';
import { pickDirectory } from '../api/bridge';
import { SegmentedControl } from './SegmentedControl';

interface InstanceModalProps {
  existing: InstanceProfile | null;
  wslDistros: string[];
  profilesRoot: string;
  onClose: () => void;
  onSave: (profile: InstanceProfile) => Promise<void>;
}

export function InstanceModal({
  existing,
  wslDistros,
  profilesRoot,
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
  const [homeDir, setHomeDir] = useState(existing?.homeDir || `${defaultUd}\\Home`);
  const [isolateUserProfile, setIsolateUserProfile] = useState(existing?.isolateUserProfile ?? false);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const distroOptions = [...wslDistros];
  if (preferredDistro && !distroOptions.includes(preferredDistro)) {
    distroOptions.push(preferredDistro);
  }

  async function handleBrowse(setter: (v: string) => void, current: string) {
    const selected = await pickDirectory(current || profilesRoot);
    if (selected) setter(selected);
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
    if (isolateHome && !homeDir.trim()) {
      setError('已开启独立 HOME，请填写隔离 Home 目录');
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
      isolateUserProfile: isolateHome ? isolateUserProfile : false,
      homeDir: isolateHome ? homeDir.trim() : '',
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
              placeholder="例如：WSL-Ubuntu"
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
              {showAdvanced ? '收起高级选项' : '同环境多开（独立 HOME 隔离）'}
            </button>
            {showAdvanced && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 9, marginTop: 10 }}>
                <label className="check-row">
                  <input
                    type="checkbox"
                    checked={isolateHome}
                    onChange={(e) => setIsolateHome(e.target.checked)}
                  />
                  <span>
                    启用独立 HOME 目录
                    <br />
                    <span className="hint-line">默认关闭；仅在同一环境需要多开独立插件或配置时启用。</span>
                  </span>
                </label>

                {isolateHome && (
                  <>
                    <div className="inline-path">
                      <input
                        className="field-input mono"
                        value={homeDir}
                        onChange={(e) => setHomeDir(e.target.value)}
                        placeholder="隔离 Home 目录"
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
                    <label className="check-row">
                      <input
                        type="checkbox"
                        checked={isolateUserProfile}
                        onChange={(e) => setIsolateUserProfile(e.target.checked)}
                      />
                      <span className="warn-line">
                        同时隔离 USERPROFILE（谨慎：会影响该实例内 Windows 终端用户目录）
                      </span>
                    </label>
                  </>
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
