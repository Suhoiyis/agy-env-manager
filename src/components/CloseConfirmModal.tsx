import { useCallback, useEffect, useState } from 'react';
import { Minimize2, Power, X } from 'lucide-react';

interface CloseConfirmModalProps {
  onConfirm: (action: 'minimize-to-tray' | 'exit', remember: boolean) => Promise<void>;
  onCancel: () => void;
}

export function CloseConfirmModal({ onConfirm, onCancel }: CloseConfirmModalProps) {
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
          <h3 id="close-modal-title">关闭窗口</h3>
          <button type="button" className="icon-btn" onClick={onCancel} aria-label="取消">
            <X size={15} />
          </button>
        </div>

        <div className="modal-body">
          <div className="choice-cards" role="radiogroup" aria-label="选择关闭方式">
            <label className={`choice-card ${choice === 'minimize-to-tray' ? 'selected' : ''}`}>
              <input
                type="radio"
                name="close-behavior"
                checked={choice === 'minimize-to-tray'}
                onChange={() => setChoice('minimize-to-tray')}
              />
              <Minimize2 size={16} className="choice-card-ic" />
              <div className="choice-card-body">
                <div className="choice-card-title">最小化到托盘（后台运行）</div>
                <div className="choice-card-sub">
                  保留系统托盘常驻图标，持续追踪 WSL 环境切换。Windows 11 默认可能折叠在任务栏右下角「^」溢出区。
                </div>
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
                <div className="choice-card-title">直接退出程序</div>
                <div className="choice-card-sub">
                  彻底关闭管理器并移除托盘图标。已运行的 Antigravity 实例不会受到影响。
                </div>
              </div>
            </label>
          </div>

          <label className="check-row" style={{ marginTop: 2 }}>
            <input
              type="checkbox"
              checked={remember}
              onChange={(e) => setRemember(e.target.checked)}
            />
            <span>记住我的选择，下次不再询问</span>
          </label>
          <div className="hint-line">日后可随时在「设置与备份 → 管理器」中重新调整此选项。</div>
        </div>

        <div className="modal-footer">
          <button type="button" className="pill-btn" onClick={onCancel} disabled={submitting}>
            取消
          </button>
          <button
            type="button"
            className={`pill-btn ${choice === 'exit' ? 'danger' : 'primary'}`}
            onClick={() => void handleSubmit()}
            disabled={submitting}
          >
            确定
          </button>
        </div>
      </div>
    </div>
  );
}
