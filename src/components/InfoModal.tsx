import { useEffect } from 'react';
import { X } from 'lucide-react';
import { useI18n } from '../i18n';

export type InfoModalKind = 'license' | 'privacy' | 'shortcuts';

interface InfoModalProps {
  kind: InfoModalKind;
  onClose: () => void;
}

const MIT_TEXT = `MIT License

Copyright (c) 2026 Suhoiyis

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`;

export function InfoModal({ kind, onClose }: InfoModalProps) {
  const { t } = useI18n();
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const shortcuts: { keys: string; desc: string }[] = [
    { keys: 'Ctrl + K / Ctrl + Shift + P', desc: t('infoModal.shortcuts.cmdPalette') },
    { keys: 'Ctrl + 1 ~ 4', desc: t('infoModal.shortcuts.switchTab') },
    { keys: 'Ctrl + B', desc: t('infoModal.shortcuts.toggleSidebar') },
    { keys: 'Ctrl + ,', desc: t('infoModal.shortcuts.openSettings') },
    { keys: 'F5', desc: t('infoModal.shortcuts.refresh') },
    { keys: 'Esc', desc: t('infoModal.shortcuts.escape') },
  ];

  const title =
    kind === 'license'
      ? t('infoModal.license.title')
      : kind === 'privacy'
        ? t('infoModal.privacy.title')
        : t('infoModal.shortcuts.title');

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="info-modal-title" onClick={onClose}>
      <div className="modal-panel" style={{ width: 'min(540px, 100%)', maxWidth: 'none', maxHeight: '82vh', display: 'flex', flexDirection: 'column' }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h3 id="info-modal-title">{title}</h3>
          <button type="button" className="icon-btn" onClick={onClose} aria-label={t('common.close')}>
            <X size={15} />
          </button>
        </div>

        <div className="modal-body" style={{ overflowY: 'auto', flex: 1 }}>
          {kind === 'license' && (
            <>
              <pre className="license-pre">{MIT_TEXT}</pre>
              <div className="info-card">
                <div className="pref-name">{t('infoModal.license.thirdPartyTitle')}</div>
                <div className="pref-sub">
                  {t('infoModal.license.thirdPartyBody')}
                  <code>src-tauri/assets/distro-badges/ATTRIBUTION.txt</code>.
                </div>
              </div>
            </>
          )}

          {kind === 'privacy' && (
            <div className="info-list">
              <div className="info-card">
                <div className="pref-name">{t('infoModal.privacy.localTitle')}</div>
                <div className="pref-sub">{t('infoModal.privacy.localBody')}</div>
              </div>
              <div className="info-card">
                <div className="pref-name">{t('infoModal.privacy.readonlyTitle')}</div>
                <div className="pref-sub">
                  {t('infoModal.privacy.readonlyBodyPrefix')}
                  <code>conversation_summaries.db</code>
                  {t('infoModal.privacy.readonlyBodySuffix')}
                </div>
              </div>
              <div className="info-card">
                <div className="pref-name">{t('infoModal.privacy.storageTitle')}</div>
                <div className="pref-sub">
                  {t('infoModal.privacy.storagePart1')}
                  <code>%APPDATA%\AgyEnvManager</code>
                  {t('infoModal.privacy.storagePart2')}
                  <code>.skills-disabled</code> / <code>.rules-disabled</code>
                  {t('infoModal.privacy.storagePart3')}
                </div>
              </div>
            </div>
          )}

          {kind === 'shortcuts' && (
            <>
              <div className="list">
                {shortcuts.map((s) => (
                  <div key={s.keys} className="list-item">
                    <div className="shortcut-row">
                      <span>{s.desc}</span>
                      <kbd className="menu-kbd">{s.keys}</kbd>
                    </div>
                  </div>
                ))}
              </div>
              <div className="info-card">
                <div className="pref-name">{t('infoModal.shortcuts.tipsTitle')}</div>
                <ul className="confirm-details" style={{ background: 'transparent', padding: '6px 0 0 18px' }}>
                  <li>{t('infoModal.shortcuts.tip1')}</li>
                  <li>{t('infoModal.shortcuts.tip2')}</li>
                  <li>{t('infoModal.shortcuts.tip3')}</li>
                  <li>{t('infoModal.shortcuts.tip4')}</li>
                </ul>
              </div>
            </>
          )}
        </div>

        <div className="modal-footer">
          <button type="button" className="pill-btn primary" onClick={onClose}>
            {t('common.gotIt')}
          </button>
        </div>
      </div>
    </div>
  );
}
