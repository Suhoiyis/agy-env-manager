import { AlertTriangle, X } from 'lucide-react';

interface ConfirmActionModalProps {
  title: string;
  description: string;
  details?: string[];
  confirmLabel?: string;
  danger?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmActionModal({
  title,
  description,
  details,
  confirmLabel = '确认执行',
  danger = false,
  onConfirm,
  onCancel,
}: ConfirmActionModalProps) {
  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" onClick={onCancel}>
      <div className="modal-panel" style={{ width: 'min(440px, 100%)' }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h3 style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
            {danger && <AlertTriangle size={15} style={{ color: 'var(--red)' }} />}
            <span>{title}</span>
          </h3>
          <button type="button" className="icon-btn" onClick={onCancel} aria-label="关闭">
            <X size={15} />
          </button>
        </div>
        <div className="modal-body">
          <div style={{ fontSize: 13, lineHeight: 1.55, color: 'var(--fg)' }}>{description}</div>
          {details && details.length > 0 && (
            <ul className="confirm-details">
              {details.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          )}
        </div>
        <div className="modal-footer">
          <button type="button" className="pill-btn" onClick={onCancel}>
            取消
          </button>
          <button
            type="button"
            className={`pill-btn ${danger ? 'danger' : 'primary'}`}
            onClick={onConfirm}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
