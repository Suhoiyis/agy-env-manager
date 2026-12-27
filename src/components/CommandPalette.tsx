import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Bug,
  FolderOpen,
  Globe,
  Info,
  Keyboard,
  MessageSquare,
  Monitor,
  PanelLeft,
  Play,
  Plus,
  Power,
  RefreshCw,
  Search,
  Settings,
  SunMoon,
} from 'lucide-react';
import type { ConversationSummary, InstanceViewItem, LanguagePref } from '../types/models';
import { useI18n } from '../i18n';

export interface CommandPaletteAction {
  id: string;
  label: string;
  hint?: string;
  shortcut?: string;
  keywords?: string;
  icon: React.ReactNode;
  danger?: boolean;
  run: () => void;
}

type PaletteGroup = 'instances' | 'conversations' | 'actions';

interface PaletteItem {
  id: string;
  group: PaletteGroup;
  label: string;
  hint?: string;
  keywords?: string;
  shortcut?: string;
  badge?: string;
  icon: React.ReactNode;
  danger?: boolean;
  run: () => void;
}

interface CommandPaletteProps {
  instances: InstanceViewItem[];
  conversations: ConversationSummary[];
  onClose: () => void;
  onFocusOrLaunchInstance: (item: InstanceViewItem) => void;
  onOpenConversation: (conv: ConversationSummary) => void;
  onCreateInstance: () => void;
  onOpenProcessExplorer: () => void;
  onOpenDataDir: (kind: 'config' | 'library' | 'profiles') => void;
  onRefresh: () => void;
  onCycleTheme: () => void;
  onLanguageChange: (next: LanguagePref) => void;
  onToggleSidebar: () => void;
  onOpenSettings: () => void;
  onOpenShortcuts: () => void;
  onReportIssue: () => void;
  onOpenAbout: () => void;
  onForceExit: () => void;
}

export function CommandPalette({
  instances,
  conversations,
  onClose,
  onFocusOrLaunchInstance,
  onOpenConversation,
  onCreateInstance,
  onOpenProcessExplorer,
  onOpenDataDir,
  onRefresh,
  onCycleTheme,
  onLanguageChange,
  onToggleSidebar,
  onOpenSettings,
  onOpenShortcuts,
  onReportIssue,
  onOpenAbout,
  onForceExit,
}: CommandPaletteProps) {
  const { t } = useI18n();
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const allItems = useMemo<PaletteItem[]>(() => {
    const instItems: PaletteItem[] = instances.map((item) => {
      const env = item.liveDistro || item.profile.preferredDistro || 'Windows';
      return {
        id: `inst:${item.profile.id}`,
        group: 'instances',
        label: item.profile.name,
        hint: item.running
          ? t('palette.inst.runningHint', { env })
          : t('palette.inst.stoppedHint', { env }),
        badge: item.running ? t('palette.inst.runningBadge') : t('palette.inst.launchBadge'),
        icon: item.running ? <Monitor size={14} /> : <Play size={14} />,
        run: () => onFocusOrLaunchInstance(item),
      };
    });

    const convItems: PaletteItem[] = conversations.slice(0, 40).map((c) => ({
      id: `conv:${c.envKey}:${c.id}`,
      group: 'conversations',
      label: c.title || c.id,
      hint: `${c.envLabel} · ${c.summary || c.updatedAt}`,
      icon: <MessageSquare size={14} />,
      run: () => onOpenConversation(c),
    }));

    const actionItems: PaletteItem[] = [
      {
        id: 'act:new-instance',
        group: 'actions',
        label: t('palette.act.newInstance'),
        hint: t('palette.act.newInstanceHint'),
        icon: <Plus size={14} />,
        run: onCreateInstance,
      },
      {
        id: 'act:proc-explorer',
        group: 'actions',
        label: t('palette.act.procExplorer'),
        hint: t('palette.act.procExplorerHint'),
        icon: <Activity size={14} />,
        run: onOpenProcessExplorer,
      },
      {
        id: 'act:open-config',
        group: 'actions',
        label: t('palette.act.openConfig'),
        hint: t('palette.act.openConfigHint'),
        icon: <FolderOpen size={14} />,
        run: () => onOpenDataDir('config'),
      },
      {
        id: 'act:open-library',
        group: 'actions',
        label: t('palette.act.openLibrary'),
        hint: t('palette.act.openLibraryHint'),
        icon: <FolderOpen size={14} />,
        run: () => onOpenDataDir('library'),
      },
      {
        id: 'act:open-profiles',
        group: 'actions',
        label: t('palette.act.openProfiles'),
        hint: t('palette.act.openProfilesHint'),
        icon: <FolderOpen size={14} />,
        run: () => onOpenDataDir('profiles'),
      },
      {
        id: 'act:refresh',
        group: 'actions',
        label: t('palette.act.refresh'),
        shortcut: 'F5',
        icon: <RefreshCw size={14} />,
        run: onRefresh,
      },
      {
        id: 'act:theme',
        group: 'actions',
        label: t('palette.act.theme'),
        hint: t('palette.act.themeHint'),
        icon: <SunMoon size={14} />,
        run: onCycleTheme,
      },
      {
        id: 'act:lang-en',
        group: 'actions',
        label: t('palette.act.langEn'),
        hint: t('palette.act.langEnHint'),
        keywords: 'english en language 英文 英语 语言 locale i18n',
        icon: <Globe size={14} />,
        run: () => onLanguageChange('en-US'),
      },
      {
        id: 'act:lang-zh',
        group: 'actions',
        label: t('palette.act.langZh'),
        hint: t('palette.act.langZhHint'),
        keywords: 'chinese zh 简体中文 中文 语言 language locale i18n',
        icon: <Globe size={14} />,
        run: () => onLanguageChange('zh-CN'),
      },
      {
        id: 'act:lang-system',
        group: 'actions',
        label: t('palette.act.langSystem'),
        hint: t('palette.act.langSystemHint'),
        keywords: 'system auto language 跟随系统 语言 locale i18n',
        icon: <Globe size={14} />,
        run: () => onLanguageChange('system'),
      },
      {
        id: 'act:sidebar',
        group: 'actions',
        label: t('palette.act.sidebar'),
        shortcut: 'Ctrl B',
        icon: <PanelLeft size={14} />,
        run: onToggleSidebar,
      },
      {
        id: 'act:settings',
        group: 'actions',
        label: t('palette.act.settings'),
        shortcut: 'Ctrl ,',
        icon: <Settings size={14} />,
        run: onOpenSettings,
      },
      {
        id: 'act:shortcuts',
        group: 'actions',
        label: t('palette.act.shortcuts'),
        icon: <Keyboard size={14} />,
        run: onOpenShortcuts,
      },
      {
        id: 'act:report',
        group: 'actions',
        label: t('palette.act.report'),
        hint: t('palette.act.reportHint'),
        icon: <Bug size={14} />,
        run: onReportIssue,
      },
      {
        id: 'act:about',
        group: 'actions',
        label: t('palette.act.about'),
        hint: t('palette.act.aboutHint'),
        icon: <Info size={14} />,
        run: onOpenAbout,
      },
      {
        id: 'act:exit',
        group: 'actions',
        label: t('palette.act.exit'),
        hint: t('palette.act.exitHint'),
        icon: <Power size={14} />,
        danger: true,
        run: onForceExit,
      },
    ];

    return [...instItems, ...actionItems, ...convItems];
  }, [
    instances,
    conversations,
    onFocusOrLaunchInstance,
    onOpenConversation,
    onCreateInstance,
    onOpenProcessExplorer,
    onOpenDataDir,
    onRefresh,
    onCycleTheme,
    onLanguageChange,
    onToggleSidebar,
    onOpenSettings,
    onOpenShortcuts,
    onReportIssue,
    onOpenAbout,
    onForceExit,
    t,
  ]);

  const groupLabel = (group: PaletteGroup) =>
    group === 'instances'
      ? t('palette.group.instances')
      : group === 'conversations'
        ? t('palette.group.conversations')
        : t('palette.group.actions');

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) {
      // Show instances, core actions, and top 4 recent conversations by default so nothing clips mid-row.
      const insts = allItems.filter((i) => i.group === 'instances');
      const acts = allItems.filter((i) => i.group === 'actions').slice(0, 6);
      const convs = allItems.filter((i) => i.group === 'conversations').slice(0, 4);
      return [...insts, ...acts, ...convs];
    }
    return allItems.filter((item) => {
      const hay = `${groupLabel(item.group)} ${item.label} ${item.hint ?? ''} ${item.keywords ?? ''}`.toLowerCase();
      return hay.includes(q);
    });
  }, [allItems, query, t]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLButtonElement>(`[data-idx="${activeIndex}"]`);
    el?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex]);

  function executeItem(item?: PaletteItem) {
    if (!item) return;
    onClose();
    item.run();
  }

  function handleKeyDown(e: React.KeyboardEvent) {
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((i) => (filtered.length ? (i + 1) % filtered.length : 0));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((i) => (filtered.length ? (i - 1 + filtered.length) % filtered.length : 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      executeItem(filtered[activeIndex]);
    }
  }

  const grouped: { group: PaletteItem['group']; items: { item: PaletteItem; index: number }[] }[] = [];
  filtered.forEach((item, index) => {
    let bucket = grouped.find((g) => g.group === item.group);
    if (!bucket) {
      bucket = { group: item.group, items: [] };
      grouped.push(bucket);
    }
    bucket.items.push({ item, index });
  });

  return (
    <div className="palette-backdrop" role="dialog" aria-modal="true" aria-label={t('palette.aria')} onClick={onClose}>
      <div className="palette-panel" onClick={(e) => e.stopPropagation()} onKeyDown={handleKeyDown}>
        <div className="palette-input-row">
          <Search size={15} className="palette-search-ic" />
          <input
            ref={inputRef}
            className="palette-input"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('palette.placeholder')}
          />
          <kbd className="menu-kbd">Esc</kbd>
        </div>

        <div className="palette-list" ref={listRef}>
          {grouped.length === 0 ? (
            <div className="empty-state" style={{ padding: '28px 16px' }}>
              {t('palette.empty', { query })}
            </div>
          ) : (
            grouped.map((section) => (
              <div key={section.group} className="palette-group">
                <div className="palette-group-label">{groupLabel(section.group)}</div>
                {section.items.map(({ item, index }) => (
                  <button
                    key={item.id}
                    type="button"
                    data-idx={index}
                    className={`palette-item ${index === activeIndex ? 'active' : ''} ${item.danger ? 'danger' : ''}`}
                    onMouseEnter={() => setActiveIndex(index)}
                    onClick={() => executeItem(item)}
                  >
                    <span className="palette-item-ic">{item.icon}</span>
                    <span className="palette-item-body">
                      <span className="palette-item-label">{item.label}</span>
                      {item.hint && <span className="palette-item-hint">{item.hint}</span>}
                    </span>
                    {item.badge && <span className="palette-badge">{item.badge}</span>}
                    {item.shortcut && <kbd className="menu-kbd">{item.shortcut}</kbd>}
                  </button>
                ))}
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
