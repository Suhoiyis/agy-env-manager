import { useEffect, useRef, useState } from 'react';
import {
  Activity,
  BookOpen,
  Bug,
  ChevronRight,
  FolderOpen,
  Info,
  Keyboard,
  MoreHorizontal,
  Power,
  Scale,
  Search,
  ShieldCheck,
} from 'lucide-react';

export interface AppMenuProps {
  onOpenCommandPalette: () => void;
  onOpenProcessExplorer: () => void;
  onOpenDataDir: (kind: 'config' | 'library' | 'profiles') => void;
  onOpenShortcuts: () => void;
  onOpenDocs: () => void;
  onReportIssue: () => void;
  onOpenLicense: () => void;
  onOpenPrivacy: () => void;
  onOpenAbout: () => void;
  onForceExit: () => void;
}

export function AppMenu({
  onOpenCommandPalette,
  onOpenProcessExplorer,
  onOpenDataDir,
  onOpenShortcuts,
  onOpenDocs,
  onReportIssue,
  onOpenLicense,
  onOpenPrivacy,
  onOpenAbout,
  onForceExit,
}: AppMenuProps) {
  const [open, setOpen] = useState(false);
  const [dirsOpen, setDirsOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) {
      setDirsOpen(false);
      return;
    }
    const onPointerDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  function run(action: () => void) {
    setOpen(false);
    action();
  }

  return (
    <div className="app-menu-wrap" ref={rootRef}>
      <button
        type="button"
        className={`icon-btn ${open ? 'on' : ''}`}
        onClick={() => setOpen((v) => !v)}
        title="更多选项"
        aria-label="更多选项"
        aria-haspopup="menu"
        aria-expanded={open}
      >
        <MoreHorizontal size={15} />
      </button>

      {open && (
        <div className="app-menu-pop" role="menu" aria-label="应用菜单">
          <button
            type="button"
            role="menuitem"
            className="menu-item"
            onClick={() => run(onOpenCommandPalette)}
          >
            <Search size={14} className="menu-ic" />
            <span className="menu-label">命令与快速搜索</span>
            <kbd className="menu-kbd">Ctrl K</kbd>
          </button>

          <button
            type="button"
            role="menuitem"
            className="menu-item"
            onClick={() => run(onOpenProcessExplorer)}
          >
            <Activity size={14} className="menu-ic" />
            <span className="menu-label">进程资源管理器</span>
          </button>

          <div
            className="menu-sub-wrap"
            onMouseEnter={() => setDirsOpen(true)}
            onMouseLeave={() => setDirsOpen(false)}
          >
            <button
              type="button"
              role="menuitem"
              aria-haspopup="menu"
              aria-expanded={dirsOpen}
              className="menu-item"
              onClick={() => setDirsOpen((v) => !v)}
            >
              <FolderOpen size={14} className="menu-ic" />
              <span className="menu-label">打开数据目录</span>
              <ChevronRight size={13} className="menu-chev" />
            </button>
            {dirsOpen && (
              <div className="app-menu-sub" role="menu">
                <button
                  type="button"
                  role="menuitem"
                  className="menu-item"
                  onClick={() => run(() => onOpenDataDir('config'))}
                >
                  <span className="menu-label">配置目录 (AgyEnvManager)</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="menu-item"
                  onClick={() => run(() => onOpenDataDir('library'))}
                >
                  <span className="menu-label">独立资产总库</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="menu-item"
                  onClick={() => run(() => onOpenDataDir('profiles'))}
                >
                  <span className="menu-label">Profiles 根目录</span>
                </button>
              </div>
            )}
          </div>

          <div className="menu-sep" role="separator" />

          <button
            type="button"
            role="menuitem"
            className="menu-item"
            onClick={() => run(onOpenShortcuts)}
          >
            <Keyboard size={14} className="menu-ic" />
            <span className="menu-label">快捷键与使用提示</span>
          </button>

          <button
            type="button"
            role="menuitem"
            className="menu-item"
            onClick={() => run(onOpenDocs)}
          >
            <BookOpen size={14} className="menu-ic" />
            <span className="menu-label">项目文档 (GitHub)</span>
          </button>

          <button
            type="button"
            role="menuitem"
            className="menu-item"
            onClick={() => run(onReportIssue)}
          >
            <Bug size={14} className="menu-ic" />
            <span className="menu-label">报告问题…</span>
          </button>

          <button
            type="button"
            role="menuitem"
            className="menu-item"
            onClick={() => run(onOpenLicense)}
          >
            <Scale size={14} className="menu-ic" />
            <span className="menu-label">查看许可证</span>
          </button>

          <button
            type="button"
            role="menuitem"
            className="menu-item"
            onClick={() => run(onOpenPrivacy)}
          >
            <ShieldCheck size={14} className="menu-ic" />
            <span className="menu-label">本地隐私说明</span>
          </button>

          <button
            type="button"
            role="menuitem"
            className="menu-item"
            onClick={() => run(onOpenAbout)}
          >
            <Info size={14} className="menu-ic" />
            <span className="menu-label">关于</span>
          </button>

          <div className="menu-sep" role="separator" />

          <button
            type="button"
            role="menuitem"
            className="menu-item danger"
            onClick={() => run(onForceExit)}
          >
            <Power size={14} className="menu-ic" />
            <span className="menu-label">彻底退出程序</span>
          </button>
        </div>
      )}
    </div>
  );
}
