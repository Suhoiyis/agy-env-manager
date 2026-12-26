import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Bug,
  FolderOpen,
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
import type { ConversationSummary, InstanceViewItem } from '../types/models';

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

interface PaletteItem {
  id: string;
  group: '实例' | '会话' | '应用动作';
  label: string;
  hint?: string;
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
  onToggleSidebar,
  onOpenSettings,
  onOpenShortcuts,
  onReportIssue,
  onOpenAbout,
  onForceExit,
}: CommandPaletteProps) {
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
        group: '实例',
        label: item.profile.name,
        hint: item.running ? `运行中 · ${env} · 回车前置窗口` : `未运行 · ${env} · 回车启动`,
        badge: item.running ? '运行中' : '启动',
        icon: item.running ? <Monitor size={14} /> : <Play size={14} />,
        run: () => onFocusOrLaunchInstance(item),
      };
    });

    const convItems: PaletteItem[] = conversations.slice(0, 40).map((c) => ({
      id: `conv:${c.envKey}:${c.id}`,
      group: '会话',
      label: c.title || c.id,
      hint: `${c.envLabel} · ${c.summary || c.updatedAt}`,
      icon: <MessageSquare size={14} />,
      run: () => onOpenConversation(c),
    }));

    const actionItems: PaletteItem[] = [
      {
        id: 'act:new-instance',
        group: '应用动作',
        label: '新建实例',
        hint: '打开创建实例配置向导',
        icon: <Plus size={14} />,
        run: onCreateInstance,
      },
      {
        id: 'act:proc-explorer',
        group: '应用动作',
        label: '进程资源管理器',
        hint: '查看管理器与各实例内存占用',
        icon: <Activity size={14} />,
        run: onOpenProcessExplorer,
      },
      {
        id: 'act:open-config',
        group: '应用动作',
        label: '打开配置目录',
        hint: 'AgyEnvManager app_config.json 所在目录',
        icon: <FolderOpen size={14} />,
        run: () => onOpenDataDir('config'),
      },
      {
        id: 'act:open-library',
        group: '应用动作',
        label: '打开独立资产总库',
        hint: '跨环境 Skills / 插件 / Rules 目录',
        icon: <FolderOpen size={14} />,
        run: () => onOpenDataDir('library'),
      },
      {
        id: 'act:open-profiles',
        group: '应用动作',
        label: '打开 Profiles 根目录',
        hint: '各隔离实例数据目录',
        icon: <FolderOpen size={14} />,
        run: () => onOpenDataDir('profiles'),
      },
      {
        id: 'act:refresh',
        group: '应用动作',
        label: '刷新全部状态',
        shortcut: 'F5',
        icon: <RefreshCw size={14} />,
        run: onRefresh,
      },
      {
        id: 'act:theme',
        group: '应用动作',
        label: '切换外观主题',
        hint: '在跟随系统 / 浅色 / 深色间循环',
        icon: <SunMoon size={14} />,
        run: onCycleTheme,
      },
      {
        id: 'act:sidebar',
        group: '应用动作',
        label: '展开 / 收起侧栏',
        shortcut: 'Ctrl B',
        icon: <PanelLeft size={14} />,
        run: onToggleSidebar,
      },
      {
        id: 'act:settings',
        group: '应用动作',
        label: '打开设置与备份',
        shortcut: 'Ctrl ,',
        icon: <Settings size={14} />,
        run: onOpenSettings,
      },
      {
        id: 'act:shortcuts',
        group: '应用动作',
        label: '快捷键与使用提示',
        icon: <Keyboard size={14} />,
        run: onOpenShortcuts,
      },
      {
        id: 'act:report',
        group: '应用动作',
        label: '报告问题…',
        hint: '前往 GitHub 新建 Issue（自动附带环境摘要）',
        icon: <Bug size={14} />,
        run: onReportIssue,
      },
      {
        id: 'act:about',
        group: '应用动作',
        label: '关于',
        hint: '查看版本、Commit、技术栈与仓库信息',
        icon: <Info size={14} />,
        run: onOpenAbout,
      },
      {
        id: 'act:exit',
        group: '应用动作',
        label: '彻底退出程序',
        hint: '退出管理器并移除托盘图标（不影响运行中实例）',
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
    onToggleSidebar,
    onOpenSettings,
    onOpenShortcuts,
    onReportIssue,
    onOpenAbout,
    onForceExit,
  ]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) {
      // Show instances, core actions, and top 4 recent conversations by default so nothing clips mid-row.
      const insts = allItems.filter((i) => i.group === '实例');
      const acts = allItems.filter((i) => i.group === '应用动作').slice(0, 6);
      const convs = allItems.filter((i) => i.group === '会话').slice(0, 4);
      return [...insts, ...acts, ...convs];
    }
    return allItems.filter((item) => {
      const hay = `${item.group} ${item.label} ${item.hint ?? ''}`.toLowerCase();
      return hay.includes(q);
    });
  }, [allItems, query]);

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
    <div className="palette-backdrop" role="dialog" aria-modal="true" aria-label="命令与快速搜索" onClick={onClose}>
      <div className="palette-panel" onClick={(e) => e.stopPropagation()} onKeyDown={handleKeyDown}>
        <div className="palette-input-row">
          <Search size={15} className="palette-search-ic" />
          <input
            ref={inputRef}
            className="palette-input"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="输入关键词搜索实例、会话或应用动作…"
          />
          <kbd className="menu-kbd">Esc</kbd>
        </div>

        <div className="palette-list" ref={listRef}>
          {grouped.length === 0 ? (
            <div className="empty-state" style={{ padding: '28px 16px' }}>
              未找到匹配「{query}」的实例、会话或动作
            </div>
          ) : (
            grouped.map((section) => (
              <div key={section.group} className="palette-group">
                <div className="palette-group-label">{section.group}</div>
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
