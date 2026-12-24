import { useEffect, useState } from 'react';
import { Copy, Download, FolderOpen, RefreshCw, Search } from 'lucide-react';
import type {
  ConversationDetail,
  ConversationSummary,
  EnvTarget,
} from '../types/models';
import { EnvBadge } from '../components/EnvBadge';
import { pickSaveFile } from '../api/bridge';

interface ConversationsViewProps {
  environments: EnvTarget[];
  conversations: ConversationSummary[];
  selectedDetail: ConversationDetail | null;
  envFilter: string;
  query: string;
  onEnvFilterChange: (envKey: string) => void;
  onQueryChange: (q: string) => void;
  onSelect: (summary: ConversationSummary) => Promise<void>;
  onRefresh: () => Promise<void>;
  onCopyId: (id: string) => Promise<void>;
  onOpenFolder: (path: string) => Promise<void>;
  onExportMd: (envKey: string, conversationId: string, targetPath: string) => Promise<void>;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatTime(iso: string): string {
  if (!iso) return '';
  return iso.replace('T', ' ').slice(0, 16);
}

export function ConversationsView({
  environments,
  conversations,
  selectedDetail,
  envFilter,
  query,
  onEnvFilterChange,
  onQueryChange,
  onSelect,
  onRefresh,
  onCopyId,
  onOpenFolder,
  onExportMd,
}: ConversationsViewProps) {
  const [detailTab, setDetailTab] = useState<'messages' | 'artifacts'>('messages');

  useEffect(() => {
    setDetailTab('messages');
  }, [selectedDetail?.summary.id]);

  async function handleExport() {
    if (!selectedDetail) return;
    const safeName = `${selectedDetail.summary.id.slice(0, 8)}.md`;
    const target = await pickSaveFile(safeName, 'md', 'Markdown 文档');
    if (target) {
      await onExportMd(selectedDetail.summary.envKey, selectedDetail.summary.id, target);
    }
  }

  return (
    <>
      <div className="view-header">
        <div>
          <h1 className="view-title">会话中心（只读）</h1>
          <p className="view-desc">通过临时快照安全读取各环境历史记录，绝不改写 Antigravity 数据库。</p>
        </div>
        <div className="view-actions">
          <button type="button" className="btn" onClick={onRefresh}>
            <RefreshCw size={14} /> 刷新索引
          </button>
        </div>
      </div>

      <div className="conv-layout">
        <div className="conv-list-pane">
          <div className="conv-filters">
            <div className="search-box" style={{ width: '100%' }}>
              <Search size={14} />
              <input
                className="input"
                style={{ width: '100%' }}
                placeholder="搜索标题、摘要或 ID"
                value={query}
                onChange={(e) => onQueryChange(e.target.value)}
              />
            </div>
            <div className="pill-row">
              <button
                type="button"
                className={`filter-pill ${envFilter === 'all' ? 'active' : ''}`}
                onClick={() => onEnvFilterChange('all')}
              >
                全部环境
              </button>
              {environments.map((env) => (
                <button
                  key={env.key}
                  type="button"
                  className={`filter-pill ${envFilter === env.key ? 'active' : ''}`}
                  onClick={() => onEnvFilterChange(env.key)}
                >
                  {env.label}
                </button>
              ))}
            </div>
          </div>

          <div className="conv-items">
            {conversations.length === 0 ? (
              <div className="empty-state">当前筛选条件下没有会话记录。</div>
            ) : (
              conversations.map((item) => {
                const active = selectedDetail?.summary.id === item.id && selectedDetail?.summary.envKey === item.envKey;
                return (
                  <button
                    key={`${item.envKey}:${item.id}`}
                    type="button"
                    className={`conv-item ${active ? 'active' : ''}`}
                    onClick={() => onSelect(item)}
                  >
                    <div className="conv-item-title">{item.title || item.id}</div>
                    <div className="conv-item-summary">{item.summary || '暂无摘要'}</div>
                    <div className="conv-item-meta">
                      <EnvBadge distro={item.envKey === 'windows' ? '' : item.envLabel} />
                      <span>{formatTime(item.updatedAt)}</span>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>

        <div className="conv-detail-pane">
          {!selectedDetail ? (
            <div className="empty-state" style={{ marginTop: 60 }}>
              从左侧选择一条会话以只读预览对话记录与产物。
            </div>
          ) : (
            <>
              <div className="conv-detail-head">
                <div style={{ minWidth: 0 }}>
                  <h2 style={{ margin: 0, fontSize: 15, fontWeight: 600 }}>
                    {selectedDetail.summary.title}
                  </h2>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 6, flexWrap: 'wrap' }}>
                    <EnvBadge
                      distro={selectedDetail.summary.envKey === 'windows' ? '' : selectedDetail.summary.envLabel}
                    />
                    <span className="mono hint-text">{selectedDetail.summary.id}</span>
                    <span className="hint-text">{formatBytes(selectedDetail.summary.sizeBytes)}</span>
                    {selectedDetail.summary.source === 'brain-fallback' && (
                      <span className="badge badge-warn">目录扫描兜底</span>
                    )}
                  </div>
                </div>
                <div className="view-actions">
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => onCopyId(selectedDetail.summary.id)}
                  >
                    <Copy size={13} /> 复制 ID
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => onOpenFolder(selectedDetail.summary.brainDir)}
                  >
                    <FolderOpen size={13} /> 打开目录
                  </button>
                  <button type="button" className="btn btn-sm" onClick={handleExport}>
                    <Download size={13} /> 导出 Markdown
                  </button>
                </div>
              </div>

              <div style={{ padding: '10px 20px 0', borderBottom: '1px solid var(--border-hairline)' }}>
                <div className="segmented" style={{ marginBottom: 10 }}>
                  <button
                    type="button"
                    className={detailTab === 'messages' ? 'active' : ''}
                    onClick={() => setDetailTab('messages')}
                  >
                    对话记录 ({selectedDetail.messages.length})
                  </button>
                  <button
                    type="button"
                    className={detailTab === 'artifacts' ? 'active' : ''}
                    onClick={() => setDetailTab('artifacts')}
                  >
                    产物文件 ({selectedDetail.artifacts.length})
                  </button>
                </div>
              </div>

              <div className="conv-detail-scroll">
                {detailTab === 'messages' ? (
                  selectedDetail.messages.length === 0 ? (
                    <div className="empty-state">未读取到 transcript.jsonl 对话内容。</div>
                  ) : (
                    selectedDetail.messages.map((msg) => (
                      <div className="message-block" key={msg.index}>
                        <div className="message-head">
                          <strong>{msg.role}</strong>
                          <span>{formatTime(msg.timestamp)}</span>
                        </div>
                        <div className="message-body">
                          {msg.content}
                          {msg.truncated && (
                            <div className="hint-text" style={{ marginTop: 6 }}>
                              内容过长，已截断预览；可打开原目录查看完整记录。
                            </div>
                          )}
                        </div>
                      </div>
                    ))
                  )
                ) : selectedDetail.artifacts.length === 0 ? (
                  <div className="empty-state">该会话暂无 Markdown 产物文件。</div>
                ) : (
                  selectedDetail.artifacts.map((art) => (
                    <div className="artifact-card" key={art.path}>
                      <div className="artifact-head">
                        <strong className="mono">{art.name}</strong>
                        <span className="hint-text">{formatBytes(art.sizeBytes)}</span>
                      </div>
                      <pre className="artifact-pre">{art.preview}</pre>
                    </div>
                  ))
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </>
  );
}
