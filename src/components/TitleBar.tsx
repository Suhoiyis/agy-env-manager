import { memo, useEffect, useMemo, useState } from 'react';
import { Monitor, Moon, RefreshCw, Search, Sun } from 'lucide-react';
import {
  closeMainWindow,
  isMainWindowMaximized,
  minimizeMainWindow,
  subscribeWindowResized,
  toggleMaximizeMainWindow,
} from '../api/bridge';
import { AppMenu, type AppMenuProps } from './AppMenu';
import {
  BrandLayersIcon,
  ConversationsNavIcon,
  InstancesNavIcon,
  MatrixNavIcon,
  SettingsNavIcon,
  SidebarToggleIcon,
} from './NavIcons';
import { SegmentedControl } from './SegmentedControl';
import type { NavTab } from './SpringSidebar';
import type { ThemePref } from './ThemeManager';
import { useI18n } from '../i18n';

interface TitleBarProps extends AppMenuProps {
  tab: NavTab;
  title: string;
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  onSelectTab: (tab: NavTab) => void;
  isPreviewMode: boolean;
  spinning: boolean;
  onRefresh: () => void;
  theme: ThemePref;
  onCycleTheme: () => void;
}

export const TitleBar = memo(function TitleBar({
  tab,
  title,
  sidebarOpen,
  onToggleSidebar,
  onSelectTab,
  isPreviewMode,
  spinning,
  onRefresh,
  theme,
  onCycleTheme,
  ...menuProps
}: TitleBarProps) {
  const { t } = useI18n();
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

  const headerNavOptions = useMemo(
    () => [
      { value: 'instances' as NavTab, label: t('nav.instances'), flightKey: 'instances', icon: <InstancesNavIcon size={14} /> },
      { value: 'matrix' as NavTab, label: t('nav.assets'), flightKey: 'matrix', icon: <MatrixNavIcon size={14} /> },
      { value: 'conversations' as NavTab, label: t('nav.conversations'), flightKey: 'conversations', icon: <ConversationsNavIcon size={14} /> },
      { value: 'settings' as NavTab, label: t('nav.settings'), flightKey: 'settings', icon: <SettingsNavIcon size={14} /> },
    ],
    [t],
  );

  const ThemeIcon = theme === 'dark' ? Moon : theme === 'light' ? Sun : Monitor;
  const themeLabel =
    theme === 'system'
      ? t('theme.system')
      : theme === 'dark'
        ? t('theme.dark')
        : t('theme.light');

  return (
    <header
      className={`top-bar ${sidebarOpen ? '' : 'sidebar-collapsed'} ${focused ? '' : 'window-blurred'}`}
      data-tauri-drag-region
    >
      <div className="top-left" data-tauri-drag-region>
        <button
          type="button"
          className={`icon-btn side-toggle ${sidebarOpen ? 'on' : ''}`}
          onClick={onToggleSidebar}
          title={sidebarOpen ? t('nav.collapseSidebar') : t('nav.expandSidebarTip')}
          aria-label={sidebarOpen ? t('nav.collapseSidebar') : t('nav.expandSidebar')}
        >
          <SidebarToggleIcon />
        </button>
        <span className="brand-mark" data-tauri-drag-region>
          <BrandLayersIcon size={17} />
        </span>
        {sidebarOpen ? (
          <span className="brand-title" data-tauri-drag-region title={title}>
            {t('app.brandShort')}
          </span>
        ) : (
          <SegmentedControl
            variant="header"
            value={tab}
            onChange={onSelectTab}
            ariaLabel={t('nav.primaryAria')}
            options={headerNavOptions}
          />
        )}
      </div>

      <div className="top-center-slot" data-tauri-drag-region>
        <button
          type="button"
          className="cmd-trigger"
          onClick={menuProps.onOpenCommandPalette}
          title={t('titlebar.searchTip')}
          aria-label={t('titlebar.searchAria')}
        >
          <Search size={13} />
          <span className="cmd-trigger-text">{t('titlebar.searchPlaceholder')}</span>
          <kbd className="cmd-trigger-kbd">Ctrl K</kbd>
        </button>
      </div>

      <div className="top-right" data-tauri-drag-region>
        <div className="top-actions">
          {isPreviewMode && <span className="preview-pill">{t('titlebar.previewPill')}</span>}
          <button
            type="button"
            className={`icon-btn ${spinning ? 'spinning' : ''}`}
            onClick={onRefresh}
            title={t('titlebar.refreshTip')}
            aria-label={t('common.refresh')}
          >
            <RefreshCw size={14} />
          </button>
          <button
            type="button"
            className="icon-btn"
            onClick={onCycleTheme}
            title={t('titlebar.themeTip', { theme: themeLabel })}
            aria-label={t('titlebar.themeAria')}
          >
            <ThemeIcon size={14} />
          </button>
          <AppMenu {...menuProps} />
        </div>

        <span className="win-sep" aria-hidden="true" />

        <div className="win-controls" aria-label={t('titlebar.winControlsAria')}>
          <button
            type="button"
            className="win-btn"
            onClick={() => void minimizeMainWindow()}
            title={t('titlebar.minimize')}
            aria-label={t('titlebar.minimize')}
          >
            <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
              <path d="M0 5h10" stroke="currentColor" strokeWidth="1" />
            </svg>
          </button>
          <button
            type="button"
            className="win-btn"
            onClick={() => void toggleMaximizeMainWindow()}
            title={maximized ? t('titlebar.restore') : t('titlebar.maximize')}
            aria-label={maximized ? t('titlebar.restore') : t('titlebar.maximize')}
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
            title={t('titlebar.close')}
            aria-label={t('titlebar.close')}
          >
            <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
              <path d="M0.5 0.5L9.5 9.5M9.5 0.5L0.5 9.5" stroke="currentColor" strokeWidth="1.05" />
            </svg>
          </button>
        </div>
      </div>
    </header>
  );
});
