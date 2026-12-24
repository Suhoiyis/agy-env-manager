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
    <div className="modal-backdrop" role="dialog" aria-modal="true">
      <div className="modal-panel" style={{ maxWidth: 480 }}>
        <div className="modal-header">
          <h3>删除实例 — {profile.name}</h3>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClose} aria-label="关闭">
            <X size={16} />
          </button>
        </div>
        <div className="modal-body form-stack">
          <p style={{ margin: 0 }}>
            请选择移除方式。磁盘数据目录如下：
          </p>
          <div className="advanced-box mono" style={{ wordBreak: 'break-all' }}>
            <div>{profile.userDataDir}</div>
            {hasExternalHome && <div>{profile.homeDir}</div>}
          </div>
          <span className="hint-text">
            如果仅想从管理器中取消纳管，请点击「仅移除配置」。删除数据前请先停止该实例。
          </span>
        </div>
        <div className="modal-footer">
          <button type="button" className="btn" onClick={onClose}>取消</button>
          <button type="button" className="btn" onClick={() => onConfirm(false)}>仅移除配置</button>
          <button type="button" className="btn btn-danger" onClick={() => onConfirm(true)}>
            连同目录删除
          </button>
        </div>
      </div>
    </div>
  );
}
