import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  adoptInstance,
  batchToggleAssets,
  closeMainWindow,
  deleteInstance,
  dismissGuardWarning,
  exitManager,
  exportConfigBundle,
  exportConversationMarkdown,
  focusInstance,
  getAppMetaInfo,
  getAssetsMatrix,
  getBootstrapState,
  getConversationDetail,
  getGlobalInstancePrefs,
  importConfigBundle,
  ingestAllExternalToLibrary,
  ingestAssetToLibrary,
  launchInstance,
  listConversations,
  minimizeMainWindow,
  openExternalUrl,
  openPathInExplorer,
  refreshInstances,
  resolveCloseRequest,
  restartInstance,
  saveGlobalInstancePrefs,
  saveInstance,
  stopInstance,
  subscribeCloseRequested,
  subscribeEnvSwitched,
  subscribeInstancesUpdated,
  syncInstanceEnv,
  syncTargetAssets,
  toggleAssetEnv,
  toggleMaximizeMainWindow,
  updateSettings,
} from './api/bridge';
import type {
  AppConfig,
  AppMetaInfo,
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
  InstanceViewItem,
  LanguagePref,
  NewInstanceSyncOptions,
  RunningInstance,
  SyncTargetAssetsRequest,
  ToggleAssetRequest,
} from './types/models';
import { SpringSidebar, type NavTab } from './components/SpringSidebar';
import {
  cancelNavFlight,
  captureNavSnapshot,
  captureRestingNavSnapshot,
  launchNavFlight,
  type FlightSnapshot,
} from './components/navFlight';
import { TitleBar } from './components/TitleBar';
import { CloseConfirmModal } from './components/CloseConfirmModal';
import { CommandPalette } from './components/CommandPalette';
import { ProcessExplorerModal } from './components/ProcessExplorerModal';
import { AboutModal } from './components/AboutModal';
import { InfoModal, type InfoModalKind } from './components/InfoModal';
import {
  applyReduceMotion,
  applyTheme,
  getSavedReduceMotion,
  getSavedTheme,
  type ThemePref,
} from './components/ThemeManager';
import { useI18n } from './i18n';
import { InstancesView } from './views/InstancesView';
import { MatrixView } from './views/MatrixView';
import { ConversationsView, type ConversationEnvTab } from './views/ConversationsView';
import { SettingsView } from './views/SettingsView';

interface Toast {
  id: number;
  kind: 'info' | 'warn' | 'error';
  message: string;
}

export function App() {
  const { language, setLanguage, t } = useI18n();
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
  const [allConversations, setAllConversations] = useState<ConversationSummary[]>([]);
  const [convEnvTabs, setConvEnvTabs] = useState<ConversationEnvTab[]>([]);
  const [selectedDetail, setSelectedDetail] = useState<ConversationDetail | null>(null);
  const [envFilter, setEnvFilter] = useState('all');
  const [convQuery, setConvQuery] = useState('');
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [appMeta, setAppMeta] = useState<AppMetaInfo | null>(null);
  const [closeModalOpen, setCloseModalOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [procExplorerOpen, setProcExplorerOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [infoModal, setInfoModal] = useState<InfoModalKind | null>(null);
  const [createSignal, setCreateSignal] = useState(0);
  const pendingFlightRef = useRef<{
    from: FlightSnapshot;
    toScope: 'sidebar' | 'header';
    contentLeftBefore: number | null;
  } | null>(null);
  const workspaceMainRef = useRef<HTMLDivElement | null>(null);
  const workspaceMainAnimRef = useRef<Animation | null>(null);

  const measureWorkspaceContentX = useCallback((mainEl: HTMLElement | null): number | null => {
    if (!mainEl) return null;
    const target =
      mainEl.querySelector<HTMLElement>('.view > .view-bar, .view > :first-child, .main-scroll > :first-child') ??
      mainEl;
    return target.getBoundingClientRect().left;
  }, []);

  const cancelWorkspaceShift = useCallback(() => {
    const anim = workspaceMainAnimRef.current;
    if (anim) {
      workspaceMainAnimRef.current = null;
      try {
        anim.cancel();
      } catch {
        // Ignore already cancelled animations
      }
    }
    if (workspaceMainRef.current) {
      workspaceMainRef.current.style.willChange = '';
    }
  }, []);

  const toggleSidebar = useCallback(
    (nextOpen?: boolean) => {
      const target = nextOpen ?? !sidebarOpen;
      if (target === sidebarOpen) return;
      const reduced =
        reduceMotion ||
        document.documentElement.getAttribute('data-motion') === 'reduce' ||
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (reduced) {
        pendingFlightRef.current = null;
        cancelNavFlight();
        cancelWorkspaceShift();
        setSidebarOpen(target);
        return;
      }
      cancelWorkspaceShift();
      const fromScope: 'sidebar' | 'header' = sidebarOpen ? 'sidebar' : 'header';
      const toScope: 'sidebar' | 'header' = target ? 'sidebar' : 'header';
      pendingFlightRef.current = {
        from: captureNavSnapshot(fromScope),
        toScope,
        contentLeftBefore: measureWorkspaceContentX(workspaceMainRef.current),
      };
      setSidebarOpen(target);
    },
    [sidebarOpen, reduceMotion, cancelWorkspaceShift, measureWorkspaceContentX],
  );

  useLayoutEffect(() => {
    const pending = pendingFlightRef.current;
    if (!pending) return;
    pendingFlightRef.current = null;
    const to = captureRestingNavSnapshot(pending.toScope);
    launchNavFlight({
      from: pending.from,
      to,
      toScope: pending.toScope,
      activeTab: tab,
    });

    const mainEl = workspaceMainRef.current;
    if (pending.contentLeftBefore !== null && mainEl && typeof mainEl.animate === 'function') {
      const contentLeftAfter = measureWorkspaceContentX(mainEl);
      const dx = contentLeftAfter !== null ? pending.contentLeftBefore - contentLeftAfter : 0;
      if (Math.abs(dx) >= 1) {
        mainEl.style.willChange = 'transform';
        const anim = mainEl.animate(
          [
            { transform: `translate3d(${dx}px, 0, 0)` },
            { transform: 'translate3d(0, 0, 0)' },
          ],
          { duration: 240, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
        );
        workspaceMainAnimRef.current = anim;
        const cleanup = () => {
          if (workspaceMainAnimRef.current === anim) {
            workspaceMainAnimRef.current = null;
            mainEl.style.willChange = '';
          }
        };
        anim.finished.then(cleanup, cleanup);
      }
    }
  }, [sidebarOpen, tab, measureWorkspaceContentX]);

  useEffect(() => {
    return () => {
      cancelNavFlight();
      cancelWorkspaceShift();
    };
  }, [cancelWorkspaceShift]);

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

  const loadConversations = useCallback(async () => {
    try {
      const items = await listConversations('all', '');
      setAllConversations(items);
      setConvEnvTabs(computeConvEnvTabs(items));
    } catch (err) {
      pushToast(t('toast.loadConvFailed', { error: err instanceof Error ? err.message : String(err) }), 'error');
    }
  }, [pushToast, computeConvEnvTabs, t]);

  const filteredConversations = useMemo(() => {
    const q = convQuery.trim().toLowerCase();
    return allConversations.filter((c) => {
      if (envFilter !== 'all' && c.envKey !== envFilter) return false;
      if (!q) return true;
      return (
        c.title.toLowerCase().includes(q) ||
        c.summary.toLowerCase().includes(q) ||
        c.id.toLowerCase().includes(q)
      );
    });
  }, [allConversations, envFilter, convQuery]);

  const bootstrap = useCallback(async () => {
    setLoading(true);
    setBootError(null);
    try {
      const boot = await getBootstrapState();
      setConfig(boot.config);
      if (
        boot.config.language === 'system' ||
        boot.config.language === 'zh-CN' ||
        boot.config.language === 'en-US'
      ) {
        setLanguage(boot.config.language);
      }
      setSnapshot(boot.instances);
      setIsPreviewMode(boot.isPreviewMode);
      setLoading(false);

      // Load heavy WSL scans asynchronously after first paint so startup is instant.
      getAppMetaInfo()
        .then((meta) => setAppMeta(meta))
        .catch(() => {
          // Non-fatal: About/Report menu retries on demand.
        });

      getGlobalInstancePrefs()
        .then((gp) => setGlobalPrefsState(gp))
        .catch(() => {
          // Non-fatal: Settings tab can retry on demand.
        });

      setMatrixLoading(true);
      getAssetsMatrix()
        .then((m) => setMatrix(m))
        .catch((err) => {
          pushToast(t('toast.scanAssetsFailed', { error: err instanceof Error ? err.message : String(err) }), 'warn');
        })
        .finally(() => setMatrixLoading(false));

      listConversations('all', '')
        .then((convs) => {
          setAllConversations(convs);
          setConvEnvTabs(computeConvEnvTabs(convs));
        })
        .catch((err) => {
          pushToast(t('toast.loadConvFailed', { error: err instanceof Error ? err.message : String(err) }), 'warn');
        });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setBootError(msg);
      setLoading(false);
      pushToast(t('toast.initFailed', { error: msg }), 'error');
    }
  }, [pushToast, computeConvEnvTabs, setLanguage, t]);

  useEffect(() => {
    let active = true;
    let unsubInst: (() => void) | undefined;
    let unsubEnv: (() => void) | undefined;
    let unsubClose: (() => void) | undefined;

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
          pushToast(t('toast.envLockedWarn', { name: evt.instanceName, from, to }), 'warn');
        } else {
          pushToast(t('toast.envAutoFollow', { name: evt.instanceName, to }), 'info');
        }
      });
      unsubClose = await subscribeCloseRequested(() => {
        if (active) setCloseModalOpen(true);
      });
    })();

    return () => {
      active = false;
      unsubInst?.();
      unsubEnv?.();
      unsubClose?.();
    };
  }, [bootstrap, pushToast, t]);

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

  function handleLanguageChange(next: LanguagePref) {
    setLanguage(next);
    void updateSettings({ language: next })
      .then((updated) => {
        setConfig(updated);
      })
      .catch((err) => {
        pushToast(err instanceof Error ? err.message : String(err), 'error');
      });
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
      await loadConversations();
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
          ? t('toast.globalRestartHint', { names: res.runningNeedRestart.join(t('guard.joinSep')) })
          : '';
      pushToast(t('toast.globalSynced', { count: res.syncedInstances, restart: restartHint }), 'info');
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
    }, isCreate ? t('toast.instanceCreated') : t('toast.instanceSaved'));
  }

  async function handleDeleteProfile(instanceId: string, deleteData: boolean) {
    await runAction(async () => {
      const next = await deleteInstance(instanceId, deleteData);
      setSnapshot(next);
      setMatrix(await getAssetsMatrix());
      await refreshGlobalPrefs();
    }, deleteData ? t('toast.instanceDeletedWithData') : t('toast.instanceDeletedConfig'));
  }

  async function handleAdopt(running: RunningInstance) {
    await runAction(async () => {
      setSnapshot(await adoptInstance(running));
      setMatrix(await getAssetsMatrix());
      await refreshGlobalPrefs();
    }, t('toast.instanceAdopted'));
  }

  async function handleLaunch(instanceId: string) {
    await runAction(async () => {
      setSnapshot(await launchInstance(instanceId));
      setMatrix(await getAssetsMatrix());
    }, t('toast.instanceLaunched'));
  }

  async function handleFocus(instanceId: string) {
    await runAction(async () => {
      const ok = await focusInstance(instanceId);
      pushToast(
        ok ? t('toast.instanceFocused') : t('toast.instanceFocusMissing'),
        ok ? 'info' : 'warn',
      );
    });
  }

  async function handleRestart(instanceId: string) {
    await runAction(async () => {
      setSnapshot(await restartInstance(instanceId));
      setMatrix(await getAssetsMatrix());
    }, t('toast.instanceRestarted'));
  }

  async function handleStop(instanceId: string) {
    await runAction(async () => {
      setSnapshot(await stopInstance(instanceId));
    }, t('toast.instanceStopped'));
  }

  async function handleSyncEnv(instanceId: string, action: 'adopt-live' | 'restart-locked') {
    await runAction(async () => {
      setSnapshot(await syncInstanceEnv(instanceId, action));
      setMatrix(await getAssetsMatrix());
    }, action === 'adopt-live' ? t('toast.envAdopted') : t('toast.envRestartedLocked'));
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
    return target?.running ? t('toast.runningRestartSuffix') : '';
  }

  async function handleToggleAsset(request: ToggleAssetRequest) {
    const suffix = targetRunningSuffix(request.envKey);
    const label = request.overwrite
      ? t('toast.assetOverwritten')
      : request.enabled
        ? t('toast.assetEnabled')
        : t('toast.assetDisabled');
    await runAction(async () => {
      applyMatrixResult(await toggleAssetEnv(request));
    }, `${label}${suffix}`);
  }

  async function handleBatchToggle(request: BatchToggleAssetsRequest) {
    const suffix = targetRunningSuffix(request.envKey);
    await runAction(async () => {
      applyMatrixResult(await batchToggleAssets(request));
    }, `${request.enabled ? t('toast.batchEnabled', { count: request.assetIds.length }) : t('toast.batchDisabled', { count: request.assetIds.length })}${suffix}`);
  }

  async function handleSyncTarget(request: SyncTargetAssetsRequest) {
    const suffix = targetRunningSuffix(request.targetEnvKey);
    const modeLabel = request.mode === 'mirror' ? t('toast.syncMirrored') : t('toast.syncMerged');
    await runAction(async () => {
      applyMatrixResult(await syncTargetAssets(request));
    }, `${modeLabel}${suffix}`);
  }

  async function handleIngestAsset(assetId: string, sourceEnvKey?: string) {
    await runAction(async () => {
      applyMatrixResult(await ingestAssetToLibrary(assetId, sourceEnvKey));
    }, sourceEnvKey ? t('toast.ingestedFromEnv') : t('toast.ingestedToLib'));
  }

  async function handleIngestAllExternal() {
    await runAction(async () => {
      applyMatrixResult(await ingestAllExternalToLibrary());
    }, t('toast.ingestedAll'));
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
    }, t('toast.guardsEnabled', { name: item.instanceName }));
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
    }, t('toast.guardDismissed'));
  }

  async function handleSelectConversation(summary: ConversationSummary) {
    try {
      const detail = await getConversationDetail(summary.envKey, summary.id);
      setSelectedDetail(detail);
    } catch (err) {
      pushToast(t('toast.readConvFailed', { error: err instanceof Error ? err.message : String(err) }), 'error');
    }
  }

  async function handleCopyId(id: string) {
    try {
      await navigator.clipboard.writeText(id);
      pushToast(t('toast.copiedId'));
    } catch {
      pushToast(t('toast.copyFailed'), 'warn');
    }
  }

  async function handleOpenFolder(path: string) {
    await runAction(() => openPathInExplorer(path));
  }

  async function handleExportMd(envKey: string, conversationId: string, targetPath: string) {
    await runAction(async () => {
      await exportConversationMarkdown(envKey, conversationId, targetPath);
    }, t('toast.exportedMd'));
  }

  async function handleSaveSettings(patch: AppSettingsPatch) {
    const needsMatrixRefresh =
      patch.libraryRoot !== undefined ||
      patch.profilesRoot !== undefined ||
      patch.defaultWslMountMode !== undefined ||
      patch.antigravityExe !== undefined;
    const proxyChanged =
      patch.proxy !== undefined &&
      JSON.stringify(patch.proxy) !== JSON.stringify(config?.proxy ?? null);
    const runningCount = snapshot?.managed.filter((i) => i.running).length ?? 0;
    await runAction(async () => {
      const next = await updateSettings(patch);
      setConfig(next);
      if (needsMatrixRefresh) {
        setMatrix(await getAssetsMatrix());
      }
      if (proxyChanged && runningCount > 0) {
        pushToast(t('toast.proxySavedRestartHint', { count: runningCount }), 'info');
      } else {
        pushToast(t('toast.settingsSaved'));
      }
    });
  }

  async function handleExportBundle(targetPath: string, includeAssets: boolean) {
    await runAction(async () => {
      const result = await exportConfigBundle(targetPath, includeAssets);
      pushToast(t('toast.exportedBundle', { instances: result.instanceCount, assets: result.assetCount }));
    });
  }

  async function handleImportBundle(sourcePath: string) {
    await runAction(async () => {
      const boot = await importConfigBundle(sourcePath);
      setConfig(boot.config);
      setSnapshot(boot.instances);
      setMatrix(await getAssetsMatrix());
    }, t('toast.importedBundle'));
  }

  async function handleExitManager() {
    await runAction(
      () => exitManager(),
      isPreviewMode ? t('toast.previewExit') : undefined,
    );
  }

  async function handleResolveClose(action: 'minimize-to-tray' | 'exit', remember: boolean) {
    setCloseModalOpen(false);
    await runAction(async () => {
      const next = await resolveCloseRequest(action, remember);
      setConfig(next);
      if (isPreviewMode) {
        const suffix = remember ? t('toast.previewRemembered') : '';
        pushToast(
          action === 'minimize-to-tray'
            ? t('toast.previewMinimize', { suffix })
            : t('toast.previewForceExit', { suffix }),
          'info',
        );
      }
    });
  }

  async function ensureMeta(): Promise<AppMetaInfo> {
    if (appMeta) return appMeta;
    const loaded = await getAppMetaInfo();
    setAppMeta(loaded);
    return loaded;
  }

  async function handleOpenExternal(url: string) {
    await runAction(() => openExternalUrl(url));
  }

  async function handleOpenDataDir(kind: 'config' | 'library' | 'profiles') {
    try {
      const target =
        kind === 'library'
          ? config?.libraryRoot
          : kind === 'profiles'
            ? config?.profilesRoot
            : (await ensureMeta()).configDir;
      if (target) {
        await openPathInExplorer(target);
      }
    } catch (err) {
      pushToast(t('toast.openDirFailed', { error: err instanceof Error ? err.message : String(err) }), 'error');
    }
  }

  async function handleOpenDocs() {
    const meta = appMeta ?? (await ensureMeta().catch(() => null));
    const repo = meta?.repoUrl ?? 'https://github.com/Suhoiyis/agy-env-manager';
    await handleOpenExternal(`${repo}#readme`);
  }

  async function handleReportIssue() {
    const meta = appMeta ?? (await ensureMeta().catch(() => null));
    const base = meta?.issuesUrl ?? 'https://github.com/Suhoiyis/agy-env-manager/issues/new';
    const wslInfo = snapshot?.wslDistros.length
      ? snapshot.wslDistros.join(', ')
      : snapshot?.wslError ?? t('app.none');
    const appVer = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '0.2.0';
    const body = [
      t('issue.problemHeading'),
      '',
      t('issue.envHeading'),
      t('issue.version', { version: meta?.version ?? appVer, commit: meta?.gitCommit ?? 'unknown' }),
      t('issue.buildDate', { date: meta?.buildDate ?? 'unknown' }),
      t('issue.os', { os: meta?.osInfo ?? 'Windows' }),
      t('issue.stack', { tauri: meta?.tauriVersion ?? '2.x', rust: meta?.rustcVersion ?? 'unknown' }),
      t('issue.wsl', { wsl: wslInfo }),
      t('issue.managedCount', { count: snapshot?.managed.length ?? 0 }),
    ].join('\n');
    const url = `${base}?title=${encodeURIComponent('[Bug] ')}&body=${encodeURIComponent(body)}`;
    await handleOpenExternal(url);
  }

  async function handleCopyDiagnostics() {
    const meta = appMeta ?? (await ensureMeta().catch(() => null));
    const appVer = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '0.2.0';
    const reactVer = typeof __APP_REACT_VERSION__ !== 'undefined' ? __APP_REACT_VERSION__ : 'unknown';
    const viteVer = typeof __APP_VITE_VERSION__ !== 'undefined' ? __APP_VITE_VERSION__ : 'unknown';
    const wslInfo = snapshot?.wslDistros.length
      ? snapshot.wslDistros.join(', ')
      : snapshot?.wslError ?? t('app.none');
    const text = [
      `${t('app.title')} v${meta?.version ?? appVer}`,
      `Commit: ${meta?.gitCommit ?? 'unknown'} (${meta?.gitCommitDate ?? 'unknown'})`,
      `Build Date: ${meta?.buildDate ?? 'unknown'}`,
      `Tauri: ${meta?.tauriVersion ?? '2.x'} | Rust: ${meta?.rustcVersion ?? 'unknown'} | React: ${reactVer} | Vite: ${viteVer}`,
      `OS: ${meta?.osInfo ?? 'Windows'}`,
      `WSL Distros: ${wslInfo}`,
      `Repo: ${meta?.repoUrl ?? 'https://github.com/Suhoiyis/agy-env-manager'}`,
    ].join('\n');
    try {
      await navigator.clipboard.writeText(text);
      pushToast(t('toast.copiedDiagnostics'));
    } catch {
      pushToast(t('toast.copyFailed'), 'warn');
    }
  }

  function handleFocusOrLaunch(item: InstanceViewItem) {
    if (item.running) {
      void handleFocus(item.profile.id);
    } else {
      void handleLaunch(item.profile.id);
    }
  }

  function handleOpenConversationFromPalette(summary: ConversationSummary) {
    setTab('conversations');
    void handleSelectConversation(summary);
  }

  function handleCreateInstanceFromPalette() {
    setTab('instances');
    setCreateSignal((n) => n + 1);
  }

  const keydownHandlerRef = useRef<(e: KeyboardEvent) => void>(() => {});
  keydownHandlerRef.current = (e: KeyboardEvent) => {
    const target = e.target as HTMLElement | null;
    const inEditable =
      target?.tagName === 'INPUT' ||
      target?.tagName === 'TEXTAREA' ||
      target?.tagName === 'SELECT' ||
      Boolean(target?.isContentEditable);

    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      setPaletteOpen((v) => !v);
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'p') {
      e.preventDefault();
      setPaletteOpen(true);
      return;
    }
    if (e.key === 'F5') {
      e.preventDefault();
      void handleGlobalRefresh();
      return;
    }
    if (inEditable) return;

    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') {
      e.preventDefault();
      toggleSidebar();
    } else if ((e.ctrlKey || e.metaKey) && e.key === ',') {
      e.preventDefault();
      setTab('settings');
    } else if ((e.ctrlKey || e.metaKey) && e.key === '1') {
      e.preventDefault();
      setTab('instances');
    } else if ((e.ctrlKey || e.metaKey) && e.key === '2') {
      e.preventDefault();
      setTab('matrix');
    } else if ((e.ctrlKey || e.metaKey) && e.key === '3') {
      e.preventDefault();
      setTab('conversations');
    } else if ((e.ctrlKey || e.metaKey) && e.key === '4') {
      e.preventDefault();
      setTab('settings');
    }
  };

  useEffect(() => {
    const listener = (e: KeyboardEvent) => keydownHandlerRef.current(e);
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, []);

  const defaultIsolation = useMemo(
    () => ({
      isolateConfig: config?.defaultIsolateConfig ?? true,
      isolateConversations: config?.defaultIsolateConversations ?? true,
      isolateUserProfile: config?.defaultIsolateUserProfile ?? true,
    }),
    [config?.defaultIsolateConfig, config?.defaultIsolateConversations, config?.defaultIsolateUserProfile],
  );

  const actionRefs = useRef({
    handleEnableGuards,
    handleDismissGuardWarning,
    handleSaveProfile,
    handleDeleteProfile,
    handleAdopt,
    handleLaunch,
    handleFocus,
    handleRestart,
    handleStop,
    handleSyncEnv,
    handleToggleAsset,
    handleBatchToggle,
    handleSyncTarget,
    handleIngestAsset,
    handleIngestAllExternal,
    handleOpenFolder,
    handleSelectConversation,
    handleCopyId,
    handleExportMd,
    handleLanguageChange,
    handleThemeChange,
    handleReduceMotionChange,
    handleSaveGlobalPrefs,
    handleSaveSettings,
    handleExportBundle,
    handleImportBundle,
    handleExitManager,
    pushToast,
  });
  actionRefs.current = {
    handleEnableGuards,
    handleDismissGuardWarning,
    handleSaveProfile,
    handleDeleteProfile,
    handleAdopt,
    handleLaunch,
    handleFocus,
    handleRestart,
    handleStop,
    handleSyncEnv,
    handleToggleAsset,
    handleBatchToggle,
    handleSyncTarget,
    handleIngestAsset,
    handleIngestAllExternal,
    handleOpenFolder,
    handleSelectConversation,
    handleCopyId,
    handleExportMd,
    handleLanguageChange,
    handleThemeChange,
    handleReduceMotionChange,
    handleSaveGlobalPrefs,
    handleSaveSettings,
    handleExportBundle,
    handleImportBundle,
    handleExitManager,
    pushToast,
  };

  const stableHandlers = useMemo(
    () => ({
      onEnableGuards: (item: GuardHealthItem) => actionRefs.current.handleEnableGuards(item),
      onDismissGuardWarning: (instanceId: string) => actionRefs.current.handleDismissGuardWarning(instanceId),
      onSaveProfile: (
        profile: InstanceProfile,
        templateInstanceId?: string | null,
        syncOptions?: NewInstanceSyncOptions | null,
        shortcutOptions?: { createDesktopShortcut?: boolean; createStartMenuShortcut?: boolean } | null,
      ) => actionRefs.current.handleSaveProfile(profile, templateInstanceId, syncOptions, shortcutOptions),
      onRemoteControlSaved: (msg: string) => actionRefs.current.pushToast(msg, 'info'),
      onDeleteProfile: (instanceId: string, deleteData: boolean) => actionRefs.current.handleDeleteProfile(instanceId, deleteData),
      onAdopt: (running: RunningInstance) => actionRefs.current.handleAdopt(running),
      onLaunch: (instanceId: string) => actionRefs.current.handleLaunch(instanceId),
      onFocus: (instanceId: string) => actionRefs.current.handleFocus(instanceId),
      onRestart: (instanceId: string) => actionRefs.current.handleRestart(instanceId),
      onStop: (instanceId: string) => actionRefs.current.handleStop(instanceId),
      onSyncEnv: (instanceId: string, action: 'adopt-live' | 'restart-locked') => actionRefs.current.handleSyncEnv(instanceId, action),
      onToggleAsset: (request: ToggleAssetRequest) => actionRefs.current.handleToggleAsset(request),
      onBatchToggle: (request: BatchToggleAssetsRequest) => actionRefs.current.handleBatchToggle(request),
      onSyncTarget: (request: SyncTargetAssetsRequest) => actionRefs.current.handleSyncTarget(request),
      onIngestAsset: (assetId: string, sourceEnvKey?: string) => actionRefs.current.handleIngestAsset(assetId, sourceEnvKey),
      onIngestAllExternal: () => actionRefs.current.handleIngestAllExternal(),
      onOpenFolder: (path: string) => actionRefs.current.handleOpenFolder(path),
      onSelectConversation: (summary: ConversationSummary) => actionRefs.current.handleSelectConversation(summary),
      onClearSelection: () => setSelectedDetail(null),
      onCopyId: (id: string) => actionRefs.current.handleCopyId(id),
      onExportMd: (envKey: string, conversationId: string, targetPath: string) => actionRefs.current.handleExportMd(envKey, conversationId, targetPath),
      onLanguageChange: (next: LanguagePref) => actionRefs.current.handleLanguageChange(next),
      onThemeChange: (next: ThemePref) => actionRefs.current.handleThemeChange(next),
      onReduceMotionChange: (next: boolean) => actionRefs.current.handleReduceMotionChange(next),
      onSaveGlobalPrefs: (prefs: GlobalInstancePrefs) => actionRefs.current.handleSaveGlobalPrefs(prefs),
      onSaveSettings: (patch: AppSettingsPatch) => actionRefs.current.handleSaveSettings(patch),
      onExportBundle: (targetPath: string, includeAssets: boolean) => actionRefs.current.handleExportBundle(targetPath, includeAssets),
      onImportBundle: (sourcePath: string) => actionRefs.current.handleImportBundle(sourcePath),
      onExitManager: () => actionRefs.current.handleExitManager(),
    }),
    [],
  );

  const renderMinimalBootChrome = () => (
    <header className="boot-bar" data-tauri-drag-region>
      <span className="top-crumb" data-tauri-drag-region>
        {t('app.title')}
      </span>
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
          title={t('titlebar.maximize')}
          aria-label={t('titlebar.maximize')}
        >
          <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
            <rect x="0.5" y="0.5" width="9" height="9" stroke="currentColor" strokeWidth="1" />
          </svg>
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
    </header>
  );

  if (loading) {
    return (
      <>
        {renderMinimalBootChrome()}
        <div className="empty-state" style={{ marginTop: 140 }}>
          {t('app.loading')}
        </div>
      </>
    );
  }

  if (bootError || !config || !snapshot) {
    return (
      <>
        {renderMinimalBootChrome()}
        <div className="empty-state" style={{ marginTop: 120 }}>
          <div style={{ marginBottom: 12 }}>
            {t('app.bootFailed', { error: bootError ?? t('app.unknownError') })}
          </div>
          <button type="button" className="btn primary" onClick={() => void bootstrap()}>
            {t('app.retry')}
          </button>
        </div>
      </>
    );
  }

  const runningCount = snapshot.managed.filter((item) => item.running).length;
  const wslLabel =
    snapshot.wslDistros.length > 0
      ? snapshot.wslDistros.join(', ')
      : snapshot.wslError
        ? t('app.unavailable')
        : t('app.noWsl');

  const tabTitle =
    tab === 'instances'
      ? t('tab.instances')
      : tab === 'matrix'
        ? t('tab.matrix')
        : tab === 'conversations'
          ? t('tab.conversations')
          : t('tab.settings');

  return (
    <div
      className="app-shell"
      style={{ '--side-w': `${sidebarWidth}px` } as React.CSSProperties}
    >
      <TitleBar
        tab={tab}
        title={tabTitle}
        sidebarOpen={sidebarOpen}
        onToggleSidebar={() => toggleSidebar()}
        onSelectTab={setTab}
        isPreviewMode={isPreviewMode}
        spinning={spinning}
        onRefresh={() => void handleGlobalRefresh()}
        theme={theme}
        onCycleTheme={cycleTheme}
        onOpenCommandPalette={() => setPaletteOpen(true)}
        onOpenProcessExplorer={() => setProcExplorerOpen(true)}
        onOpenDataDir={(kind) => void handleOpenDataDir(kind)}
        onOpenShortcuts={() => setInfoModal('shortcuts')}
        onOpenDocs={() => void handleOpenDocs()}
        onReportIssue={() => void handleReportIssue()}
        onOpenLicense={() => setInfoModal('license')}
        onOpenPrivacy={() => setInfoModal('privacy')}
        onOpenAbout={() => {
          setAboutOpen(true);
          void ensureMeta().catch(() => {});
        }}
        onForceExit={() => void handleExitManager()}
      />

      <div className={`workspace-body ${sidebarOpen ? 'with-sidebar' : ''}`}>
        <SpringSidebar
          open={sidebarOpen}
          activeTab={tab}
          onSelectTab={setTab}
          runningCount={runningCount}
          managedCount={snapshot.managed.length}
          assetCount={matrix?.rows.length ?? 0}
          conversationCount={allConversations.length}
          wslLabel={wslLabel}
          wslHasError={Boolean(snapshot.wslError)}
          width={sidebarWidth}
          onWidthChange={setSidebarWidth}
        />

        <div ref={workspaceMainRef} className="workspace-main">
          {tab === 'instances' && (
            <InstancesView
              key="instances"
              snapshot={snapshot}
              profilesRoot={config.profilesRoot}
              defaultIsolation={defaultIsolation}
              globalProxy={config.proxy}
              resolvedPrimaryId={globalPrefsState?.resolvedPrimaryId ?? ''}
              guardHealth={matrix?.guardHealth}
              createSignal={createSignal}
              onEnableGuards={stableHandlers.onEnableGuards}
              onDismissGuardWarning={stableHandlers.onDismissGuardWarning}
              onSaveProfile={stableHandlers.onSaveProfile}
              onNotify={pushToast}
              onRemoteControlSaved={stableHandlers.onRemoteControlSaved}
              onDeleteProfile={stableHandlers.onDeleteProfile}
              onAdopt={stableHandlers.onAdopt}
              onLaunch={stableHandlers.onLaunch}
              onFocus={stableHandlers.onFocus}
              onRestart={stableHandlers.onRestart}
              onStop={stableHandlers.onStop}
              onSyncEnv={stableHandlers.onSyncEnv}
            />
          )}

          {tab === 'matrix' &&
            (matrix ? (
              <MatrixView
                key="matrix"
                matrix={matrix}
                defaultWslMountMode={config.defaultWslMountMode}
                onToggle={stableHandlers.onToggleAsset}
                onBatchToggle={stableHandlers.onBatchToggle}
                onSyncTarget={stableHandlers.onSyncTarget}
                onIngest={stableHandlers.onIngestAsset}
                onIngestAllExternal={stableHandlers.onIngestAllExternal}
                onEnableGuards={stableHandlers.onEnableGuards}
                onDismissGuardWarning={stableHandlers.onDismissGuardWarning}
                onOpenFolder={stableHandlers.onOpenFolder}
              />
            ) : (
              <main className="main-scroll">
                <div className="empty-state">
                  {matrixLoading ? t('app.assetsLoading') : t('app.assetsEmpty')}
                </div>
              </main>
            ))}

          {tab === 'conversations' && (
            <ConversationsView
              key="conversations"
              envTabs={convEnvTabs}
              conversations={filteredConversations}
              selectedDetail={selectedDetail}
              envFilter={envFilter}
              query={convQuery}
              onEnvFilterChange={setEnvFilter}
              onQueryChange={setConvQuery}
              onSelect={stableHandlers.onSelectConversation}
              onClearSelection={stableHandlers.onClearSelection}
              onCopyId={stableHandlers.onCopyId}
              onOpenFolder={stableHandlers.onOpenFolder}
              onExportMd={stableHandlers.onExportMd}
            />
          )}

          {tab === 'settings' && (
            <SettingsView
              key="settings"
              config={config}
              managedInstances={snapshot.managed}
              wslDistros={snapshot.wslDistros}
              globalPrefsState={globalPrefsState}
              language={language}
              theme={theme}
              reduceMotion={reduceMotion}
              onLanguageChange={stableHandlers.onLanguageChange}
              onThemeChange={stableHandlers.onThemeChange}
              onReduceMotionChange={stableHandlers.onReduceMotionChange}
              onSaveGlobalPrefs={stableHandlers.onSaveGlobalPrefs}
              onSaveSettings={stableHandlers.onSaveSettings}
              onExportBundle={stableHandlers.onExportBundle}
              onImportBundle={stableHandlers.onImportBundle}
              onExitManager={stableHandlers.onExitManager}
              onNotify={pushToast}
            />
          )}
        </div>
      </div>

      {closeModalOpen && (
        <CloseConfirmModal
          onConfirm={handleResolveClose}
          onCancel={() => setCloseModalOpen(false)}
        />
      )}

      {paletteOpen && (
        <CommandPalette
          instances={snapshot.managed}
          conversations={allConversations}
          onClose={() => setPaletteOpen(false)}
          onFocusOrLaunchInstance={handleFocusOrLaunch}
          onOpenConversation={handleOpenConversationFromPalette}
          onCreateInstance={handleCreateInstanceFromPalette}
          onOpenProcessExplorer={() => setProcExplorerOpen(true)}
          onOpenDataDir={(kind) => void handleOpenDataDir(kind)}
          onRefresh={() => void handleGlobalRefresh()}
          onCycleTheme={cycleTheme}
          onLanguageChange={handleLanguageChange}
          onToggleSidebar={() => toggleSidebar()}
          onOpenSettings={() => setTab('settings')}
          onOpenShortcuts={() => setInfoModal('shortcuts')}
          onReportIssue={() => void handleReportIssue()}
          onOpenAbout={() => {
            setAboutOpen(true);
            void ensureMeta().catch(() => {});
          }}
          onForceExit={() => void handleExitManager()}
        />
      )}

      {procExplorerOpen && (
        <ProcessExplorerModal
          onClose={() => setProcExplorerOpen(false)}
          onFocusInstance={handleFocus}
          onStopInstance={handleStop}
          onNotify={pushToast}
        />
      )}

      {aboutOpen && (
        <AboutModal
          meta={appMeta}
          onClose={() => setAboutOpen(false)}
          onOpenExternal={(url) => void handleOpenExternal(url)}
          onCopyDiagnostics={handleCopyDiagnostics}
        />
      )}

      {infoModal && <InfoModal kind={infoModal} onClose={() => setInfoModal(null)} />}

      <div id="nav-flight-layer" className="nav-flight-layer" aria-hidden="true" />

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
