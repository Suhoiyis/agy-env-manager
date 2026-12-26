import { useEffect, useMemo, useState } from 'react';
import { ChevronRight, Copy, Download, FolderOpen, Search, X } from 'lucide-react';
import type { ConversationDetail, ConversationSummary } from '../types/models';
import { pickSaveFile } from '../api/bridge';
import { EnvBadge } from '../components/EnvBadge';
import { SegmentedControl } from '../components/SegmentedControl';

export interface ConversationEnvTab {
  key: string;
  label: string;
  count: number;
}

interface ConversationsViewProps {
  envTabs: ConversationEnvTab[];
  conversations: ConversationSummary[];
  selectedDetail: ConversationDetail | null;
  envFilter: string;
  query: string;
  onEnvFilterChange: (envKey: string) => void;
  onQueryChange: (q: string) => void;
  onSelect: (summary: ConversationSummary) => Promise<void>;
  onClearSelection: () => void;
  onCopyId: (id: string) => Promise<void>;
  onOpenFolder: (path: string) => Promise<void>;
  onExportMd: (envKey: string, conversationId: string, targetPath: string) => Promise<void>;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatShortTime(iso: string): string {
  if (!iso) return '';
  return iso.replace('T', ' ').slice(5, 16);
}

export function ConversationsView({
  envTabs,
  conversations,
  selectedDetail,
  envFilter,
  query,
  onEnvFilterChange,
  onQueryChange,
  onSelect,
  onClearSelection,
  onCopyId,
  onOpenFolder,
  onExportMd,
}: ConversationsViewProps) {
  const [detailTab, setDetailTab] = useState<'messages' | 'artifacts'>('messages');
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [stuck, setStuck] = useState(false);

  useEffect(() => {
    setDetailTab('messages');
  }, [selectedDetail?.summary.id]);

  const grouped = useMemo(() => {
    const map = new Map<string, { envKey: string; envLabel: string; items: ConversationSummary[] }>();
    for (const c of conversations) {
      let g = map.get(c.envKey);
      if (!g) {
        g = { envKey: c.envKey, envLabel: c.envLabel, items: [] };
        map.set(c.envKey, g);
      }
      g.items.push(c);
    }
    return Array.from(map.values());
  }, [conversations]);

  const envOptions = useMemo(() => {
    const source =
      envTabs.length > 0
        ? envTabs
        : grouped.map((g) => ({ key: g.envKey, label: g.envLabel, count: g.items.length }));
    const total = source.reduce((acc, item) => acc + item.count, 0);
    return [
      { value: 'all', label: '全部', count: total },
      ...source.map((item) => ({ value: item.key, label: item.label, count: item.count })),
    ];
  }, [envTabs, grouped]);

  async function handleExport() {
    if (!selectedDetail) return;
    const target = await pickSaveFile(
      `${selectedDetail.summary.id.slice(0, 8)}.md`,
      'md',
      'Markdown 文档',
    );
    if (target) {
      await onExportMd(selectedDetail.summary.envKey, selectedDetail.summary.id, target);
    }
  }

  return (
    <main className="view" onScroll={(e) => setStuck(e.currentTarget.scrollTop > 4)}>
      <div className={`view-bar ${stuck ? 'stuck' : ''}`}>
        <div className="view-bar-left">
          <SegmentedControl
            value={envFilter}
            onChange={onEnvFilterChange}
            options={envOptions}
            ariaLabel="按环境筛选会话"
          />
        </div>
        <div className="view-bar-right">
          <div className="pm-find">
            <Search size={13} />
            <input
              type="search"
              placeholder="搜索标题、摘要或 ID"
              value={query}
              onChange={(e) => onQueryChange(e.target.value)}
            />
          </div>
        </div>
      </div>

      <div className="section-head">
        <h2>跨环境会话（只读快照）</h2>
        <span className="note">{conversations.length}</span>
      </div>

      <div className={`conv-split ${selectedDetail ? 'has-detail' : ''}`}>
        <div className="list">
          {grouped.length === 0 ? (
            <div className="empty-state">当前筛选条件下没有会话记录。</div>
          ) : (
            grouped.map((group) => {
              const isOpen = !collapsed[group.envKey];
              return (
                <div className="list-item" key={group.envKey}>
                  <button
                    type="button"
                    className="group-header"
                    onClick={() =>
                      setCollapsed((prev) => ({ ...prev, [group.envKey]: !prev[group.envKey] }))
                    }
                  >
                    <span className="group-header-left">
                      <span className={`group-chev ${isOpen ? 'open' : ''}`}>
                        <ChevronRight size={14} />
                      </span>
                      <EnvBadge distro={group.envKey === 'windows' ? '' : group.envLabel} />
                    </span>
                    <span className="hint-line tabular">{group.items.length}</span>
                  </button>

                  {isOpen && (
                    <div>
                      {group.items.map((item) => {
                        const active =
                          selectedDetail?.summary.id === item.id &&
                          selectedDetail?.summary.envKey === item.envKey;
                        return (
                          <button
                            key={`${item.envKey}:${item.id}`}
                            type="button"
                            className={`conv-row ${active ? 'active' : ''}`}
                            onClick={() => void onSelect(item)}
                          >
                            <div className="conv-row-body">
                              <span className="conv-row-title">{item.title || item.id}</span>
                              <span className="conv-row-sub">{item.summary || '暂无摘要'}</span>
                            </div>
                            <div className="conv-row-meta">
                              <span>{formatShortTime(item.updatedAt)}</span>
                              <span>{item.messageCount} 条</span>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>

        {selectedDetail && (
          <section className="conv-sheet" aria-label="会话详情">
            <div className="conv-sheet-head">
              <div className="conv-sheet-top">
                <div style={{ minWidth: 0 }}>
                  <div className="conv-sheet-title">{selectedDetail.summary.title}</div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 6, flexWrap: 'wrap' }}>
                    <EnvBadge
                      distro={selectedDetail.summary.envKey === 'windows' ? '' : selectedDetail.summary.envLabel}
                    />
                    <span className="mono hint-line">{selectedDetail.summary.id.slice(0, 12)}</span>
                    <span className="hint-line tabular">
                      {formatBytes(selectedDetail.summary.sizeBytes)}
                    </span>
                    {selectedDetail.summary.source === 'brain-fallback' && (
                      <span className="origin-chip external">目录兜底</span>
                    )}
                  </div>
                </div>
                <button
                  type="button"
                  className="icon-btn"
                  onClick={onClearSelection}
                  title="关闭预览"
                  aria-label="关闭预览"
                >
                  <X size={15} />
                </button>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                <SegmentedControl
                  variant="compact"
                  value={detailTab}
                  onChange={setDetailTab}
                  options={[
                    { value: 'messages', label: '对话记录', count: selectedDetail.messages.length },
                    { value: 'artifacts', label: '产物', count: selectedDetail.artifacts.length },
                  ]}
                />
                <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                  <button
                    type="button"
                    className="text-btn"
                    onClick={() => void onCopyId(selectedDetail.summary.id)}
                  >
                    <Copy size={13} /> ID
                  </button>
                  <button
                    type="button"
                    className="text-btn"
                    onClick={() => void onOpenFolder(selectedDetail.summary.brainDir)}
                  >
                    <FolderOpen size={13} /> 目录
                  </button>
                  <button type="button" className="text-btn" onClick={() => void handleExport()}>
                    <Download size={13} /> 导出
                  </button>
                </div>
              </div>
            </div>

            <div className="conv-sheet-body">
              {detailTab === 'messages' ? (
                selectedDetail.messages.length === 0 ? (
                  <div className="empty-state">未读取到 transcript.jsonl 对话记录。</div>
                ) : (
                  selectedDetail.messages.map((msg) => (
                    <div
                      className={`talk-turn ${msg.role === 'user' ? 'user' : 'assistant'}`}
                      key={msg.index}
                    >
                      <div className="talk-meta">
                        <span>{msg.role === 'user' ? '你' : msg.role}</span>
                        <span>{formatShortTime(msg.timestamp)}</span>
                      </div>
                      <div className="talk-bubble">
                        {msg.content}
                        {msg.truncated && (
                          <div className="hint-line" style={{ marginTop: 6 }}>
                            内容过长已截断，可打开原目录查看完整记录。
                          </div>
                        )}
                      </div>
                    </div>
                  ))
                )
              ) : selectedDetail.artifacts.length === 0 ? (
                <div className="empty-state">该会话暂无 Markdown 产物。</div>
              ) : (
                selectedDetail.artifacts.map((art) => (
                  <div className="artifact-item" key={art.path}>
                    <div className="artifact-head">
                      <span className="mono" style={{ fontWeight: 550 }}>{art.name}</span>
                      <span className="hint-line tabular">{formatBytes(art.sizeBytes)}</span>
                    </div>
                    <pre className="artifact-pre">{art.preview}</pre>
                  </div>
                ))
              )}
            </div>
          </section>
        )}
      </div>
    </main>
  );
}
