import { useEffect, useState } from 'react';
import { Check, Copy, ExternalLink, X } from 'lucide-react';
import type { AppMetaInfo } from '../types/models';
import { BrandLayersIcon } from './NavIcons';
import { useI18n } from '../i18n';

interface AboutModalProps {
  meta: AppMetaInfo | null;
  onClose: () => void;
  onOpenExternal: (url: string) => void;
  onCopyDiagnostics: () => Promise<void>;
}

export function AboutModal({ meta, onClose, onOpenExternal, onCopyDiagnostics }: AboutModalProps) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  const appVer = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '0.2.0';
  const reactVer = typeof __APP_REACT_VERSION__ !== 'undefined' ? __APP_REACT_VERSION__ : '18.3.1';
  const viteVer = typeof __APP_VITE_VERSION__ !== 'undefined' ? __APP_VITE_VERSION__ : '6.0.0';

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

  async function handleCopy() {
    await onCopyDiagnostics();
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  }

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="about-modal-title" onClick={onClose}>
      <div className="modal-panel" style={{ width: 'min(480px, 100%)' }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h3 id="about-modal-title">{t('about.title')}</h3>
          <button type="button" className="icon-btn" onClick={onClose} aria-label={t('common.close')}>
            <X size={15} />
          </button>
        </div>

        <div className="modal-body">
          <div className="about-hero">
            <span className="about-logo">
              <BrandLayersIcon size={28} />
            </span>
            <div>
              <div className="about-title-row">
                <span className="about-title">{t('app.title')}</span>
                <span className="sync-pill primary-tag tabular">v{meta?.version ?? appVer}</span>
              </div>
              <div className="hint-line">{t('app.subtitle')}</div>
            </div>
          </div>

          <div className="about-grid mono">
            <span className="about-k">{t('about.version')}</span>
            <span className="about-v">{meta?.version ?? appVer}</span>
            <span className="about-k">{t('about.gitCommit')}</span>
            <span className="about-v">{meta?.gitCommit ?? 'unknown'}</span>
            <span className="about-k">{t('about.commitDate')}</span>
            <span className="about-v">{meta?.gitCommitDate ?? 'unknown'}</span>
            <span className="about-k">{t('about.buildDate')}</span>
            <span className="about-v">{meta?.buildDate ?? 'unknown'}</span>
            <span className="about-k">{t('about.tauri')}</span>
            <span className="about-v">{meta?.tauriVersion ?? '2.x'}</span>
            <span className="about-k">{t('about.rust')}</span>
            <span className="about-v">{meta?.rustcVersion ?? 'unknown'}</span>
            <span className="about-k">{t('about.reactVite')}</span>
            <span className="about-v">{reactVer} / {viteVer}</span>
            <span className="about-k">{t('about.os')}</span>
            <span className="about-v">{meta?.osInfo ?? 'Windows'}</span>
            <span className="about-k">{t('about.author')}</span>
            <span className="about-v">{meta?.author ?? 'Suhoiyis'}</span>
            <span className="about-k">{t('about.license')}</span>
            <span className="about-v">{meta?.licenseName ?? 'MIT'}</span>
          </div>

          <div className="about-links">
            <button
              type="button"
              className="about-link"
              onClick={() => onOpenExternal(meta?.repoUrl ?? 'https://github.com/Suhoiyis/agy-env-manager')}
            >
              <span>{t('about.repo', { url: meta?.repoUrl ?? 'https://github.com/Suhoiyis/agy-env-manager' })}</span>
              <ExternalLink size={12} />
            </button>
          </div>
        </div>

        <div className="modal-footer">
          <button type="button" className="pill-btn ring" onClick={() => void handleCopy()}>
            {copied ? <Check size={13} /> : <Copy size={13} />}
            <span>{copied ? t('about.copiedDiagnostics') : t('about.copyDiagnostics')}</span>
          </button>
          <button type="button" className="pill-btn primary" onClick={onClose}>
            {t('common.close')}
          </button>
        </div>
      </div>
    </div>
  );
}
