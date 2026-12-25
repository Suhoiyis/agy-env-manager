import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { open, save } from '@tauri-apps/plugin-dialog';
import type {
  AppConfig,
  AppSettingsPatch,
  AssetsMatrix,
  BatchToggleAssetsRequest,
  BootstrapState,
  BundleResult,
  ConversationDetail,
  ConversationSummary,
  EnvSwitchedEvent,
  InstanceProfile,
  InstanceViewItem,
  InstancesSnapshot,
  MountMode,
  RemoteControlSettings,
  RunningInstance,
  SyncTargetAssetsRequest,
  ToggleAssetRequest,
  UpdateRemoteControlRequest,
} from '../types/models';
import {
  buildMockMatrix,
  createInitialMockStore,
  normalizeMockPath,
  type MockStore,
} from './mockData';

export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

let mockStore: MockStore = createInitialMockStore();

export function resetMockStoreForTests(): void {
  mockStore = createInitialMockStore();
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
  if (!candUd) throw new Error('User Data 目录不能为空');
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
    throw new Error('隔离 Home 目录不能设置为系统默认用户目录');
  }
  if (needsIsolatedDir && isWsl && candWslHome) {
    if (!candWslHome.startsWith('/') || candWslHome === '/' || candWslHome === '/root') {
      throw new Error('WSL 隔离目录必须是合法的 Linux 绝对路径，且不能为 / 或 /root');
    }
  }

  for (const existing of mockStore.config.instances) {
    if (ignoreId && existing.id === ignoreId) continue;
    if (normalizeMockPath(existing.userDataDir) === candUd) {
      throw new Error(`User Data 目录与实例 "${existing.name}" 冲突`);
    }
    const existingNeedsDir =
      existing.isolateHome && (existing.isolateConfig || existing.isolateConversations);
    if (
      candHome &&
      existingNeedsDir &&
      !existing.preferredDistro.trim() &&
      normalizeMockPath(existing.homeDir) === candHome
    ) {
      throw new Error(`隔离 Home 目录与实例 "${existing.name}" 冲突`);
    }
    if (
      candWslHome &&
      existingNeedsDir &&
      existing.preferredDistro.trim().toLowerCase() === candidate.preferredDistro.trim().toLowerCase() &&
      existing.wslHomeDir?.trim().replace(/\\/g, '/').replace(/\/+$/, '') === candWslHome
    ) {
      throw new Error(`WSL 隔离目录与同发行版实例 "${existing.name}" 冲突`);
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

export async function saveInstance(profile: InstanceProfile): Promise<InstancesSnapshot> {
  if (isTauriRuntime()) {
    return invoke<InstancesSnapshot>('save_instance', { profile });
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
  if (!profile) throw new Error('未找到目标实例');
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
  if (!profile) throw new Error('未找到目标实例');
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
): void {
  const row = mockStore.matrixRows.find((r) => r.id === assetId);
  if (!row) return;
  const target = mockStore.environments.find((e) => e.key === envKey);
  if (!target) return;
  const prev = row.cells[envKey];
  const mode: MountMode = requestedMode ?? prev?.mountMode ?? mockStore.config.defaultWslMountMode;
  const isWslSkill = row.kind === 'skill' && target.kind === 'wsl';
  const nextCell = {
    enabled,
    present: enabled,
    disabledStaged: !enabled && row.kind === 'skill' && mode === 'copy',
    mountMode: mode,
    isSymlink: enabled && isWslSkill && mode === 'symlink',
    symlinkTarget:
      enabled && isWslSkill && mode === 'symlink'
        ? `/mnt/c/Users/32188/AppData/Roaming/AgyEnvManager/library/skills/${row.name}`
        : '',
    managedByExternal: prev?.managedByExternal ?? false,
    blockedReason: null,
  };
  for (const peer of mockStore.environments) {
    if (peer.configDirKey === target.configDirKey) {
      row.cells[peer.key] = { ...nextCell };
    }
  }
}

export async function toggleAssetEnv(request: ToggleAssetRequest): Promise<AssetsMatrix> {
  if (isTauriRuntime()) {
    return invoke<AssetsMatrix>('toggle_asset_env', { request });
  }
  const row = mockStore.matrixRows.find((r) => r.id === request.assetId);
  if (!row) throw new Error('未找到目标资产');
  applyMockToggle(request.assetId, request.envKey, request.enabled, request.mountMode);
  return buildMockMatrix(mockStore);
}

export async function batchToggleAssets(request: BatchToggleAssetsRequest): Promise<AssetsMatrix> {
  if (isTauriRuntime()) {
    return invoke<AssetsMatrix>('batch_toggle_assets', { request });
  }
  for (const assetId of request.assetIds) {
    applyMockToggle(assetId, request.envKey, request.enabled, request.mountMode);
  }
  return buildMockMatrix(mockStore);
}

export async function syncTargetAssets(request: SyncTargetAssetsRequest): Promise<AssetsMatrix> {
  if (isTauriRuntime()) {
    return invoke<AssetsMatrix>('sync_target_assets', { request });
  }
  for (const row of mockStore.matrixRows) {
    if (request.kindFilter && row.kind !== request.kindFilter) continue;
    const srcCell = row.cells[request.sourceEnvKey];
    if (!srcCell) continue;
    applyMockToggle(row.id, request.targetEnvKey, srcCell.enabled, srcCell.mountMode);
  }
  return buildMockMatrix(mockStore);
}

export async function getInstanceRemoteControl(
  instanceId: string,
): Promise<RemoteControlSettings> {
  if (isTauriRuntime()) {
    return invoke<RemoteControlSettings>('get_instance_remote_control', { instanceId });
  }
  const target = mockStore.environments.find((e) => e.key === `inst:${instanceId}`);
  if (!target) throw new Error(`未找到实例：${instanceId}`);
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
  if (!target) throw new Error(`未找到实例：${request.instanceId}`);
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

export async function ingestAssetToLibrary(assetId: string): Promise<AssetsMatrix> {
  if (isTauriRuntime()) {
    return invoke<AssetsMatrix>('ingest_asset_to_library', { assetId });
  }
  const row = mockStore.matrixRows.find((r) => r.id === assetId);
  if (!row) throw new Error('未找到目标资产');
  row.origin = 'library';
  const folder = row.kind === 'skill' ? 'skills' : 'plugins';
  row.sourcePath = `${mockStore.config.libraryRoot}\\${folder}\\${row.name}`;
  for (const key of Object.keys(row.cells)) {
    row.cells[key].managedByExternal = false;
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
  if (!found) throw new Error('未找到对应会话记录');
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
  const entered = window.prompt('请输入目录路径（浏览器预览模式）：', defaultPath ?? '');
  return entered?.trim() ? entered.trim() : null;
}

export async function pickExecutable(defaultPath?: string): Promise<string | null> {
  if (isTauriRuntime()) {
    const selected = await open({
      multiple: false,
      defaultPath,
      filters: [{ name: '可执行文件', extensions: ['exe'] }],
    });
    return typeof selected === 'string' ? selected : null;
  }
  const entered = window.prompt('请输入 Antigravity.exe 路径（浏览器预览模式）：', defaultPath ?? '');
  return entered?.trim() ? entered.trim() : null;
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
      filters: [{ name: '配置备份包', extensions: ['zip', 'json'] }],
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
