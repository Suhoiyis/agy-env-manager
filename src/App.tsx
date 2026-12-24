import { useCallback, useEffect, useState } from 'react';
import {
  Blocks,
  Layers,
  LogOut,
  MessageSquareText,
  Settings,
  TerminalSquare,
} from 'lucide-react';
import {
  adoptInstance,
  deleteInstance,
  exitManager,
  exportConfigBundle,
  exportConversationMarkdown,
  getAssetsMatrix,
  getBootstrapState,
  getConversationDetail,
  importConfigBundle,
  ingestAssetToLibrary,
  launchInstance,
  listConversations,
  openPathInExplorer,
  refreshInstances,
  saveInstance,
  stopInstance,
  subscribeEnvSwitched,
  subscribeInstancesUpdated,
  syncInstanceEnv,
  toggleAssetEnv,
  updateSettings,
} from './api/bridge';
import type {
  AppConfig,
  AppSettingsPatch,
  AssetsMatrix,
  ConversationDetail,
  ConversationSummary,
  InstanceProfile,
  InstancesSnapshot,
  RunningInstance,
  ToggleAssetRequest,
} from './types/models';
import { InstancesView } from './views/InstancesView';
import { MatrixView } from './views/MatrixView';
import { ConversationsView } from './views/ConversationsView';
import { SettingsView } from './views/SettingsView';

type TabKey = 'instances' | 'matrix' | 'conversations' | 'settings';

interface Toast {
  id: number;
  kind: 'info' | 'warn' | 'error';
  message: string;
}

export function App() {
  const [tab, setTab] = useState<TabKey>('instances');
  const [loading, setLoading] = useState(true);
  const [isPreviewMode, setIsPreviewMode] = useState(false);
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [snapshot, setSnapshot] = useState<InstancesSnapshot | null>(null);
  const [matrix, setMatrix] = useState<AssetsMatrix | null>(null);
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [selectedDetail, setSelectedDetail] = useState<ConversationDetail | null>(null);
  const [envFilter, setEnvFilter] = useState('all');
  const [convQuery, setConvQuery] = useState('');
  const [toasts, setToasts] = useState<Toast[]>([]);

  const pushToast = useCallback((message: string, kind: Toast['kind'] = 'info') => {
    const id = Date.now() + Math.floor(Math.random() * 1000);
    setToasts((prev) => [...prev.slice(-3), { id, kind, message }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4200);
  }, []);

  const loadConversations = useCallback(
    async (env = envFilter, q = convQuery) => {
      try {
        const items = await listConversations(env, q);
        setConversations(items);
      } catch (err) {
        pushToast(`加载会话失败：${err instanceof Error ? err.message : String(err)}`, 'error');
      }
    },
    [envFilter, convQuery, pushToast],
  );

  const loadMatrix = useCallback(async () => {
    try {
      const m = await getAssetsMatrix();
      setMatrix(m);
    } catch (err) {
      pushToast(`扫描插件与 Skills 失败：${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  }, [pushToast]);

  useEffect(() => {
    let active = true;
    let unsubInst: (() => void) | undefined;
    let unsubEnv: (() => void) | undefined;

    (async () => {
      try {
        const boot = await getBootstrapState();
        if (!active) return;
        setConfig(boot.config);
        setSnapshot(boot.instances);
        setIsPreviewMode(boot.isPreviewMode);
        const [m, convs] = await Promise.all([
          getAssetsMatrix(),
          listConversations('all', ''),
        ]);
        if (!active) return;
        setMatrix(m);
        setConversations(convs);
        if (convs.length > 0) {
          const detail = await getConversationDetail(convs[0].envKey, convs[0].id);
          if (active) setSelectedDetail(detail);
        }
      } catch (err) {
        if (active) {
          pushToast(`初始化失败：${err instanceof Error ? err.message : String(err)}`, 'error');
        }
      } finally {
        if (active) setLoading(false);
      }

      unsubInst = await subscribeInstancesUpdated((next) => {
        if (active) setSnapshot(next);
      });
      unsubEnv = await subscribeEnvSwitched((evt) => {
        if (!active) return;
        const from = evt.previousDistro || 'Windows';
        const to = evt.newDistro || 'Windows';
        if (evt.policy === 'locked') {
          pushToast(`实例 ${evt.instanceName} 已从 ${from} 切至 ${to}（已锁定告警）`, 'warn');
        } else {
          pushToast(`实例 ${evt.instanceName} 环境已自动跟随至 ${to}`, 'info');
        }
      });
    })();

    return () => {
      active = false;
      unsubInst?.();
      unsubEnv?.();
    };
  }, [pushToast]);

  useEffect(() => {
    if (!loading) {
      void loadConversations(envFilter, convQuery);
    }
  }, [envFilter, convQuery, loading, loadConversations]);

  async function runAction(action: () => Promise<void>, successMessage?: string) {
    try {
      await action();
      if (successMessage) pushToast(successMessage, 'info');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : String(err), 'error');
      throw err;
    }
  }

  async function handleRefreshInstances() {
    await runAction(async () => {
      const next = await refreshInstances();
      setSnapshot(next);
    });
  }

  async function handleSaveProfile(profile: InstanceProfile) {
    await runAction(async () => {
      const next = await saveInstance(profile);
      setSnapshot(next);
      const refreshedMatrix = await getAssetsMatrix();
      setMatrix(refreshedMatrix);
    }, '实例配置已保存');
  }

  async function handleDeleteProfile(instanceId: string, deleteData: boolean) {
    await runAction(async () => {
      const next = await deleteInstance(instanceId, deleteData);
      setSnapshot(next);
    }, deleteData ? '实例及数据目录已移除' : '已移除实例配置');
  }

  async function handleAdopt(running: RunningInstance) {
    await runAction(async () => {
      const next = await adoptInstance(running);
      setSnapshot(next);
    }, '已纳管运行中实例');
  }

  async function handleLaunch(instanceId: string) {
    await runAction(async () => {
      const next = await launchInstance(instanceId);
      setSnapshot(next);
    }, '已发起启动（已自动注入 ANTIGRAVITY_USER_DATA_DIR）');
  }

  async function handleStop(instanceId: string) {
    await runAction(async () => {
      const next = await stopInstance(instanceId);
      setSnapshot(next);
    }, '已发送停止指令');
  }

  async function handleSyncEnv(instanceId: string, action: 'adopt-live' | 'restart-locked') {
    await runAction(async () => {
      const next = await syncInstanceEnv(instanceId, action);
      setSnapshot(next);
    }, action === 'adopt-live' ? '已同步为当前实际环境' : '已按锁定环境重新启动');
  }

  async function handleToggleAsset(request: ToggleAssetRequest) {
    await runAction(async () => {
      const next = await toggleAssetEnv(request);
      setMatrix(next);
    }, request.enabled ? '已更新启用状态' : '已无损停用');
  }

  async function handleIngestAsset(assetId: string) {
    await runAction(async () => {
      const next = await ingestAssetToLibrary(assetId);
      setMatrix(next);
    }, '已复制收纳至独立总库');
  }

  async function handleSelectConversation(summary: ConversationSummary) {
    try {
      const detail = await getConversationDetail(summary.envKey, summary.id);
      setSelectedDetail(detail);
    } catch (err) {
      pushToast(`读取会话详情失败：${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  }

  async function handleCopyId(id: string) {
    try {
      await navigator.clipboard.writeText(id);
      pushToast('已复制会话 ID');
    } catch {
      pushToast('复制失败，请手动复制', 'warn');
    }
  }

  async function handleOpenFolder(path: string) {
    await runAction(() => openPathInExplorer(path));
  }

  async function handleExportMd(envKey: string, conversationId: string, targetPath: string) {
    await runAction(async () => {
      await exportConversationMarkdown(envKey, conversationId, targetPath);
    }, `已导出 Markdown：${targetPath}`);
  }

  async function handleSaveSettings(patch: AppSettingsPatch) {
    await runAction(async () => {
      const next = await updateSettings(patch);
      setConfig(next);
      const nextMatrix = await getAssetsMatrix();
      setMatrix(nextMatrix);
    }, '设置已保存');
  }

  async function handleExportBundle(targetPath: string, includeAssets: boolean) {
    await runAction(async () => {
      const result = await exportConfigBundle(targetPath, includeAssets);
      pushToast(`已导出 ${result.instanceCount} 个实例与 ${result.assetCount} 项总库资产`);
    });
  }

  async function handleImportBundle(sourcePath: string) {
    await runAction(async () => {
      const boot = await importConfigBundle(sourcePath);
      setConfig(boot.config);
      setSnapshot(boot.instances);
      const nextMatrix = await getAssetsMatrix();
      setMatrix(nextMatrix);
    }, '已导入备份配置');
  }

  async function handleExitManager() {
    await runAction(async () => {
      await exitManager();
    }, isPreviewMode ? '当前为浏览器预览模式（桌面端会退出接管且不关闭运行实例）' : undefined);
  }

  if (loading || !config || !snapshot || !matrix) {
    return (
      <div className="empty-state" style={{ marginTop: 120 }}>
        正在加载环境配置…
      </div>
    );
  }

  const runningCount = snapshot.managed.filter((item) => item.running).length;
  const libraryCount = matrix.rows.filter((r) => r.origin === 'library').length;

  return (
    <div className="app-shell">
      <div className="app-body">
        <aside className="nav-rail">
          <div className="brand-mark">
            <div className="brand-icon">
              <Layers size={16} />
            </div>
            <div>
              <div className="brand-title">AGY 环境管理器</div>
              <div className="brand-sub">Windows / WSL</div>
            </div>
          </div>

          <nav className="nav-list" aria-label="主导航">
            <button
              type="button"
              className={`nav-item ${tab === 'instances' ? 'active' : ''}`}
              onClick={() => setTab('instances')}
            >
              <TerminalSquare size={16} /> 实例与环境
            </button>
            <button
              type="button"
              className={`nav-item ${tab === 'matrix' ? 'active' : ''}`}
              onClick={() => setTab('matrix')}
            >
              <Blocks size={16} /> 插件与 Skills
            </button>
            <button
              type="button"
              className={`nav-item ${tab === 'conversations' ? 'active' : ''}`}
              onClick={() => setTab('conversations')}
            >
              <MessageSquareText size={16} /> 会话中心
            </button>
            <button
              type="button"
              className={`nav-item ${tab === 'settings' ? 'active' : ''}`}
              onClick={() => setTab('settings')}
            >
              <Settings size={16} /> 设置与备份
            </button>
          </nav>

          <div className="nav-footer">
            <button
              type="button"
              className="nav-item"
              onClick={handleExitManager}
              title="退出管理器，不会关闭已运行的 Antigravity 实例"
            >
              <LogOut size={15} /> 退出接管
            </button>
          </div>
        </aside>

        <main className="workspace">
          {tab === 'instances' && (
            <InstancesView
              snapshot={snapshot}
              profilesRoot={config.profilesRoot}
              onRefresh={handleRefreshInstances}
              onSaveProfile={handleSaveProfile}
              onDeleteProfile={handleDeleteProfile}
              onAdopt={handleAdopt}
              onLaunch={handleLaunch}
              onStop={handleStop}
              onSyncEnv={handleSyncEnv}
            />
          )}

          {tab === 'matrix' && (
            <MatrixView
              matrix={matrix}
              defaultWslMountMode={config.defaultWslMountMode}
              onRefresh={loadMatrix}
              onToggle={handleToggleAsset}
              onIngest={handleIngestAsset}
            />
          )}

          {tab === 'conversations' && (
            <ConversationsView
              environments={matrix.environments}
              conversations={conversations}
              selectedDetail={selectedDetail}
              envFilter={envFilter}
              query={convQuery}
              onEnvFilterChange={setEnvFilter}
              onQueryChange={setConvQuery}
              onSelect={handleSelectConversation}
              onRefresh={() => loadConversations(envFilter, convQuery)}
              onCopyId={handleCopyId}
              onOpenFolder={handleOpenFolder}
              onExportMd={handleExportMd}
            />
          )}

          {tab === 'settings' && (
            <SettingsView
              config={config}
              onSaveSettings={handleSaveSettings}
              onExportBundle={handleExportBundle}
              onImportBundle={handleImportBundle}
              onExitManager={handleExitManager}
            />
          )}
        </main>
      </div>

      <footer className="status-bar">
        <div className="status-group">
          <span>
            WSL：{snapshot.wslDistros.length > 0 ? snapshot.wslDistros.join(', ') : snapshot.wslError ? '不可用' : '无'}
          </span>
          <span>运行中：{runningCount} / {snapshot.managed.length}</span>
          <span>总库资产：{libraryCount}</span>
        </div>
        <div className="status-group">
          {isPreviewMode && <span className="badge badge-warn">浏览器预览（模拟数据）</span>}
        </div>
      </footer>

      <div className="toast-stack" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.kind}`}>
            {t.message}
          </div>
        ))}
      </div>
    </div>
  );
}
export default App;
