import { useCallback, useEffect, useState } from 'react';
import { Monitor, Moon, RefreshCw, Sun } from 'lucide-react';
import {
  adoptInstance,
  batchToggleAssets,
  deleteInstance,
  dismissGuardWarning,
  exitManager,
  exportConfigBundle,
  exportConversationMarkdown,
  focusInstance,
  getAssetsMatrix,
  getBootstrapState,
  getConversationDetail,
  getGlobalInstancePrefs,
  importConfigBundle,
  ingestAllExternalToLibrary,
  ingestAssetToLibrary,
  launchInstance,
  listConversations,
  openPathInExplorer,
  refreshInstances,
  restartInstance,
  saveGlobalInstancePrefs,
  saveInstance,
  stopInstance,
  subscribeEnvSwitched,
  subscribeInstancesUpdated,
  syncInstanceEnv,
  syncTargetAssets,
  toggleAssetEnv,
  updateSettings,
} from './api/bridge';
import type {
  AppConfig,
  AppSettingsPatch,
  AssetsMatrix,
  BatchToggleAssetsRequest,
  ConversationDetail,
  ConversationSummary,
  GlobalInstancePrefs,
  GlobalPrefsState,
  GuardHealthItem,
  InstanceProfile,
  InstancesSnapshot,
  NewInstanceSyncOptions,
  RunningInstance,
  SyncTargetAssetsRequest,
  ToggleAssetRequest,
} from './types/models';
import { SpringSidebar, type NavTab } from './components/SpringSidebar';
import { BrandLayersIcon, SidebarToggleIcon } from './components/NavIcons';
import { SegmentedControl } from './components/SegmentedControl';
import {
  applyReduceMotion,
  applyTheme,
  getSavedReduceMotion,
  getSavedTheme,
  type ThemePref,
} from './components/ThemeManager';
import { InstancesView } from './views/InstancesView';
import { MatrixView } from './views/MatrixView';
import { ConversationsView, type ConversationEnvTab } from './views/ConversationsView';
import { SettingsView } from './views/SettingsView';

const TAB_TITLES: Record<NavTab, string> = {
  instances: '实例与环境',
  matrix: 'Skills、插件与配置',
  conversations: '会话中心',
  settings: '设置与备份',
};

interface Toast {
  id: number;
  kind: 'info' | 'warn' | 'error';
  message: string;
}

export function App() {
  const [tab, setTab] = useState<NavTab>('instances');
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [sidebarWidth, setSidebarWidth] = useState(212);
  const [theme, setTheme] = useState<ThemePref>(() => getSavedTheme());
  const [reduceMotion, setReduceMotion] = useState<boolean>(() => getSavedReduceMotion());
  const [spinning, setSpinning] = useState(false);

  const [loading, setLoading] = useState(true);
  const [bootError, setBootError] = useState<string | null>(null);
  const [matrixLoading, setMatrixLoading] = useState(false);
  const [isPreviewMode, setIsPreviewMode] = useState(false);
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [snapshot, setSnapshot] = useState<InstancesSnapshot | null>(null);
  const [globalPrefsState, setGlobalPrefsState] = useState<GlobalPrefsState | null>(null);
  const [matrix, setMatrix] = useState<AssetsMatrix | null>(null);
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [convEnvTabs, setConvEnvTabs] = useState<ConversationEnvTab[]>([]);
  const [selectedDetail, setSelectedDetail] = useState<ConversationDetail | null>(null);
  const [envFilter, setEnvFilter] = useState('all');
  const [convQuery, setConvQuery] = useState('');
  const [toasts, setToasts] = useState<Toast[]>([]);

  const pushToast = useCallback((message: string, kind: Toast['kind'] = 'info') => {
    const id = Date.now() + Math.floor(Math.random() * 1000);
    setToasts((prev) => [...prev.slice(-2), { id, kind, message }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 3600);
  }, []);

  const computeConvEnvTabs = useCallback((items: ConversationSummary[]): ConversationEnvTab[] => {
    const map = new Map<string, ConversationEnvTab>();
    for (const c of items) {
      const existing = map.get(c.envKey);
      if (existing) {
        existing.count += 1;
      } else {
        map.set(c.envKey, { key: c.envKey, label: c.envLabel, count: 1 });
      }
    }
    return Array.from(map.values());
  }, []);

  const loadConversations = useCallback(
    async (env = envFilter, q = convQuery) => {
      try {
        const items = await listConversations(env, q);
        setConversations(items);
        if (env === 'all' && !q.trim()) {
          setConvEnvTabs(computeConvEnvTabs(items));
        }
      } catch (err) {
        pushToast(`加载会话失败：${err instanceof Error ? err.message : String(err)}`, 'error');
      }
    },
    [envFilter, convQuery, pushToast, computeConvEnvTabs],
  );

  const bootstrap = useCallback(async () => {
    setLoading(true);
    setBootError(null);
    try {
      const boot = await getBootstrapState();
      setConfig(boot.config);
      setSnapshot(boot.instances);
      setIsPreviewMode(boot.isPreviewMode);
      setLoading(false);

      // Load heavy WSL scans asynchronously after first paint so startup is instant.
      getGlobalInstancePrefs()
        .then((gp) => setGlobalPrefsState(gp))
        .catch(() => {
          // Non-fatal: Settings tab can retry on demand.
        });

      setMatrixLoading(true);
      getAssetsMatrix()
        .then((m) => setMatrix(m))
        .catch((err) => {
          pushToast(`扫描资产失败：${err instanceof Error ? err.message : String(err)}`, 'warn');
        })
        .finally(() => setMatrixLoading(false));

      listConversations('all', '')
        .then((convs) => {
          setConversations(convs);
          setConvEnvTabs(computeConvEnvTabs(convs));
        })
        .catch((err) => {
          pushToast(`加载会话失败：${err instanceof Error ? err.message : String(err)}`, 'warn');
        });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setBootError(msg);
      setLoading(false);
      pushToast(`初始化失败：${msg}`, 'error');
    }
  }, [pushToast, computeConvEnvTabs]);

  useEffect(() => {
    let active = true;
    let unsubInst: (() => void) | undefined;
    let unsubEnv: (() => void) | undefined;

    void bootstrap();

    (async () => {
      unsubInst = await subscribeInstancesUpdated((next) => {
        if (active) setSnapshot(next);
      });
      unsubEnv = await subscribeEnvSwitched((evt) => {
        if (!active) return;
        const from = evt.previousDistro || 'Windows';
        const to = evt.newDistro || 'Windows';
        if (evt.policy === 'locked') {
          pushToast(`${evt.instanceName} 已从 ${from} 切至 ${to}（已锁定告警）`, 'warn');
        } else {
          pushToast(`${evt.instanceName} 已自动跟随至 ${to}`, 'info');
        }
      });
    })();

    return () => {
      active = false;
      unsubInst?.();
      unsubEnv?.();
    };
  }, [bootstrap, pushToast]);

  useEffect(() => {
    if (!loading) {
      void loadConversations(envFilter, convQuery);
    }
  }, [envFilter, convQuery, loading, loadConversations]);

  function handleThemeChange(next: ThemePref) {
    setTheme(next);
    applyTheme(next);
  }

  function cycleTheme() {
    const order: ThemePref[] = ['system', 'light', 'dark'];
    const next = order[(order.indexOf(theme) + 1) % order.length];
    handleThemeChange(next);
  }

  function handleReduceMotionChange(next: boolean) {
    setReduceMotion(next);
    applyReduceMotion(next);
  }

  async function runAction(action: () => Promise<void>, successMessage?: string) {
    try {
      await action();
      if (successMessage) pushToast(successMessage, 'info');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : String(err), 'error');
      throw err;
    }
  }

  async function handleGlobalRefresh() {
    setSpinning(true);
    try {
      const [nextSnap, nextMatrix] = await Promise.all([
        refreshInstances(),
        getAssetsMatrix(),
      ]);
      setSnapshot(nextSnap);
      setMatrix(nextMatrix);
      await loadConversations(envFilter, convQuery);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      window.setTimeout(() => setSpinning(false), 380);
    }
  }

  const refreshGlobalPrefs = useCallback(async () => {
    try {
      setGlobalPrefsState(await getGlobalInstancePrefs());
    } catch {
      // Non-fatal
    }
  }, []);

  async function handleSaveGlobalPrefs(prefs: GlobalInstancePrefs) {
    await runAction(async () => {
      const res = await saveGlobalInstancePrefs(prefs);
      setGlobalPrefsState({
        prefs: res.prefs,
        resolvedPrimaryId: res.resolvedPrimaryId,
        resolvedPrimaryName: res.resolvedPrimaryName,
      });
      setConfig((prev) => (prev ? { ...prev, globalInstancePrefs: res.prefs } : prev));
      const restartHint =
        res.runningNeedRestart.length > 0
          ? `；运行中的 ${res.runningNeedRestart.join('、')} 重启后生效`
          : '';
      pushToast(`已同步全局设置至 ${res.syncedInstances} 个实例${restartHint}`, 'info');
      for (const w of res.warnings) {
        pushToast(w, 'warn');
      }
    });
  }

  async function handleSaveProfile(
    profile: InstanceProfile,
    templateInstanceId?: string | null,
    syncOptions?: NewInstanceSyncOptions | null,
    shortcutOptions?: { createDesktopShortcut?: boolean; createStartMenuShortcut?: boolean } | null,
  ) {
    const isCreate = !profile.id;
    await runAction(async () => {
      const next = await saveInstance(profile, templateInstanceId, syncOptions, shortcutOptions);
      setSnapshot(next);
      setMatrix(await getAssetsMatrix());
      await refreshGlobalPrefs();
    }, isCreate ? '实例已创建并完成初始同步' : '实例配置已保存');
  }

  async function handleDeleteProfile(instanceId: string, deleteData: boolean) {
    await runAction(async () => {
      const next = await deleteInstance(instanceId, deleteData);
      setSnapshot(next);
      setMatrix(await getAssetsMatrix());
      await refreshGlobalPrefs();
    }, deleteData ? '实例与数据目录已移除' : '已移除实例配置');
  }

  async function handleAdopt(running: RunningInstance) {
    await runAction(async () => {
      setSnapshot(await adoptInstance(running));
      setMatrix(await getAssetsMatrix());
      await refreshGlobalPrefs();
    }, '已纳管实例');
  }

  async function handleLaunch(instanceId: string) {
    await runAction(async () => {
      setSnapshot(await launchInstance(instanceId));
      setMatrix(await getAssetsMatrix());
    }, '已启动并透传 ANTIGRAVITY_USER_DATA_DIR');
  }

  async function handleFocus(instanceId: string) {
    await runAction(async () => {
      const ok = await focusInstance(instanceId);
      pushToast(
        ok ? '已将实例窗口切换到前台' : '未找到可见窗口（可能已最小化到系统托盘）',
        ok ? 'info' : 'warn',
      );
    });
  }

  async function handleRestart(instanceId: string) {
    await runAction(async () => {
      setSnapshot(await restartInstance(instanceId));
      setMatrix(await getAssetsMatrix());
    }, '已安全重启实例');
  }

  async function handleStop(instanceId: string) {
    await runAction(async () => {
      setSnapshot(await stopInstance(instanceId));
    }, '已停止实例');
  }

  async function handleSyncEnv(instanceId: string, action: 'adopt-live' | 'restart-locked') {
    await runAction(async () => {
      setSnapshot(await syncInstanceEnv(instanceId, action));
      setMatrix(await getAssetsMatrix());
    }, action === 'adopt-live' ? '已同步为当前环境' : '已按锁定环境重启');
  }

  function applyMatrixResult(nextMatrix: AssetsMatrix) {
    setMatrix(nextMatrix);
    if (nextMatrix.warnings?.length) {
      for (const w of nextMatrix.warnings) {
        pushToast(w, 'warn');
      }
    }
  }

  function targetRunningSuffix(envKey: string): string {
    const target = matrix?.environments.find((e) => e.key === envKey);
    return target?.running ? '（运行中实例需新开会话或重启后生效）' : '';
  }

  async function handleToggleAsset(request: ToggleAssetRequest) {
    const suffix = targetRunningSuffix(request.envKey);
    const label = request.overwrite
      ? '已覆盖更新'
      : request.enabled
        ? '已启用'
        : '已无损停用';
    await runAction(async () => {
      applyMatrixResult(await toggleAssetEnv(request));
    }, `${label}${suffix}`);
  }

  async function handleBatchToggle(request: BatchToggleAssetsRequest) {
    const suffix = targetRunningSuffix(request.envKey);
    await runAction(async () => {
      applyMatrixResult(await batchToggleAssets(request));
    }, `${request.enabled ? `已批量启用 ${request.assetIds.length} 项` : `已批量停用 ${request.assetIds.length} 项`}${suffix}`);
  }

  async function handleSyncTarget(request: SyncTargetAssetsRequest) {
    const suffix = targetRunningSuffix(request.targetEnvKey);
    const modeLabel = request.mode === 'mirror' ? '已镜像对齐目标配置' : '已增量合并目标配置';
    await runAction(async () => {
      applyMatrixResult(await syncTargetAssets(request));
    }, `${modeLabel}${suffix}`);
  }

  async function handleIngestAsset(assetId: string, sourceEnvKey?: string) {
    await runAction(async () => {
      applyMatrixResult(await ingestAssetToLibrary(assetId, sourceEnvKey));
    }, sourceEnvKey ? '已从当前实例刷新总库' : '已复制收纳至独立总库');
  }

  async function handleIngestAllExternal() {
    await runAction(async () => {
      applyMatrixResult(await ingestAllExternalToLibrary());
    }, '已将所有外部资产收纳至独立总库');
  }

  async function handleEnableGuards(item: GuardHealthItem) {
    await runAction(async () => {
      applyMatrixResult(
        await batchToggleAssets({
          envKey: item.envKey,
          assetIds: item.missingGuards.map((name) => `plugin:${name}`),
          enabled: true,
        }),
      );
    }, `已为「${item.instanceName}」开启安全护栏插件`);
  }

  async function handleDismissGuardWarning(instanceId: string) {
    await runAction(async () => {
      const next = await dismissGuardWarning(instanceId);
      setMatrix(next);
      setConfig((prev) =>
        prev
          ? {
              ...prev,
              dismissedGuardWarnings: [...(prev.dismissedGuardWarnings ?? []), instanceId],
            }
          : prev,
      );
    }, '已忽略该实例的护栏提醒');
  }

  async function handleSelectConversation(summary: ConversationSummary) {
    try {
      const detail = await getConversationDetail(summary.envKey, summary.id);
      setSelectedDetail(detail);
    } catch (err) {
      pushToast(`读取会话失败：${err instanceof Error ? err.message : String(err)}`, 'error');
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
    }, `已导出 Markdown`);
  }

  async function handleSaveSettings(patch: AppSettingsPatch) {
    await runAction(async () => {
      const next = await updateSettings(patch);
      setConfig(next);
      setMatrix(await getAssetsMatrix());
    }, '设置已保存');
  }

  async function handleExportBundle(targetPath: string, includeAssets: boolean) {
    await runAction(async () => {
      const result = await exportConfigBundle(targetPath, includeAssets);
      pushToast(`已导出 ${result.instanceCount} 个实例、${result.assetCount} 项资产`);
    });
  }

  async function handleImportBundle(sourcePath: string) {
    await runAction(async () => {
      const boot = await importConfigBundle(sourcePath);
      setConfig(boot.config);
      setSnapshot(boot.instances);
      setMatrix(await getAssetsMatrix());
    }, '已导入备份配置');
  }

  async function handleExitManager() {
    await runAction(
      () => exitManager(),
      isPreviewMode ? '预览模式：桌面端会退出接管且保留运行实例' : undefined,
    );
  }

  if (loading) {
    return (
      <div className="empty-state" style={{ marginTop: 140 }}>
        正在加载环境…
      </div>
    );
  }

  if (bootError || !config || !snapshot) {
    return (
      <div className="empty-state" style={{ marginTop: 120 }}>
        <div style={{ marginBottom: 12 }}>初始化环境失败：{bootError ?? '未知错误'}</div>
        <button type="button" className="btn primary" onClick={() => void bootstrap()}>
          重试
        </button>
      </div>
    );
  }

  const runningCount = snapshot.managed.filter((item) => item.running).length;
  const wslLabel =
    snapshot.wslDistros.length > 0
      ? snapshot.wslDistros.join(', ')
      : snapshot.wslError
        ? '不可用'
        : '无 WSL';

  const ThemeIcon = theme === 'dark' ? Moon : theme === 'light' ? Sun : Monitor;

  return (
    <div
      className={`app-shell ${sidebarOpen ? 'with-sidebar' : ''}`}
      style={{ '--side-w': `${sidebarWidth}px` } as React.CSSProperties}
    >
      <SpringSidebar
        open={sidebarOpen}
        activeTab={tab}
        onSelectTab={setTab}
        onToggleOpen={() => setSidebarOpen(false)}
        runningCount={runningCount}
        managedCount={snapshot.managed.length}
        assetCount={matrix?.rows.length ?? 0}
        conversationCount={conversations.length}
        wslLabel={wslLabel}
        wslHasError={Boolean(snapshot.wslError)}
        width={sidebarWidth}
        onWidthChange={setSidebarWidth}
      />

      <header className="top-bar">
        <div className="top-left">
          {!sidebarOpen && (
            <>
              <button
                type="button"
                className="icon-btn side-toggle"
                onClick={() => setSidebarOpen(true)}
                title="展开侧栏"
                aria-label="展开侧栏"
              >
                <SidebarToggleIcon />
              </button>
              <span className="brand-mark">
                <BrandLayersIcon size={17} />
              </span>
            </>
          )}
          <span className="top-crumb">{TAB_TITLES[tab]}</span>
        </div>

        {!sidebarOpen && (
          <div className="top-center">
            <SegmentedControl
              variant="header"
              value={tab}
              onChange={setTab}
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

        <div className="top-actions">
          {isPreviewMode && <span className="preview-pill">预览数据</span>}
          <button
            type="button"
            className={`icon-btn ${spinning ? 'spinning' : ''}`}
            onClick={() => void handleGlobalRefresh()}
            title="重新扫描实例与资产"
            aria-label="刷新"
          >
            <RefreshCw size={14} />
          </button>
          <button
            type="button"
            className="icon-btn"
            onClick={cycleTheme}
            title={`外观：${theme === 'system' ? '跟随系统' : theme === 'dark' ? '深色' : '浅色'}（点击切换）`}
            aria-label="切换主题"
          >
            <ThemeIcon size={14} />
          </button>
        </div>
      </header>

      {tab === 'instances' && (
        <InstancesView
          key="instances"
          snapshot={snapshot}
          profilesRoot={config.profilesRoot}
          defaultIsolation={{
            isolateConfig: config.defaultIsolateConfig ?? true,
            isolateConversations: config.defaultIsolateConversations ?? true,
            isolateUserProfile: config.defaultIsolateUserProfile ?? true,
          }}
          resolvedPrimaryId={globalPrefsState?.resolvedPrimaryId ?? ''}
          guardHealth={matrix?.guardHealth}
          onEnableGuards={handleEnableGuards}
          onDismissGuardWarning={handleDismissGuardWarning}
          onSaveProfile={handleSaveProfile}
          onNotify={pushToast}
          onRemoteControlSaved={(msg) => pushToast(msg, 'info')}
          onDeleteProfile={handleDeleteProfile}
          onAdopt={handleAdopt}
          onLaunch={handleLaunch}
          onFocus={handleFocus}
          onRestart={handleRestart}
          onStop={handleStop}
          onSyncEnv={handleSyncEnv}
        />
      )}

      {tab === 'matrix' &&
        (matrix ? (
          <MatrixView
            key="matrix"
            matrix={matrix}
            defaultWslMountMode={config.defaultWslMountMode}
            onToggle={handleToggleAsset}
            onBatchToggle={handleBatchToggle}
            onSyncTarget={handleSyncTarget}
            onIngest={handleIngestAsset}
            onIngestAllExternal={handleIngestAllExternal}
            onEnableGuards={handleEnableGuards}
            onDismissGuardWarning={handleDismissGuardWarning}
            onOpenFolder={handleOpenFolder}
          />
        ) : (
          <main className="main-scroll">
            <div className="empty-state">
              {matrixLoading ? '正在扫描各环境插件与 Skills…' : '暂无资产数据，请点击右上角刷新重试'}
            </div>
          </main>
        ))}

      {tab === 'conversations' && (
        <ConversationsView
          key="conversations"
          envTabs={convEnvTabs}
          conversations={conversations}
          selectedDetail={selectedDetail}
          envFilter={envFilter}
          query={convQuery}
          onEnvFilterChange={setEnvFilter}
          onQueryChange={setConvQuery}
          onSelect={handleSelectConversation}
          onClearSelection={() => setSelectedDetail(null)}
          onCopyId={handleCopyId}
          onOpenFolder={handleOpenFolder}
          onExportMd={handleExportMd}
        />
      )}

      {tab === 'settings' && (
        <SettingsView
          key="settings"
          config={config}
          managedInstances={snapshot.managed}
          globalPrefsState={globalPrefsState}
          theme={theme}
          reduceMotion={reduceMotion}
          onThemeChange={handleThemeChange}
          onReduceMotionChange={handleReduceMotionChange}
          onSaveGlobalPrefs={handleSaveGlobalPrefs}
          onSaveSettings={handleSaveSettings}
          onExportBundle={handleExportBundle}
          onImportBundle={handleImportBundle}
          onExitManager={handleExitManager}
          onNotify={pushToast}
        />
      )}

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
