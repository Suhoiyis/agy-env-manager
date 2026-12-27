import { useCallback, useEffect, useState } from 'react';
import { Minimize2, Power, X } from 'lucide-react';
import { useI18n } from '../i18n';

interface CloseConfirmModalProps {
  onConfirm: (action: 'minimize-to-tray' | 'exit', remember: boolean) => Promise<void>;
  onCancel: () => void;
}

export function CloseConfirmModal({ onConfirm, onCancel }: CloseConfirmModalProps) {
  const { t } = useI18n();
  const [choice, setChoice] = useState<'minimize-to-tray' | 'exit'>('minimize-to-tray');
  const [remember, setRemember] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = useCallback(async () => {
    if (submitting) return;
    setSubmitting(true);
    try {
      await onConfirm(choice, remember);
    } finally {
      setSubmitting(false);
    }
  }, [submitting, onConfirm, choice, remember]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (!submitting) onCancel();
      } else if (e.key === 'Enter') {
        const tag = (e.target as HTMLElement | null)?.tagName;
        if (tag === 'BUTTON' || tag === 'INPUT') return;
        e.preventDefault();
        void handleSubmit();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onCancel, handleSubmit, submitting]);

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="close-modal-title" onClick={onCancel}>
      <div className="modal-panel" style={{ width: 'min(440px, 100%)' }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h3 id="close-modal-title">{t('closeModal.title')}</h3>
          <button type="button" className="icon-btn" onClick={onCancel} aria-label={t('common.cancel')}>
            <X size={15} />
          </button>
        </div>

        <div className="modal-body">
          <div className="choice-cards" role="radiogroup" aria-label={t('closeModal.radioAria')}>
            <label className={`choice-card ${choice === 'minimize-to-tray' ? 'selected' : ''}`}>
              <input
                type="radio"
                name="close-behavior"
                checked={choice === 'minimize-to-tray'}
                onChange={() => setChoice('minimize-to-tray')}
              />
              <Minimize2 size={16} className="choice-card-ic" />
              <div className="choice-card-body">
                <div className="choice-card-title">{t('closeModal.minimizeTitle')}</div>
                <div className="choice-card-sub">{t('closeModal.minimizeSub')}</div>
              </div>
            </label>

            <label className={`choice-card ${choice === 'exit' ? 'selected' : ''}`}>
              <input
                type="radio"
                name="close-behavior"
                checked={choice === 'exit'}
                onChange={() => setChoice('exit')}
              />
              <Power size={16} className="choice-card-ic danger" />
              <div className="choice-card-body">
                <div className="choice-card-title">{t('closeModal.exitTitle')}</div>
                <div className="choice-card-sub">{t('closeModal.exitSub')}</div>
              </div>
            </label>
          </div>

          <label className="check-row" style={{ marginTop: 2 }}>
            <input
              type="checkbox"
              checked={remember}
              onChange={(e) => setRemember(e.target.checked)}
            />
            <span>{t('closeModal.remember')}</span>
          </label>
          <div className="hint-line">{t('closeModal.hint')}</div>
        </div>

        <div className="modal-footer">
          <button type="button" className="pill-btn" onClick={onCancel} disabled={submitting}>
            {t('common.cancel')}
          </button>
          <button
            type="button"
            className={`pill-btn ${choice === 'exit' ? 'danger' : 'primary'}`}
            onClick={() => void handleSubmit()}
            disabled={submitting}
          >
            {t('common.confirm')}
          </button>
        </div>
      </div>
    </div>
  );
}
