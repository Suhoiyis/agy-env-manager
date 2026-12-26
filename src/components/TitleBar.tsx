import { useEffect, useState } from 'react';
import { Monitor, Moon, RefreshCw, Search, Sun } from 'lucide-react';
import {
  closeMainWindow,
  isMainWindowMaximized,
  minimizeMainWindow,
  subscribeWindowResized,
  toggleMaximizeMainWindow,
} from '../api/bridge';
import { AppMenu, type AppMenuProps } from './AppMenu';
import { BrandLayersIcon, SidebarToggleIcon } from './NavIcons';
import { SegmentedControl } from './SegmentedControl';
import type { NavTab } from './SpringSidebar';
import type { ThemePref } from './ThemeManager';

interface TitleBarProps extends AppMenuProps {
  tab: NavTab;
  title: string;
  sidebarOpen: boolean;
  onExpandSidebar: () => void;
  onSelectTab: (tab: NavTab) => void;
  isPreviewMode: boolean;
  spinning: boolean;
  onRefresh: () => void;
  theme: ThemePref;
  onCycleTheme: () => void;
}

export function TitleBar({
  tab,
  title,
  sidebarOpen,
  onExpandSidebar,
  onSelectTab,
  isPreviewMode,
  spinning,
  onRefresh,
  theme,
  onCycleTheme,
  ...menuProps
}: TitleBarProps) {
  const [maximized, setMaximized] = useState(false);
  const [focused, setFocused] = useState(() =>
    typeof document !== 'undefined' ? document.hasFocus() : true,
  );

  useEffect(() => {
    let active = true;
    let unsub: (() => void) | undefined;

    const syncMax = () => {
      void isMainWindowMaximized()
        .then((v) => {
          if (active) setMaximized(v);
        })
        .catch(() => {});
    };

    syncMax();
    void subscribeWindowResized(syncMax).then((fn) => {
      unsub = fn;
    });

    const onFocus = () => setFocused(true);
    const onBlur = () => setFocused(false);
    window.addEventListener('focus', onFocus);
    window.addEventListener('blur', onBlur);

    return () => {
      active = false;
      unsub?.();
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('blur', onBlur);
    };
  }, []);

  const ThemeIcon = theme === 'dark' ? Moon : theme === 'light' ? Sun : Monitor;

  return (
    <header
      className={`top-bar ${focused ? '' : 'window-blurred'}`}
      data-tauri-drag-region
    >
      <div className="top-left" data-tauri-drag-region>
        {!sidebarOpen && (
          <>
            <button
              type="button"
              className="icon-btn side-toggle"
              onClick={onExpandSidebar}
              title="展开侧栏 (Ctrl+B)"
              aria-label="展开侧栏"
            >
              <SidebarToggleIcon />
            </button>
            <span className="brand-mark" data-tauri-drag-region>
              <BrandLayersIcon size={17} />
            </span>
          </>
        )}
        <span className="top-crumb" data-tauri-drag-region>
          {title}
        </span>
      </div>

      {sidebarOpen ? (
        <div className="top-center-slot" data-tauri-drag-region>
          <button
            type="button"
            className="cmd-trigger"
            onClick={menuProps.onOpenCommandPalette}
            title="搜索命令、实例或会话 (Ctrl+K)"
            aria-label="搜索命令、实例或会话"
          >
            <Search size={13} />
            <span className="cmd-trigger-text">搜索命令、实例或会话…</span>
            <kbd className="cmd-trigger-kbd">Ctrl K</kbd>
          </button>
        </div>
      ) : (
        <div className="top-center-slot" data-tauri-drag-region>
          <SegmentedControl
            variant="header"
            value={tab}
            onChange={onSelectTab}
            ariaLabel="主导航"
            options={[
              { value: 'instances', label: '实例' },
              { value: 'matrix', label: '资产' },
              { value: 'conversations', label: '会话' },
              { value: 'settings', label: '设置' },
            ]}
          />
        </div>
      )}

      <div className="top-right" data-tauri-drag-region>
        <div className="top-actions">
          {isPreviewMode && <span className="preview-pill">预览数据</span>}
          {!sidebarOpen && (
            <button
              type="button"
              className="icon-btn"
              onClick={menuProps.onOpenCommandPalette}
              title="搜索命令、实例或会话 (Ctrl+K)"
              aria-label="搜索命令、实例或会话"
            >
              <Search size={14} />
            </button>
          )}
          <button
            type="button"
            className={`icon-btn ${spinning ? 'spinning' : ''}`}
            onClick={onRefresh}
            title="重新扫描实例与资产 (F5)"
            aria-label="刷新"
          >
            <RefreshCw size={14} />
          </button>
          <button
            type="button"
            className="icon-btn"
            onClick={onCycleTheme}
            title={`外观：${theme === 'system' ? '跟随系统' : theme === 'dark' ? '深色' : '浅色'}（点击切换）`}
            aria-label="切换主题"
          >
            <ThemeIcon size={14} />
          </button>
          <AppMenu {...menuProps} />
        </div>

        <span className="win-sep" aria-hidden="true" />

        <div className="win-controls" aria-label="窗口控制">
          <button
            type="button"
            className="win-btn"
            onClick={() => void minimizeMainWindow()}
            title="最小化"
            aria-label="最小化"
          >
            <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
              <path d="M0 5h10" stroke="currentColor" strokeWidth="1" />
            </svg>
          </button>
          <button
            type="button"
            className="win-btn"
            onClick={() => void toggleMaximizeMainWindow()}
            title={maximized ? '向下还原' : '最大化'}
            aria-label={maximized ? '向下还原' : '最大化'}
          >
            {maximized ? (
              <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
                <rect x="0.5" y="2.5" width="7" height="7" stroke="currentColor" strokeWidth="1" />
                <path d="M2.5 2.5V0.5H9.5V7.5H7.5" stroke="currentColor" strokeWidth="1" />
              </svg>
            ) : (
              <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
                <rect x="0.5" y="0.5" width="9" height="9" stroke="currentColor" strokeWidth="1" />
              </svg>
            )}
          </button>
          <button
            type="button"
            className="win-btn close"
            onClick={() => void closeMainWindow()}
            title="关闭"
            aria-label="关闭"
          >
            <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
              <path d="M0.5 0.5L9.5 9.5M9.5 0.5L0.5 9.5" stroke="currentColor" strokeWidth="1.05" />
            </svg>
          </button>
        </div>
      </div>
    </header>
  );
}
