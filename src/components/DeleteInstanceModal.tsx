import { X } from 'lucide-react';
import type { InstanceProfile } from '../types/models';

interface DeleteInstanceModalProps {
  profile: InstanceProfile;
  onClose: () => void;
  onConfirm: (deleteData: boolean) => Promise<void>;
}

export function DeleteInstanceModal({
  profile,
  onClose,
  onConfirm,
}: DeleteInstanceModalProps) {
  const hasExternalHome =
    profile.isolateHome &&
    Boolean(profile.homeDir) &&
    !profile.homeDir.toLowerCase().startsWith(profile.userDataDir.toLowerCase());

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" onClick={onClose}>
      <div className="modal-panel" style={{ maxWidth: 460 }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h3>移除「{profile.name}」</h3>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭">
            <X size={15} />
          </button>
        </div>
        <div className="modal-body">
          <p className="hint-line" style={{ fontSize: 12.5 }}>
            仅移除配置会保留磁盘上的所有数据；选择连同目录删除前请先停止该实例。
          </p>
          <div
            className="mono"
            style={{
              padding: '9px 11px',
              borderRadius: 8,
              background: 'var(--card-2)',
              border: '1px solid var(--line-2)',
              wordBreak: 'break-all',
              color: 'var(--fg-2)',
            }}
          >
            <div>{profile.userDataDir}</div>
            {hasExternalHome && <div>{profile.homeDir}</div>}
          </div>
        </div>
        <div className="modal-footer">
          <button type="button" className="pill-btn" onClick={onClose}>取消</button>
          <button type="button" className="pill-btn ring" onClick={() => onConfirm(false)}>
            仅移除配置
          </button>
          <button type="button" className="pill-btn danger" onClick={() => onConfirm(true)}>
            连同目录删除
          </button>
        </div>
      </div>
    </div>
  );
}
