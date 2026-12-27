import { X } from 'lucide-react';
import type { InstanceProfile } from '../types/models';
import { useI18n } from '../i18n';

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
  const { t } = useI18n();
  const hasExternalHome =
    profile.isolateHome &&
    Boolean(profile.homeDir) &&
    !profile.homeDir.toLowerCase().startsWith(profile.userDataDir.toLowerCase());

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" onClick={onClose}>
      <div className="modal-panel" style={{ maxWidth: 460 }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h3>{t('deleteModal.title', { name: profile.name })}</h3>
          <button type="button" className="icon-btn" onClick={onClose} aria-label={t('common.close')}>
            <X size={15} />
          </button>
        </div>
        <div className="modal-body">
          <p className="hint-line" style={{ fontSize: 12.5 }}>
            {t('deleteModal.desc')}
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
          <button type="button" className="pill-btn" onClick={onClose}>{t('common.cancel')}</button>
          <button type="button" className="pill-btn ring" onClick={() => onConfirm(false)}>
            {t('deleteModal.configOnly')}
          </button>
          <button type="button" className="pill-btn danger" onClick={() => onConfirm(true)}>
            {t('deleteModal.deleteData')}
          </button>
        </div>
      </div>
    </div>
  );
}
