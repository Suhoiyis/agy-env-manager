import { memo, useEffect, useMemo, useState } from 'react';
import { ChevronRight, Copy, Download, FolderOpen, Search, X } from 'lucide-react';
import type { ConversationDetail, ConversationSummary } from '../types/models';
import { pickSaveFile } from '../api/bridge';
import { EnvBadge } from '../components/EnvBadge';
import { SegmentedControl } from '../components/SegmentedControl';
import { useI18n } from '../i18n';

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

export const ConversationsView = memo(function ConversationsView({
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
  const { t } = useI18n();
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
      { value: 'all', label: t('common.all'), count: total },
      ...source.map((item) => ({ value: item.key, label: item.label, count: item.count })),
    ];
  }, [envTabs, grouped, t]);

  async function handleExport() {
    if (!selectedDetail) return;
    const target = await pickSaveFile(
      `${selectedDetail.summary.id.slice(0, 8)}.md`,
      'md',
      t('conv.exportFilterName'),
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
            ariaLabel={t('conv.filterAria')}
          />
        </div>
        <div className="view-bar-right">
          <div className="pm-find">
            <Search size={13} />
            <input
              type="search"
              placeholder={t('conv.searchPlaceholder')}
              value={query}
              onChange={(e) => onQueryChange(e.target.value)}
            />
          </div>
        </div>
      </div>

      <div className="section-head">
        <h2>{t('conv.sectionTitle')}</h2>
        <span className="note">{conversations.length}</span>
      </div>

      <div className={`conv-split ${selectedDetail ? 'has-detail' : ''}`}>
        <div className="list">
          {grouped.length === 0 ? (
            <div className="empty-state">{t('conv.empty')}</div>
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
                              <span className="conv-row-sub">{item.summary || t('conv.noSummary')}</span>
                            </div>
                            <div className="conv-row-meta">
                              <span>{formatShortTime(item.updatedAt)}</span>
                              <span>{t('conv.msgCount', { count: item.messageCount })}</span>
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
          <section className="conv-sheet" aria-label={t('conv.detailAria')}>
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
                      <span className="origin-chip external">{t('conv.fallbackChip')}</span>
                    )}
                  </div>
                </div>
                <button
                  type="button"
                  className="icon-btn"
                  onClick={onClearSelection}
                  title={t('conv.closePreview')}
                  aria-label={t('conv.closePreview')}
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
                    { value: 'messages', label: t('conv.tabMessages'), count: selectedDetail.messages.length },
                    { value: 'artifacts', label: t('conv.tabArtifacts'), count: selectedDetail.artifacts.length },
                  ]}
                />
                <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                  <button
                    type="button"
                    className="text-btn"
                    onClick={() => void onCopyId(selectedDetail.summary.id)}
                  >
                    <Copy size={13} /> {t('conv.btnId')}
                  </button>
                  <button
                    type="button"
                    className="text-btn"
                    onClick={() => void onOpenFolder(selectedDetail.summary.brainDir)}
                  >
                    <FolderOpen size={13} /> {t('conv.btnDir')}
                  </button>
                  <button type="button" className="text-btn" onClick={() => void handleExport()}>
                    <Download size={13} /> {t('conv.btnExport')}
                  </button>
                </div>
              </div>
            </div>

            <div className="conv-sheet-body">
              {detailTab === 'messages' ? (
                selectedDetail.messages.length === 0 ? (
                  <div className="empty-state">{t('conv.emptyMessages')}</div>
                ) : (
                  selectedDetail.messages.map((msg) => (
                    <div
                      className={`talk-turn ${msg.role === 'user' ? 'user' : 'assistant'}`}
                      key={msg.index}
                    >
                      <div className="talk-meta">
                        <span>{msg.role === 'user' ? t('conv.roleUser') : msg.role}</span>
                        <span>{formatShortTime(msg.timestamp)}</span>
                      </div>
                      <div className="talk-bubble">
                        {msg.content}
                        {msg.truncated && (
                          <div className="hint-line" style={{ marginTop: 6 }}>
                            {t('conv.truncated')}
                          </div>
                        )}
                      </div>
                    </div>
                  ))
                )
              ) : selectedDetail.artifacts.length === 0 ? (
                <div className="empty-state">{t('conv.emptyArtifacts')}</div>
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
});
