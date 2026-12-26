import { useEffect, useState } from 'react';
import { Check, Copy, ExternalLink, X } from 'lucide-react';
import type { AppMetaInfo } from '../types/models';
import { BrandLayersIcon } from './NavIcons';

interface AboutModalProps {
  meta: AppMetaInfo | null;
  onClose: () => void;
  onOpenExternal: (url: string) => void;
  onCopyDiagnostics: () => Promise<void>;
}

export function AboutModal({ meta, onClose, onOpenExternal, onCopyDiagnostics }: AboutModalProps) {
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
          <h3 id="about-modal-title">关于</h3>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭">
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
                <span className="about-title">{meta?.appName ?? 'Antigravity WSL 环境管理器'}</span>
                <span className="sync-pill primary-tag tabular">v{meta?.version ?? appVer}</span>
              </div>
              <div className="hint-line">面向 Windows + 多 WSL 并行开发的 Antigravity 桌面控制中心</div>
            </div>
          </div>

          <div className="about-grid mono">
            <span className="about-k">版本</span>
            <span className="about-v">{meta?.version ?? appVer}</span>
            <span className="about-k">Git Commit</span>
            <span className="about-v">{meta?.gitCommit ?? 'unknown'}</span>
            <span className="about-k">提交日期</span>
            <span className="about-v">{meta?.gitCommitDate ?? 'unknown'}</span>
            <span className="about-k">构建日期</span>
            <span className="about-v">{meta?.buildDate ?? 'unknown'}</span>
            <span className="about-k">Tauri</span>
            <span className="about-v">{meta?.tauriVersion ?? '2.x'}</span>
            <span className="about-k">Rust</span>
            <span className="about-v">{meta?.rustcVersion ?? 'unknown'}</span>
            <span className="about-k">React / Vite</span>
            <span className="about-v">{reactVer} / {viteVer}</span>
            <span className="about-k">操作系统</span>
            <span className="about-v">{meta?.osInfo ?? 'Windows'}</span>
            <span className="about-k">作者</span>
            <span className="about-v">{meta?.author ?? 'Suhoiyis'}</span>
            <span className="about-k">许可证</span>
            <span className="about-v">{meta?.licenseName ?? 'MIT'}</span>
          </div>

          <div className="about-links">
            <button
              type="button"
              className="about-link"
              onClick={() => onOpenExternal(meta?.repoUrl ?? 'https://github.com/Suhoiyis/agy-env-manager')}
            >
              <span>GitHub 仓库：{meta?.repoUrl ?? 'https://github.com/Suhoiyis/agy-env-manager'}</span>
              <ExternalLink size={12} />
            </button>
          </div>
        </div>

        <div className="modal-footer">
          <button type="button" className="pill-btn ring" onClick={() => void handleCopy()}>
            {copied ? <Check size={13} /> : <Copy size={13} />}
            <span>{copied ? '已复制诊断信息' : '复制诊断信息'}</span>
          </button>
          <button type="button" className="pill-btn primary" onClick={onClose}>
            关闭
          </button>
        </div>
      </div>
    </div>
  );
}
