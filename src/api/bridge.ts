import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { open, save } from '@tauri-apps/plugin-dialog';
import type {
  AppConfig,
  AppMetaInfo,
  AppSettingsPatch,
  AssetKind,
  AssetsMatrix,
  BatchToggleAssetsRequest,
  BootstrapState,
  BundleResult,
  ConversationDetail,
  ConversationSummary,
  EnvSwitchedEvent,
  GlobalInstancePrefs,
  GlobalPrefsState,
  GlobalPrefsSyncResult,
  IconMode,
  InstancePrefsStatus,
  InstanceProfile,
  InstanceViewItem,
  InstancesSnapshot,
  MountMode,
  NewInstanceSyncOptions,
  ProcessExplorerSnapshot,
  ProxyDiagnostics,
  ProxyTestResult,
  RemoteControlSettings,
  RunningInstance,
  ShortcutStatus,
  SyncInstancePrefsResult,
  SyncTargetAssetsRequest,
  TestProxyRequest,
  ToggleAssetRequest,
  UpdateRemoteControlRequest,
} from '../types/models';
import {
  buildMockMatrix,
  createInitialMockStore,
  normalizeMockPath,
  type MockStore,
} from './mockData';
import { t } from '../i18n';

export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

let mockStore: MockStore = createInitialMockStore();
let mockAutostartEnabled = false;
const previewCloseListeners = new Set<() => void>();

export function resetMockStoreForTests(): void {
  mockStore = createInitialMockStore();
  mockAutostartEnabled = false;
  previewCloseListeners.clear();
}

function buildMockInstancesSnapshot(): InstancesSnapshot {
  const managed: InstanceViewItem[] = mockStore.config.instances.map((profile) => {
    const ri = mockStore.runningByUd[normalizeMockPath(profile.userDataDir)];
    const liveDistro = ri ? ri.stateDistro || ri.distro : profile.lastSeenDistro || profile.preferredDistro;
    const envMismatch =
      profile.envPolicy === 'locked' &&
      ri !== undefined &&
      liveDistro !== profile.preferredDistro;
    return {
      profile: { ...profile },
      running: ri !== undefined,
      pid: ri ? ri.pid : null,
      cdpPort: ri ? ri.cdpPort : '',
      liveDistro,
      envMismatch,
    };
  });
  return {
    wslDistros: [...mockStore.wslDistros],
    wslError: mockStore.wslError,
    managed,
    unmanaged: mockStore.unmanaged.map((item) => ({ ...item })),
  };
}

function assertNoMockConflict(candidate: InstanceProfile, ignoreId?: string): void {
  const candUd = normalizeMockPath(candidate.userDataDir);
  if (!candUd) throw new Error(t('bridge.errUdEmpty'));
  const isWsl = Boolean(candidate.preferredDistro.trim());
  const needsIsolatedDir =
    candidate.isolateHome && (candidate.isolateConfig || candidate.isolateConversations);
  const candHome = needsIsolatedDir && !isWsl ? normalizeMockPath(candidate.homeDir) : '';
  const candWslHome =
    needsIsolatedDir && isWsl && candidate.wslHomeDir?.trim()
      ? candidate.wslHomeDir.trim().replace(/\\/g, '/').replace(/\/+$/, '')
      : '';
  const systemHome = normalizeMockPath('C:\\Users\\32188');

  if (needsIsolatedDir && !isWsl && candHome && candHome === systemHome) {
    throw new Error(t('bridge.errHomeDefault'));
  }
  if (needsIsolatedDir && isWsl && candWslHome) {
    if (!candWslHome.startsWith('/') || candWslHome === '/' || candWslHome === '/root') {
      throw new Error(t('bridge.errWslHomeInvalid'));
    }
  }

  for (const existing of mockStore.config.instances) {
    if (ignoreId && existing.id === ignoreId) continue;
    if (normalizeMockPath(existing.userDataDir) === candUd) {
      throw new Error(t('bridge.errUdConflict', { name: existing.name }));
    }
    const existingNeedsDir =
      existing.isolateHome && (existing.isolateConfig || existing.isolateConversations);
    if (
      candHome &&
      existingNeedsDir &&
      !existing.preferredDistro.trim() &&
      normalizeMockPath(existing.homeDir) === candHome
    ) {
      throw new Error(t('bridge.errHomeConflict', { name: existing.name }));
    }
    if (
      candWslHome &&
      existingNeedsDir &&
      existing.preferredDistro.trim().toLowerCase() === candidate.preferredDistro.trim().toLowerCase() &&
      existing.wslHomeDir?.trim().replace(/\\/g, '/').replace(/\/+$/, '') === candWslHome
    ) {
      throw new Error(t('bridge.errWslHomeConflict', { name: existing.name }));
    }
  }
}

export async function getBootstrapState(): Promise<BootstrapState> {
  if (isTauriRuntime()) {
    return invoke<BootstrapState>('get_bootstrap_state');
  }
  return {
    config: {
      ...mockStore.config,
      instances: mockStore.config.instances.map((i) => ({ ...i })),
    },
    instances: buildMockInstancesSnapshot(),
    isPreviewMode: true,
  };
}

export async function refreshInstances(): Promise<InstancesSnapshot> {
  if (isTauriRuntime()) {
    return invoke<InstancesSnapshot>('refresh_instances');
  }
  return buildMockInstancesSnapshot();
}

function resolveMockPrimary(config: AppConfig): InstanceProfile | undefined {
  const explicit = config.globalInstancePrefs?.primaryInstanceId?.trim() ?? '';
  if (explicit) {
    const found = config.instances.find((i) => i.id === explicit);
    if (found) return found;
  }
  return (
    config.instances.find((i) => !i.preferredDistro.trim() && !i.isolateHome) ??
    config.instances.find((i) => !i.preferredDistro.trim()) ??
    config.instances[0]
  );
}

function defaultMockGlobalPrefs(): GlobalInstancePrefs {
  return {
    initialized: false,
    keepComputerAwake: false,
    runInBackground: false,
    enableNotifications: true,
    enableSounds: true,
    autoUpdatePolicy: 'primary-only',
    primaryInstanceId: '',
  };
}

function expectedMockAutoUpdate(
  prefs: GlobalInstancePrefs,
  primaryId: string,
  instanceId: string,
): boolean {
  if (prefs.autoUpdatePolicy === 'all-on') return true;
  if (prefs.autoUpdatePolicy === 'all-off') return false;
  return Boolean(primaryId) && instanceId === primaryId;
}

function resolveMockConfigKey(profile: InstanceProfile): string {
  const isolatedCfg = profile.isolateHome && profile.isolateConfig;
  const distro = profile.lastSeenDistro || profile.preferredDistro;
  if (!distro.trim()) {
    const home = isolatedCfg ? profile.homeDir || `${profile.userDataDir}\\Home` : 'C:\\Users\\32188';
    return `win:${normalizeMockPath(`${home}\\.gemini\\config`)}`;
  }
  const root = isolatedCfg
    ? profile.wslHomeDir?.trim() || `/home/yua/.agy-instances/${profile.id}`
    : distro.toLowerCase() === 'ubuntu'
      ? '/home/ikun'
      : '/home/yua';
  return `wsl:${distro.toLowerCase()}:${root.replace(/\/+$/, '')}/.gemini/config`;
}

function computeMockInstancePrefsStatus(instanceId: string): InstancePrefsStatus {
  const profile = mockStore.config.instances.find((i) => i.id === instanceId);
  if (!profile) throw new Error(t('bridge.errInstNotFound', { id: instanceId }));
  const prefs = mockStore.config.globalInstancePrefs ?? defaultMockGlobalPrefs();
  const primary = resolveMockPrimary(mockStore.config);
  const primaryId = primary?.id ?? '';
  const isPrimary = Boolean(primaryId) && profile.id === primaryId;
  const expectedAutoUpdate = expectedMockAutoUpdate(prefs, primaryId, profile.id);

  const udKey = normalizeMockPath(profile.userDataDir);
  const appStore = mockStore.appStorageByUd[udKey] ?? {
    keepComputerAwake: false,
    runInBackground: false,
    autoCheckForUpdates: true,
  };
  const cfgKey = resolveMockConfigKey(profile);
  const notif = mockStore.notifByConfigKey[cfgKey] ?? {
    enableNotifications: true,
    enableSounds: true,
  };

  const driftLabels: string[] = [];
  if (appStore.keepComputerAwake !== prefs.keepComputerAwake) driftLabels.push('防止休眠');
  if (appStore.runInBackground !== prefs.runInBackground) driftLabels.push('保留在托盘');
  if (appStore.autoCheckForUpdates !== expectedAutoUpdate) driftLabels.push('自动更新');
  if (notif.enableNotifications !== prefs.enableNotifications) driftLabels.push('系统通知');
  if (notif.enableSounds !== prefs.enableSounds) driftLabels.push('事件提示音');

  const sharedConfigWith = mockStore.config.instances
    .filter((other) => other.id !== profile.id && resolveMockConfigKey(other) === cfgKey)
    .map((other) => other.name);

  return {
    keepComputerAwake: appStore.keepComputerAwake,
    runInBackground: appStore.runInBackground,
    autoCheckForUpdates: appStore.autoCheckForUpdates,
    enableNotifications: notif.enableNotifications,
    enableSounds: notif.enableSounds,
    expectedAutoUpdate,
    isPrimary,
    aligned: driftLabels.length === 0,
    driftLabels,
    sharedConfigWith,
  };
}

export async function saveInstance(
  profile: InstanceProfile,
  templateInstanceId?: string | null,
  syncOptions?: NewInstanceSyncOptions | null,
  shortcutOptions?: { createDesktopShortcut?: boolean; createStartMenuShortcut?: boolean } | null,
): Promise<InstancesSnapshot> {
  if (isTauriRuntime()) {
    return invoke<InstancesSnapshot>('save_instance', {
      profile,
      templateInstanceId: templateInstanceId ?? null,
      syncOptions: syncOptions ?? null,
      createDesktopShortcut: Boolean(shortcutOptions?.createDesktopShortcut),
      createStartMenuShortcut: Boolean(shortcutOptions?.createStartMenuShortcut),
    });
  }
  const existingIndex = mockStore.config.instances.findIndex((i) => i.id === profile.id);
  assertNoMockConflict(profile, existingIndex >= 0 ? profile.id : undefined);
  const next: InstanceProfile = {
    ...profile,
    id: profile.id || Math.random().toString(16).slice(2, 10),
    createdAt: profile.createdAt || new Date().toISOString(),
  };
  if (existingIndex >= 0) {
    mockStore.config.instances[existingIndex] = next;
  } else {
    mockStore.config.instances.push(next);
    const prefs = mockStore.config.globalInstancePrefs ?? defaultMockGlobalPrefs();
    const primary = resolveMockPrimary(mockStore.config);
    mockStore.appStorageByUd[normalizeMockPath(next.userDataDir)] = {
      keepComputerAwake: prefs.keepComputerAwake,
      runInBackground: prefs.runInBackground,
      autoCheckForUpdates: expectedMockAutoUpdate(prefs, primary?.id ?? '', next.id),
    };
    const cfgKey = resolveMockConfigKey(next);
    mockStore.notifByConfigKey[cfgKey] = {
      enableNotifications: prefs.enableNotifications,
      enableSounds: prefs.enableSounds,
    };
    const distro = next.preferredDistro.trim();
    const envTargetKey = `inst:${next.id}`;
    mockStore.environments.push({
      key: envTargetKey,
      label: next.name,
      kind: distro ? 'wsl' : next.isolateHome && next.isolateConfig ? 'isolated-home' : 'windows',
      targetType: 'instance',
      instanceId: next.id,
      distro,
      homeDir: distro ? `/home/yua/.agy-instances/${next.id}` : next.homeDir || `${next.userDataDir}\\Home`,
      isolated: next.isolateHome && next.isolateConfig,
      running: false,
      configDirKey: cfgKey,
      sharedWith: [],
      configPath: `${next.userDataDir}\\.gemini\\config`,
    });
    for (const row of mockStore.matrixRows) {
      if (!row.cells[envTargetKey]) {
        row.cells[envTargetKey] = {
          enabled: false,
          present: false,
          disabledStaged: false,
          mountMode: distro && row.kind === 'skill' ? mockStore.config.defaultWslMountMode : 'copy',
          isSymlink: false,
          symlinkTarget: '',
          managedByExternal: row.origin !== 'library',
          blockedReason: null,
          contentHash: '',
        };
      }
    }

    const opts = syncOptions ?? {
      syncUserSettings: true,
      syncSkills: false,
      syncPlugins: false,
      syncRules: false,
      syncMcp: false,
      syncHooks: false,
    };
    const tplId = templateInstanceId?.trim();
    const kinds: AssetKind[] = [];
    if (opts.syncSkills) kinds.push('skill');
    if (opts.syncPlugins) kinds.push('plugin');
    if (opts.syncRules) kinds.push('rule');
    if (opts.syncMcp) kinds.push('mcp');
    if (opts.syncHooks) kinds.push('hook');
      if (tplId && tplId !== '__none__' && kinds.length > 0) {
      const srcEnvKey = `inst:${tplId}`;
      for (const row of mockStore.matrixRows) {
        if (!kinds.includes(row.kind)) continue;
        const srcCell = row.cells[srcEnvKey];
        if (!srcCell?.enabled) continue;
        applyMockToggle(row.id, envTargetKey, true, srcCell.mountMode, true, srcEnvKey);
      }
    }
    if (shortcutOptions?.createDesktopShortcut || shortcutOptions?.createStartMenuShortcut) {
      mockStore.shortcutsByInstanceId[next.id] = {
        desktopExists: Boolean(shortcutOptions?.createDesktopShortcut),
        startMenuExists: Boolean(shortcutOptions?.createStartMenuShortcut),
      };
    }
  }
  return buildMockInstancesSnapshot();
}

export async function deleteInstance(
  instanceId: string,
  deleteData: boolean,
): Promise<InstancesSnapshot> {
  if (isTauriRuntime()) {
    return invoke<InstancesSnapshot>('delete_instance', { instanceId, deleteData });
  }
  const target = mockStore.config.instances.find((i) => i.id === instanceId);
  if (target && deleteData) {
    delete mockStore.runningByUd[normalizeMockPath(target.userDataDir)];
  }
  mockStore.config.instances = mockStore.config.instances.filter((i) => i.id !== instanceId);
  return buildMockInstancesSnapshot();
}

export async function adoptInstance(running: RunningInstance): Promise<InstancesSnapshot> {
  if (isTauriRuntime()) {
    return invoke<InstancesSnapshot>('adopt_instance', { running });
  }
  const profile: InstanceProfile = {
    id: Math.random().toString(16).slice(2, 10),
    name: running.distro ? `WSL-${running.distro}` : 'Windows-Instance',
    userDataDir: running.userDataDir,
    envPolicy: 'auto-follow',
    preferredDistro: running.distro,
    lastSeenDistro: running.stateDistro || running.distro,
    isolateHome: false,
    isolateUserProfile: false,
    isolateConfig: mockStore.config.defaultIsolateConfig,
    isolateConversations: mockStore.config.defaultIsolateConversations,
    homeDir: '',
    wslHomeDir: '',
    iconPath: '',
    proxy: { mode: 'inherit', url: '', noProxy: '' },
    createdAt: new Date().toISOString(),
  };
  assertNoMockConflict(profile);
  mockStore.config.instances.push(profile);
  mockStore.runningByUd[normalizeMockPath(running.userDataDir)] = { ...running };
  mockStore.unmanaged = mockStore.unmanaged.filter(
    (item) => normalizeMockPath(item.userDataDir) !== normalizeMockPath(running.userDataDir),
  );
  return buildMockInstancesSnapshot();
}

export async function launchInstance(instanceId: string): Promise<InstancesSnapshot> {
  if (isTauriRuntime()) {
    return invoke<InstancesSnapshot>('launch_instance', { instanceId });
  }
  const profile = mockStore.config.instances.find((i) => i.id === instanceId);
  if (!profile) throw new Error(t('bridge.errTargetInstNotFound'));
  const distro =
    profile.envPolicy === 'locked'
      ? profile.preferredDistro
      : profile.lastSeenDistro || profile.preferredDistro;
  mockStore.runningByUd[normalizeMockPath(profile.userDataDir)] = {
    pid: Math.floor(20000 + Math.random() * 25000),
    userDataDir: profile.userDataDir,
    distro,
    stateDistro: distro,
    hasDistroFlag: true,
    cdpPort: String(Math.floor(50000 + Math.random() * 10000)),
    startTime: new Date().toISOString().replace('T', ' ').slice(0, 19),
  };
  return buildMockInstancesSnapshot();
}

export async function stopInstance(instanceId: string): Promise<InstancesSnapshot> {
  if (isTauriRuntime()) {
    return invoke<InstancesSnapshot>('stop_instance', { instanceId });
  }
  const profile = mockStore.config.instances.find((i) => i.id === instanceId);
  if (profile) {
    delete mockStore.runningByUd[normalizeMockPath(profile.userDataDir)];
  }
  return buildMockInstancesSnapshot();
}

export async function syncInstanceEnv(
  instanceId: string,
  action: 'adopt-live' | 'restart-locked',
): Promise<InstancesSnapshot> {
  if (isTauriRuntime()) {
    return invoke<InstancesSnapshot>('sync_instance_env', { instanceId, action });
  }
  const profile = mockStore.config.instances.find((i) => i.id === instanceId);
  if (!profile) throw new Error(t('bridge.errTargetInstNotFound'));
  const key = normalizeMockPath(profile.userDataDir);
  const running = mockStore.runningByUd[key];
  if (action === 'adopt-live' && running) {
    const live = running.stateDistro || running.distro;
    profile.preferredDistro = live;
    profile.lastSeenDistro = live;
  } else if (action === 'restart-locked' && running) {
    running.distro = profile.preferredDistro;
    running.stateDistro = profile.preferredDistro;
    profile.lastSeenDistro = profile.preferredDistro;
  }
  return buildMockInstancesSnapshot();
}

export async function getAssetsMatrix(): Promise<AssetsMatrix> {
  if (isTauriRuntime()) {
    return invoke<AssetsMatrix>('get_assets_matrix');
  }
  return buildMockMatrix(mockStore);
}

function applyMockToggle(
  assetId: string,
  envKey: string,
  enabled: boolean,
  requestedMode?: MountMode,
  overwrite?: boolean,
  sourceEnvKey?: string,
): string | null {
  const row = mockStore.matrixRows.find((r) => r.id === assetId);
  if (!row) return null;
  const target = mockStore.environments.find((e) => e.key === envKey);
  if (!target) return null;
  const prev = row.cells[envKey];
  const srcCell = sourceEnvKey ? row.cells[sourceEnvKey] : undefined;
  const mode: MountMode = requestedMode ?? prev?.mountMode ?? mockStore.config.defaultWslMountMode;
  const isWslSkill = row.kind === 'skill' && target.kind === 'wsl';
  const isMcp = row.kind === 'mcp';
  const isHook = row.kind === 'hook';
  const isRule = row.kind === 'rule';
  const nextHash =
    enabled && (overwrite || !prev?.enabled) && srcCell?.contentHash
      ? srcCell.contentHash
      : prev?.contentHash ?? '';
  const nextCell = {
    enabled,
    present: isMcp || isHook ? enabled || Boolean(prev?.present) : enabled,
    disabledStaged:
      isMcp || isHook
        ? !enabled && Boolean(prev?.present)
        : !enabled && (isRule || (row.kind === 'skill' && mode === 'copy')),
    mountMode: isMcp || isHook || isRule ? 'copy' : mode,
    isSymlink: enabled && isWslSkill && mode === 'symlink',
    symlinkTarget:
      enabled && isWslSkill && mode === 'symlink'
        ? `/mnt/c/Users/32188/AppData/Roaming/AgyEnvManager/library/skills/${row.name}`
        : '',
    managedByExternal: prev?.managedByExternal ?? row.origin !== 'library',
    blockedReason: null,
    contentHash: nextHash,
  };
  for (const peer of mockStore.environments) {
    if (peer.configDirKey === target.configDirKey) {
      row.cells[peer.key] = { ...nextCell };
    }
  }
  if (enabled && isMcp && row.mcpMeta?.transport === 'stdio') {
    if (target.kind === 'wsl' && row.mcpMeta.hasWindowsPath) {
      return t('bridge.warnMcpWinToWsl', { name: row.name, distro: target.distro });
    }
    if (target.kind !== 'wsl' && row.mcpMeta.hasPosixPath) {
      return t('bridge.warnMcpPosixToWin', { name: row.name });
    }
  }
  if (enabled && isHook && row.hookMeta) {
    if (target.kind === 'wsl' && row.hookMeta.hasWindowsPath) {
      return t('bridge.warnHookWinToWsl', { name: row.name, distro: target.distro });
    }
    if (target.kind !== 'wsl' && row.hookMeta.hasPosixPath) {
      return t('bridge.warnHookPosixToWin', { name: row.name });
    }
  }
  return null;
}

export async function toggleAssetEnv(request: ToggleAssetRequest): Promise<AssetsMatrix> {
  if (isTauriRuntime()) {
    return invoke<AssetsMatrix>('toggle_asset_env', { request });
  }
  const row = mockStore.matrixRows.find((r) => r.id === request.assetId);
  if (!row) throw new Error(t('bridge.errTargetAssetNotFound'));
  const warning = applyMockToggle(
    request.assetId,
    request.envKey,
    request.enabled,
    request.mountMode,
    request.overwrite,
    request.sourceEnvKey,
  );
  const next = buildMockMatrix(mockStore);
  if (warning) next.warnings = [warning];
  return next;
}

export async function batchToggleAssets(request: BatchToggleAssetsRequest): Promise<AssetsMatrix> {
  if (isTauriRuntime()) {
    return invoke<AssetsMatrix>('batch_toggle_assets', { request });
  }
  const warnings: string[] = [];
  for (const assetId of request.assetIds) {
    const w = applyMockToggle(
      assetId,
      request.envKey,
      request.enabled,
      request.mountMode,
      request.overwrite,
      request.sourceEnvKey,
    );
    if (w) warnings.push(w);
  }
  const next = buildMockMatrix(mockStore);
  next.warnings = warnings;
  return next;
}

export async function syncTargetAssets(request: SyncTargetAssetsRequest): Promise<AssetsMatrix> {
  if (isTauriRuntime()) {
    return invoke<AssetsMatrix>('sync_target_assets', { request });
  }
  const mode = request.mode ?? 'merge';
  const overwriteExisting = request.overwriteExisting ?? true;
  const warnings: string[] = [];
  for (const row of mockStore.matrixRows) {
    if (request.kinds && request.kinds.length > 0) {
      if (!request.kinds.includes(row.kind)) continue;
    } else if (request.kindFilter && row.kind !== request.kindFilter) {
      continue;
    }
    const srcCell = row.cells[request.sourceEnvKey];
    if (!srcCell) continue;
    const dstCell = row.cells[request.targetEnvKey];
    if (srcCell.enabled) {
      const diff =
        Boolean(srcCell.contentHash) &&
        Boolean(dstCell?.contentHash) &&
        srcCell.contentHash !== dstCell?.contentHash;
      if (!dstCell?.enabled || (overwriteExisting && diff)) {
        const w = applyMockToggle(
          row.id,
          request.targetEnvKey,
          true,
          srcCell.mountMode,
          overwriteExisting && diff,
          request.sourceEnvKey,
        );
        if (w) warnings.push(w);
      }
    } else if (mode === 'mirror' && dstCell?.enabled) {
      const w = applyMockToggle(row.id, request.targetEnvKey, false, srcCell.mountMode);
      if (w) warnings.push(w);
    }
  }
  const next = buildMockMatrix(mockStore);
  next.warnings = warnings;
  return next;
}

export async function getInstanceRemoteControl(
  instanceId: string,
): Promise<RemoteControlSettings> {
  if (isTauriRuntime()) {
    return invoke<RemoteControlSettings>('get_instance_remote_control', { instanceId });
  }
  const target = mockStore.environments.find((e) => e.key === `inst:${instanceId}`);
  if (!target) throw new Error(t('bridge.errInstNotFound', { id: instanceId }));
  const rc = mockStore.remoteControlByConfigKey[target.configDirKey] ?? {
    enabled: false,
    hostname: '',
  };
  return {
    enabled: rc.enabled,
    hostname: rc.hostname,
    configPath: `${target.configPath}\\config.json`,
    sharedWith: [...target.sharedWith],
  };
}

export async function updateInstanceRemoteControl(
  request: UpdateRemoteControlRequest,
): Promise<RemoteControlSettings> {
  if (isTauriRuntime()) {
    return invoke<RemoteControlSettings>('update_instance_remote_control', { request });
  }
  const target = mockStore.environments.find((e) => e.key === `inst:${request.instanceId}`);
  if (!target) throw new Error(t('bridge.errInstNotFound', { id: request.instanceId }));
  const prev = mockStore.remoteControlByConfigKey[target.configDirKey] ?? {
    enabled: false,
    hostname: '',
  };
  const next = {
    enabled: request.enabled,
    hostname: request.hostname.trim() || prev.hostname,
  };
  mockStore.remoteControlByConfigKey[target.configDirKey] = next;
  return {
    enabled: next.enabled,
    hostname: next.hostname,
    configPath: `${target.configPath}\\config.json`,
    sharedWith: [...target.sharedWith],
  };
}

export async function getGlobalInstancePrefs(): Promise<GlobalPrefsState> {
  if (isTauriRuntime()) {
    return invoke<GlobalPrefsState>('get_global_instance_prefs');
  }
  const prefs = mockStore.config.globalInstancePrefs ?? defaultMockGlobalPrefs();
  const primary = resolveMockPrimary(mockStore.config);
  return {
    prefs: { ...prefs },
    resolvedPrimaryId: primary?.id ?? '',
    resolvedPrimaryName: primary?.name ?? '',
  };
}

export async function saveGlobalInstancePrefs(
  prefs: GlobalInstancePrefs,
): Promise<GlobalPrefsSyncResult> {
  if (isTauriRuntime()) {
    return invoke<GlobalPrefsSyncResult>('save_global_instance_prefs', { prefs });
  }
  const nextPrefs: GlobalInstancePrefs = { ...prefs, initialized: true };
  mockStore.config.globalInstancePrefs = nextPrefs;
  const primary = resolveMockPrimary(mockStore.config);
  const primaryId = primary?.id ?? '';
  const runningNeedRestart: string[] = [];

  for (const inst of mockStore.config.instances) {
    const udKey = normalizeMockPath(inst.userDataDir);
    mockStore.appStorageByUd[udKey] = {
      keepComputerAwake: nextPrefs.keepComputerAwake,
      runInBackground: nextPrefs.runInBackground,
      autoCheckForUpdates: expectedMockAutoUpdate(nextPrefs, primaryId, inst.id),
    };
    const cfgKey = resolveMockConfigKey(inst);
    mockStore.notifByConfigKey[cfgKey] = {
      enableNotifications: nextPrefs.enableNotifications,
      enableSounds: nextPrefs.enableSounds,
    };
    if (mockStore.runningByUd[udKey]) {
      runningNeedRestart.push(inst.name);
    }
  }

  return {
    prefs: { ...nextPrefs },
    resolvedPrimaryId: primaryId,
    resolvedPrimaryName: primary?.name ?? '',
    syncedInstances: mockStore.config.instances.length,
    runningNeedRestart,
    warnings: [],
  };
}

export async function getInstancePrefsStatus(
  instanceId: string,
): Promise<InstancePrefsStatus> {
  if (isTauriRuntime()) {
    return invoke<InstancePrefsStatus>('get_instance_prefs_status', { instanceId });
  }
  return computeMockInstancePrefsStatus(instanceId);
}

export async function syncInstancePrefs(
  instanceId: string,
  templateInstanceId?: string | null,
): Promise<SyncInstancePrefsResult> {
  if (isTauriRuntime()) {
    return invoke<SyncInstancePrefsResult>('sync_instance_prefs', {
      instanceId,
      templateInstanceId: templateInstanceId ?? null,
    });
  }
  const profile = mockStore.config.instances.find((i) => i.id === instanceId);
  if (!profile) throw new Error(t('bridge.errInstNotFound', { id: instanceId }));
  const prefs = mockStore.config.globalInstancePrefs ?? defaultMockGlobalPrefs();
  const primary = resolveMockPrimary(mockStore.config);
  const udKey = normalizeMockPath(profile.userDataDir);
  mockStore.appStorageByUd[udKey] = {
    keepComputerAwake: prefs.keepComputerAwake,
    runInBackground: prefs.runInBackground,
    autoCheckForUpdates: expectedMockAutoUpdate(prefs, primary?.id ?? '', profile.id),
  };
  const cfgKey = resolveMockConfigKey(profile);
  mockStore.notifByConfigKey[cfgKey] = {
    enableNotifications: prefs.enableNotifications,
    enableSounds: prefs.enableSounds,
  };
  const hasTemplate =
    Boolean(templateInstanceId) &&
    templateInstanceId !== '__none__' &&
    templateInstanceId !== instanceId;
  return {
    status: computeMockInstancePrefsStatus(instanceId),
    runningNeedRestart: Boolean(mockStore.runningByUd[udKey]),
    inheritedKeys: hasTemplate ? 6 : 0,
  };
}

function applyMockIngest(row: MockStore['matrixRows'][number]): void {
  row.origin = 'library';
  if (row.kind === 'mcp') {
    row.sourcePath = `${mockStore.config.libraryRoot}\\mcp\\${row.name}.json`;
  } else if (row.kind === 'hook') {
    row.sourcePath = `${mockStore.config.libraryRoot}\\hooks\\${row.name}.json`;
  } else if (row.kind === 'rule') {
    row.sourcePath = `${mockStore.config.libraryRoot}\\rules\\${row.name.replace('/', '\\')}`;
  } else {
    const folder = row.kind === 'skill' ? 'skills' : 'plugins';
    row.sourcePath = `${mockStore.config.libraryRoot}\\${folder}\\${row.name}`;
  }
  for (const key of Object.keys(row.cells)) {
    row.cells[key].managedByExternal = false;
  }
}

export async function ingestAssetToLibrary(
  assetId: string,
  sourceEnvKey?: string | null,
): Promise<AssetsMatrix> {
  if (isTauriRuntime()) {
    return invoke<AssetsMatrix>('ingest_asset_to_library', {
      assetId,
      sourceEnvKey: sourceEnvKey ?? null,
    });
  }
  const row = mockStore.matrixRows.find((r) => r.id === assetId);
  if (!row) throw new Error(t('bridge.errTargetAssetNotFound'));
  applyMockIngest(row);
  return buildMockMatrix(mockStore);
}

export async function ingestAllExternalToLibrary(): Promise<AssetsMatrix> {
  if (isTauriRuntime()) {
    return invoke<AssetsMatrix>('ingest_all_external_to_library');
  }
  for (const row of mockStore.matrixRows) {
    if (row.origin === 'external') {
      applyMockIngest(row);
    }
  }
  return buildMockMatrix(mockStore);
}

export async function listConversations(
  envKey?: string,
  query?: string,
): Promise<ConversationSummary[]> {
  if (isTauriRuntime()) {
    return invoke<ConversationSummary[]>('list_conversations', {
      envKey: envKey && envKey !== 'all' ? envKey : null,
      query: query?.trim() ? query.trim() : null,
    });
  }
  const q = query?.trim().toLowerCase() ?? '';
  return mockStore.conversations
    .map((c) => ({ ...c.summary }))
    .filter((s) => (!envKey || envKey === 'all' ? true : s.envKey === envKey))
    .filter((s) =>
      !q
        ? true
        : s.title.toLowerCase().includes(q) ||
          s.summary.toLowerCase().includes(q) ||
          s.id.toLowerCase().includes(q),
    )
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export async function getConversationDetail(
  envKey: string,
  conversationId: string,
): Promise<ConversationDetail> {
  if (isTauriRuntime()) {
    return invoke<ConversationDetail>('get_conversation_detail', { envKey, conversationId });
  }
  const found = mockStore.conversations.find(
    (c) => c.summary.envKey === envKey && c.summary.id === conversationId,
  );
  if (!found) throw new Error(t('bridge.errConvNotFound'));
  return {
    summary: { ...found.summary },
    messages: found.messages.map((m) => ({ ...m })),
    artifacts: found.artifacts.map((a) => ({ ...a })),
  };
}

export async function exportConversationMarkdown(
  envKey: string,
  conversationId: string,
  targetPath: string,
): Promise<string> {
  if (isTauriRuntime()) {
    return invoke<string>('export_conversation_markdown', {
      envKey,
      conversationId,
      targetPath,
    });
  }
  return targetPath;
}

export async function openPathInExplorer(path: string): Promise<void> {
  if (isTauriRuntime()) {
    return invoke<void>('open_path_in_explorer', { path });
  }
  // Preview mode no-op
}

export async function updateSettings(patch: AppSettingsPatch): Promise<AppConfig> {
  if (isTauriRuntime()) {
    return invoke<AppConfig>('update_settings', { patch });
  }
  mockStore.config = {
    ...mockStore.config,
    ...patch,
  };
  return { ...mockStore.config, instances: [...mockStore.config.instances] };
}

export async function getProxyDiagnostics(distro?: string | null): Promise<ProxyDiagnostics> {
  if (isTauriRuntime()) {
    return invoke<ProxyDiagnostics>('get_proxy_diagnostics', { distro: distro ?? null });
  }
  const sysUrl = 'http://127.0.0.1:7897';
  const proxyCfg = mockStore.config.proxy ?? {
    mode: 'system' as const,
    url: '',
    noProxy: 'localhost,127.0.0.1,::1',
    autoAdaptWslNat: true,
  };
  const reqDistro = distro?.trim() || '';
  const gw = reqDistro ? '172.17.48.1' : null;
  const baseUrl =
    proxyCfg.mode === 'direct' ? '' : proxyCfg.mode === 'custom' ? proxyCfg.url.trim() : sysUrl;
  const effectiveUrl =
    reqDistro && proxyCfg.autoAdaptWslNat && baseUrl.includes('127.0.0.1') && gw
      ? baseUrl.replace('127.0.0.1', gw)
      : baseUrl;
  return {
    systemProxyUrl: sysUrl,
    systemProxySource: 'wininet',
    wslNetworkingMode: 'nat',
    wslAutoProxy: true,
    wslConfigExists: false,
    wslGatewayIp: gw,
    effectiveUrl,
  };
}

export async function testProxyConnection(request: TestProxyRequest): Promise<ProxyTestResult> {
  if (isTauriRuntime()) {
    return invoke<ProxyTestResult>('test_proxy_connection', { request });
  }
  const distro = request.distro?.trim() || '';
  const gw = distro ? '172.17.48.1' : null;
  const rawUrl =
    request.mode === 'direct'
      ? ''
      : request.mode === 'custom'
        ? request.url.trim()
        : 'http://127.0.0.1:7897';
  if (request.mode === 'custom' && !rawUrl) {
    throw new Error(t('proxy.errUrlRequired'));
  }
  const effectiveUrl =
    distro && request.autoAdaptWslNat && gw
      ? rawUrl.replace(/127\.0\.0\.1|localhost/i, gw)
      : rawUrl;
  const isDirect = request.mode === 'direct';
  const latency = isDirect ? 2100 : distro ? 185 : 120;
  return {
    ok: !isDirect,
    verdict: isDirect ? 'fail' : 'ok',
    latencyMs: latency,
    effectiveUrl,
    targetUrl: 'https://cloudcode-pa.googleapis.com/',
    statusCode: isDirect ? null : 204,
    antigravityReachable: !isDirect,
    antigravityStatusCode: isDirect ? null : 404,
    antigravityLatencyMs: isDirect ? null : latency,
    regionCode: isDirect ? null : 'US',
    regionStatus: isDirect ? 'unknown' : 'supported',
    regionSource: isDirect ? '' : 'youtube',
    message: isDirect ? 'HTTP timeout (direct preview)' : 'Antigravity HTTP 404 · 连接正常',
    hint: isDirect ? t('proxy.previewDirectHint') : '',
    wslNetworkingMode: 'nat',
    wslGatewayIp: gw,
  };
}

export async function exportConfigBundle(
  targetPath: string,
  includeLibraryAssets: boolean,
): Promise<BundleResult> {
  if (isTauriRuntime()) {
    return invoke<BundleResult>('export_config_bundle', { targetPath, includeLibraryAssets });
  }
  return {
    path: targetPath,
    instanceCount: mockStore.config.instances.length,
    assetCount: mockStore.matrixRows.filter((r) => r.origin === 'library').length,
    includedFiles: includeLibraryAssets,
  };
}

export async function importConfigBundle(sourcePath: string): Promise<BootstrapState> {
  if (isTauriRuntime()) {
    return invoke<BootstrapState>('import_config_bundle', { sourcePath });
  }
  void sourcePath;
  return getBootstrapState();
}

export async function exitManager(): Promise<void> {
  if (isTauriRuntime()) {
    return invoke<void>('exit_manager');
  }
}

export async function pickDirectory(defaultPath?: string): Promise<string | null> {
  if (isTauriRuntime()) {
    const selected = await open({ directory: true, multiple: false, defaultPath });
    return typeof selected === 'string' ? selected : null;
  }
  const entered = window.prompt(t('dialog.promptDir'), defaultPath ?? '');
  return entered?.trim() ? entered.trim() : null;
}

export async function pickExecutable(defaultPath?: string): Promise<string | null> {
  if (isTauriRuntime()) {
    const selected = await open({
      multiple: false,
      defaultPath,
      filters: [{ name: t('dialog.exeFilter'), extensions: ['exe'] }],
    });
    return typeof selected === 'string' ? selected : null;
  }
  const entered = window.prompt(t('dialog.promptExe'), defaultPath ?? '');
  return entered?.trim() ? entered.trim() : null;
}

export async function pickIconFile(defaultPath?: string): Promise<string | null> {
  if (isTauriRuntime()) {
    const selected = await open({
      multiple: false,
      defaultPath,
      filters: [{ name: t('dialog.iconFilter'), extensions: ['png', 'ico'] }],
    });
    return typeof selected === 'string' ? selected : null;
  }
  const entered = window.prompt(t('dialog.promptIcon'), defaultPath ?? '');
  return entered?.trim() ? entered.trim() : null;
}

export async function getInstanceShortcuts(instanceId: string): Promise<ShortcutStatus> {
  if (isTauriRuntime()) {
    return invoke<ShortcutStatus>('get_instance_shortcuts', { instanceId });
  }
  const rec = mockStore.shortcutsByInstanceId[instanceId] ?? {
    desktopExists: false,
    startMenuExists: false,
  };
  return {
    desktopExists: rec.desktopExists,
    startMenuExists: rec.startMenuExists,
    desktopPath: `C:\\Users\\32188\\Desktop\\${instanceId}.lnk`,
    startMenuPath: `C:\\Users\\32188\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Antigravity 实例\\${instanceId}.lnk`,
  };
}

export async function createInstanceShortcut(
  instanceId: string,
  target: 'desktop' | 'start-menu',
): Promise<ShortcutStatus> {
  if (isTauriRuntime()) {
    return invoke<ShortcutStatus>('create_instance_shortcut', { instanceId, target });
  }
  const cur = mockStore.shortcutsByInstanceId[instanceId] ?? {
    desktopExists: false,
    startMenuExists: false,
  };
  mockStore.shortcutsByInstanceId[instanceId] = {
    desktopExists: target === 'desktop' ? true : cur.desktopExists,
    startMenuExists: target === 'start-menu' ? true : cur.startMenuExists,
  };
  return getInstanceShortcuts(instanceId);
}

export async function removeInstanceShortcut(
  instanceId: string,
  target: 'desktop' | 'start-menu',
): Promise<ShortcutStatus> {
  if (isTauriRuntime()) {
    return invoke<ShortcutStatus>('remove_instance_shortcut', { instanceId, target });
  }
  const cur = mockStore.shortcutsByInstanceId[instanceId] ?? {
    desktopExists: false,
    startMenuExists: false,
  };
  mockStore.shortcutsByInstanceId[instanceId] = {
    desktopExists: target === 'desktop' ? false : cur.desktopExists,
    startMenuExists: target === 'start-menu' ? false : cur.startMenuExists,
  };
  return getInstanceShortcuts(instanceId);
}

export async function focusInstance(instanceId: string): Promise<boolean> {
  if (isTauriRuntime()) {
    return invoke<boolean>('focus_instance', { instanceId });
  }
  const inst = mockStore.config.instances.find((i) => i.id === instanceId);
  if (!inst) throw new Error(t('bridge.errTargetInstNotFound'));
  const running = mockStore.runningByUd[normalizeMockPath(inst.userDataDir)];
  if (!running) throw new Error(t('bridge.errInstNotRunning'));
  return true;
}

export async function restartInstance(instanceId: string): Promise<InstancesSnapshot> {
  if (isTauriRuntime()) {
    return invoke<InstancesSnapshot>('restart_instance', { instanceId });
  }
  const inst = mockStore.config.instances.find((i) => i.id === instanceId);
  if (!inst) throw new Error(t('bridge.errTargetInstNotFound'));
  const key = normalizeMockPath(inst.userDataDir);
  const existing = mockStore.runningByUd[key];
  mockStore.runningByUd[key] = {
    pid: existing ? existing.pid + 1 : 9000 + Math.floor(Math.random() * 900),
    userDataDir: inst.userDataDir,
    distro: inst.preferredDistro,
    stateDistro: inst.preferredDistro,
    hasDistroFlag: Boolean(inst.preferredDistro),
    cdpPort: existing?.cdpPort || '10820',
    startTime: new Date().toISOString(),
  };
  return buildMockInstancesSnapshot();
}

export async function previewInstanceIcon(
  iconMode: IconMode,
  _iconPath: string,
  distro: string,
): Promise<string> {
  if (isTauriRuntime()) {
    return invoke<string>('preview_instance_icon', { iconMode, iconPath: _iconPath, distro });
  }
  const badgeColor = !distro.trim()
    ? '#0078D4'
    : distro.toLowerCase().includes('arch')
      ? '#1793D1'
      : distro.toLowerCase().includes('ubuntu')
        ? '#E95420'
        : '#3B82F6';
  const showBadge = iconMode === 'auto' || iconMode === 'custom-badge';
  const svg = iconMode === 'custom-full'
    ? `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect x="6" y="6" width="52" height="52" rx="14" fill="${badgeColor}"/><circle cx="32" cy="32" r="14" fill="#fff" opacity="0.9"/></svg>`
    : `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><path d="M31 8 C20 20 12 42 8 54 C14 54 20 44 31 44 C42 44 48 54 54 54 C50 42 42 20 31 8 Z" fill="#0369A1"/>${showBadge ? `<circle cx="46" cy="46" r="15" fill="${badgeColor}" stroke="#ffffff" stroke-width="3"/>` : ''}</svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

export async function getAutostartEnabled(): Promise<boolean> {
  if (isTauriRuntime()) {
    return invoke<boolean>('get_autostart_enabled');
  }
  return mockAutostartEnabled;
}

export async function setAutostartEnabled(enabled: boolean): Promise<boolean> {
  if (isTauriRuntime()) {
    return invoke<boolean>('set_autostart_enabled', { enabled });
  }
  mockAutostartEnabled = enabled;
  return mockAutostartEnabled;
}

export async function dismissGuardWarning(instanceId: string): Promise<AssetsMatrix> {
  if (isTauriRuntime()) {
    return invoke<AssetsMatrix>('dismiss_guard_warning', { instanceId });
  }
  const cur = mockStore.config.dismissedGuardWarnings ?? [];
  if (!cur.includes(instanceId)) {
    mockStore.config.dismissedGuardWarnings = [...cur, instanceId];
  }
  return buildMockMatrix(mockStore);
}

export async function pickSaveFile(
  defaultName: string,
  extension: string,
  filterName: string,
): Promise<string | null> {
  if (isTauriRuntime()) {
    const selected = await save({
      defaultPath: defaultName,
      filters: [{ name: filterName, extensions: [extension] }],
    });
    return selected ?? null;
  }
  return defaultName;
}

export async function pickOpenBundleFile(): Promise<string | null> {
  if (isTauriRuntime()) {
    const selected = await open({
      multiple: false,
      filters: [{ name: t('dialog.bundleFilter'), extensions: ['zip', 'json'] }],
    });
    return typeof selected === 'string' ? selected : null;
  }
  return 'agy-backup.zip';
}

export async function subscribeInstancesUpdated(
  cb: (snapshot: InstancesSnapshot) => void,
): Promise<() => void> {
  if (!isTauriRuntime()) return () => {};
  return listen<InstancesSnapshot>('instances-updated', (event) => cb(event.payload));
}

export async function subscribeEnvSwitched(
  cb: (evt: EnvSwitchedEvent) => void,
): Promise<() => void> {
  if (!isTauriRuntime()) return () => {};
  return listen<EnvSwitchedEvent>('env-switched', (event) => cb(event.payload));
}

export async function getAppMetaInfo(): Promise<AppMetaInfo> {
  if (isTauriRuntime()) {
    return invoke<AppMetaInfo>('get_app_meta_info');
  }
  return {
    appName: t('app.title'),
    version: typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '0.2.0',
    gitCommit: '29e41b2',
    gitCommitDate: '2026-12-27',
    buildDate: '2026-12-27',
    tauriVersion: '2.2.0',
    rustcVersion: '1.84.0',
    osInfo: 'Windows 11 Preview · x86_64',
    author: 'Suhoiyis',
    repoUrl: 'https://github.com/Suhoiyis/agy-env-manager',
    issuesUrl: 'https://github.com/Suhoiyis/agy-env-manager/issues/new',
    licenseName: 'MIT',
    configDir: 'C:\\Users\\32188\\AppData\\Roaming\\AgyEnvManager',
    profilesRoot: mockStore.config.profilesRoot,
    libraryRoot: mockStore.config.libraryRoot,
  };
}

export async function openExternalUrl(url: string): Promise<void> {
  const trimmed = url.trim();
  if (!trimmed || trimmed.length > 4096 || !trimmed.startsWith('https://') || /[\s\x00-\x1f]/.test(trimmed)) {
    throw new Error(t('bridge.errInvalidUrl'));
  }
  if (isTauriRuntime()) {
    return invoke<void>('open_external_url', { url: trimmed });
  }
  if (typeof window !== 'undefined' && typeof window.open === 'function') {
    window.open(trimmed, '_blank', 'noopener,noreferrer');
  }
}

export async function getProcessExplorer(): Promise<ProcessExplorerSnapshot> {
  if (isTauriRuntime()) {
    return invoke<ProcessExplorerSnapshot>('get_process_explorer');
  }
  const now = new Date();
  const collectedAt = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}`;
  const mb = (n: number) => n * 1024 * 1024;
  const entries: ProcessExplorerSnapshot['entries'] = [
    {
      id: 'manager',
      kind: 'manager',
      name: 'AGY 环境管理器（自身）',
      instanceId: null,
      distro: '',
      pid: 12040,
      cdpPort: '',
      startTime: '2026-12-27 04:00:00',
      memoryBytes: mb(86),
      processCount: 4,
      children: [
        { pid: 12088, name: 'msedgewebview2.exe', role: 'WebView2 渲染', memoryBytes: mb(48) },
        { pid: 12040, name: 'agy-env-manager.exe', role: '管理器主进程', memoryBytes: mb(18) },
        { pid: 12104, name: 'msedgewebview2.exe', role: 'WebView2 GPU', memoryBytes: mb(14) },
        { pid: 12120, name: 'msedgewebview2.exe', role: 'WebView2 工具', memoryBytes: mb(6) },
      ],
    },
  ];
  for (const inst of mockStore.config.instances) {
    const ri = mockStore.runningByUd[normalizeMockPath(inst.userDataDir)];
    if (!ri) continue;
    const baseMem = 340 + (ri.pid % 90);
    entries.push({
      id: `pid:${ri.pid}`,
      kind: 'instance',
      name: inst.name,
      instanceId: inst.id,
      distro: ri.stateDistro || ri.distro,
      pid: ri.pid,
      cdpPort: ri.cdpPort,
      startTime: ri.startTime,
      memoryBytes: mb(baseMem),
      processCount: 4,
      children: [
        { pid: ri.pid + 12, name: 'Antigravity.exe', role: '渲染进程', memoryBytes: mb(Math.round(baseMem * 0.56)) },
        { pid: ri.pid, name: 'Antigravity.exe', role: '主进程', memoryBytes: mb(Math.round(baseMem * 0.22)) },
        { pid: ri.pid + 24, name: 'Antigravity.exe', role: 'GPU 进程', memoryBytes: mb(Math.round(baseMem * 0.14)) },
        { pid: ri.pid + 39, name: 'Antigravity.exe', role: '语言服务 / Sidecar', memoryBytes: mb(Math.round(baseMem * 0.08)) },
      ],
    });
  }
  for (const ri of mockStore.unmanaged) {
    entries.push({
      id: `pid:${ri.pid}`,
      kind: 'unmanaged',
      name: ri.distro ? `未纳管 WSL-${ri.distro} (PID ${ri.pid})` : `未纳管实例 (PID ${ri.pid})`,
      instanceId: null,
      distro: ri.stateDistro || ri.distro,
      pid: ri.pid,
      cdpPort: ri.cdpPort,
      startTime: ri.startTime,
      memoryBytes: mb(220),
      processCount: 2,
      children: [
        { pid: ri.pid + 8, name: 'Antigravity.exe', role: '渲染进程', memoryBytes: mb(148) },
        { pid: ri.pid, name: 'Antigravity.exe', role: '主进程', memoryBytes: mb(72) },
      ],
    });
  }
  return {
    collectedAt,
    totalMemoryBytes: entries.reduce((sum, e) => sum + e.memoryBytes, 0),
    entries,
  };
}

export async function resolveCloseRequest(
  action: 'minimize-to-tray' | 'exit',
  remember: boolean,
): Promise<AppConfig> {
  if (isTauriRuntime()) {
    return invoke<AppConfig>('resolve_close_request', { action, remember });
  }
  if (remember) {
    mockStore.config.closeBehavior = action;
  }
  return { ...mockStore.config, instances: [...mockStore.config.instances] };
}

export async function subscribeCloseRequested(cb: () => void): Promise<() => void> {
  if (isTauriRuntime()) {
    return listen<void>('app://close-requested', () => cb());
  }
  previewCloseListeners.add(cb);
  return () => {
    previewCloseListeners.delete(cb);
  };
}

export async function minimizeMainWindow(): Promise<void> {
  if (!isTauriRuntime()) return;
  await getCurrentWindow().minimize();
}

export async function toggleMaximizeMainWindow(): Promise<void> {
  if (!isTauriRuntime()) return;
  await getCurrentWindow().toggleMaximize();
}

export async function isMainWindowMaximized(): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  return getCurrentWindow().isMaximized();
}

export async function closeMainWindow(): Promise<void> {
  if (isTauriRuntime()) {
    await getCurrentWindow().close();
    return;
  }
  if ((mockStore.config.closeBehavior ?? 'ask') === 'ask') {
    previewCloseListeners.forEach((fn) => fn());
  }
}

export async function subscribeWindowResized(cb: () => void): Promise<() => void> {
  if (!isTauriRuntime()) return () => {};
  return getCurrentWindow().onResized(() => cb());
}
