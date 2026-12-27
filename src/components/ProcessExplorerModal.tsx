import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronRight, RefreshCw, Square, X } from 'lucide-react';
import { getProcessExplorer } from '../api/bridge';
import type { ProcessExplorerSnapshot } from '../types/models';
import { EnvBadge } from './EnvBadge';
import { localizeProcessEntryName, localizeProcessRole, useI18n } from '../i18n';

interface ProcessExplorerModalProps {
  onClose: () => void;
  onFocusInstance: (instanceId: string) => Promise<void>;
  onStopInstance: (instanceId: string) => Promise<void>;
  onNotify: (msg: string, kind?: 'info' | 'warn' | 'error') => void;
}

function formatMemory(bytes: number): string {
  const mb = bytes / (1024 * 1024);
  if (mb >= 1024) return `${(mb / 1024).toFixed(2)} GB`;
  return `${mb.toFixed(1)} MB`;
}

export function ProcessExplorerModal({
  onClose,
  onFocusInstance,
  onStopInstance,
  onNotify,
}: ProcessExplorerModalProps) {
  const { t } = useI18n();
  const [data, setData] = useState<ProcessExplorerSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [confirmStopId, setConfirmStopId] = useState<string | null>(null);
  const [stoppingId, setStoppingId] = useState<string | null>(null);
  const inFlightRef = useRef(false);
  const confirmTimerRef = useRef<number | null>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      if (confirmTimerRef.current !== null) {
        window.clearTimeout(confirmTimerRef.current);
      }
    };
  }, [onClose]);

  function handleStopClick(instanceId: string) {
    if (confirmStopId !== instanceId) {
      setConfirmStopId(instanceId);
      if (confirmTimerRef.current !== null) {
        window.clearTimeout(confirmTimerRef.current);
      }
      confirmTimerRef.current = window.setTimeout(() => {
        setConfirmStopId((cur) => (cur === instanceId ? null : cur));
      }, 3000);
      return;
    }
    if (confirmTimerRef.current !== null) {
      window.clearTimeout(confirmTimerRef.current);
      confirmTimerRef.current = null;
    }
    setConfirmStopId(null);
    setStoppingId(instanceId);
    void onStopInstance(instanceId)
      .then(() => load(false))
      .catch((err) => onNotify(err instanceof Error ? err.message : String(err), 'error'))
      .finally(() => setStoppingId((cur) => (cur === instanceId ? null : cur)));
  }

  const load = useCallback(async (isInitial = false) => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    if (isInitial) setLoading(true);
    try {
      const snap = await getProcessExplorer();
      setData(snap);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      inFlightRef.current = false;
      if (isInitial) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(true);
    const timer = window.setInterval(() => {
      void load(false);
    }, 3000);
    return () => {
      window.clearInterval(timer);
    };
  }, [load]);

  const totalProcesses = data?.entries.reduce((acc, e) => acc + e.processCount, 0) ?? 0;
  const instanceCount = data?.entries.filter((e) => e.kind !== 'manager').length ?? 0;

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="proc-modal-title" onClick={onClose}>
      <div className="modal-panel" style={{ width: 'min(720px, 100%)', maxWidth: 'none', maxHeight: '84vh', display: 'flex', flexDirection: 'column' }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h3 id="proc-modal-title">{t('proc.title')}</h3>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <button
              type="button"
              className="icon-btn"
              onClick={() => void load(false)}
              title={t('proc.refreshNow')}
              aria-label={t('proc.refreshNow')}
            >
              <RefreshCw size={14} />
            </button>
            <button type="button" className="icon-btn" onClick={onClose} aria-label={t('common.close')}>
              <X size={15} />
            </button>
          </div>
        </div>

        <div className="proc-stats">
          <div className="proc-stat">
            <span>{t('proc.totalMemory')}</span>
            <strong className="tabular">{data ? formatMemory(data.totalMemoryBytes) : '—'}</strong>
          </div>
          <div className="proc-stat">
            <span>{t('proc.runningInstances')}</span>
            <strong className="tabular">{data ? instanceCount : '—'}</strong>
          </div>
          <div className="proc-stat">
            <span>{t('proc.totalProcesses')}</span>
            <strong className="tabular">{data ? totalProcesses : '—'}</strong>
          </div>
          <div className="proc-stat-meta">
            {data ? t('proc.updatedMeta', { time: data.collectedAt }) : t('proc.sampling')}
          </div>
        </div>

        <div className="modal-body" style={{ overflowY: 'auto', flex: 1, minHeight: 160 }}>
          {loading && !data ? (
            <div className="empty-state">{t('proc.loading')}</div>
          ) : error && !data ? (
            <div className="empty-state" style={{ color: 'var(--red)' }}>{error}</div>
          ) : (
            <div className="list">
              {(data?.entries ?? []).map((entry) => {
                const isOpen = Boolean(expanded[entry.id]);
                return (
                  <div key={entry.id} className="list-item">
                    <div
                      className="proc-row"
                      onClick={() => setExpanded((prev) => ({ ...prev, [entry.id]: !prev[entry.id] }))}
                    >
                      <span className={`group-chev ${isOpen ? 'open' : ''}`}>
                        <ChevronRight size={13} />
                      </span>
                      <div className="proc-who">
                        <div className="proc-name-line">
                          <span className="proc-name">{localizeProcessEntryName(entry, t)}</span>
                          {entry.kind === 'manager' ? (
                            <span className="sync-pill primary-tag">{t('proc.managerBadge')}</span>
                          ) : (
                            <EnvBadge distro={entry.distro} />
                          )}
                        </div>
                        <div className="proc-meta mono">
                          PID {entry.pid}
                          {entry.cdpPort ? ` · CDP ${entry.cdpPort}` : ''}
                          {` · ${t('proc.processCount', { count: entry.processCount })}`}
                        </div>
                      </div>
                      <div className="proc-mem tabular">{formatMemory(entry.memoryBytes)}</div>
                      {entry.instanceId && (
                        <div className="proc-acts" onClick={(e) => e.stopPropagation()}>
                          <button
                            type="button"
                            className="pill-btn ring sm"
                            onClick={() =>
                              void onFocusInstance(entry.instanceId!).catch((err) =>
                                onNotify(err instanceof Error ? err.message : String(err), 'error'),
                              )
                            }
                          >
                            {t('common.focus')}
                          </button>
                          <button
                            type="button"
                            className="pill-btn danger sm"
                            disabled={stoppingId === entry.instanceId}
                            title={confirmStopId === entry.instanceId ? t('proc.confirmStopTip') : t('proc.stopTip')}
                            onClick={() => handleStopClick(entry.instanceId!)}
                          >
                            <Square size={10} />
                            {stoppingId === entry.instanceId
                              ? t('common.stopping')
                              : confirmStopId === entry.instanceId
                                ? t('proc.confirmStop')
                                : t('common.stop')}
                          </button>
                        </div>
                      )}
                    </div>

                    {isOpen && (
                      <div className="proc-children">
                        {entry.children.map((child) => (
                          <div key={`${entry.id}-${child.pid}`} className="proc-child-row">
                            <span className="mono proc-child-pid">{child.pid}</span>
                            <span className="proc-child-role">{localizeProcessRole(child.role, t)}</span>
                            <span className="mono proc-child-name">{child.name}</span>
                            <span className="tabular proc-child-mem">{formatMemory(child.memoryBytes)}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="modal-footer">
          <button type="button" className="pill-btn" onClick={onClose}>
            {t('common.close')}
          </button>
        </div>
      </div>
    </div>
  );
}
