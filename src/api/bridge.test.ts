import { beforeEach, describe, expect, it } from 'vitest';
import {
  adoptInstance,
  batchToggleAssets,
  getAssetsMatrix,
  getBootstrapState,
  getConversationDetail,
  getInstanceRemoteControl,
  ingestAssetToLibrary,
  listConversations,
  resetMockStoreForTests,
  saveInstance,
  syncInstanceEnv,
  syncTargetAssets,
  toggleAssetEnv,
  updateInstanceRemoteControl,
  updateSettings,
} from './bridge';

describe('IPC bridge (preview fallback)', () => {
  beforeEach(() => {
    resetMockStoreForTests();
  });

  it('loads bootstrap state with managed and unmanaged instances', async () => {
    const boot = await getBootstrapState();
    expect(boot.isPreviewMode).toBe(true);
    expect(boot.instances.managed.length).toBe(2);
    expect(boot.instances.unmanaged.length).toBe(1);
    expect(boot.instances.wslDistros).toEqual(['Ubuntu', 'archlinux']);
  });

  it('adopts an unmanaged running instance', async () => {
    const boot = await getBootstrapState();
    const target = boot.instances.unmanaged[0];
    const next = await adoptInstance(target);
    expect(next.unmanaged.length).toBe(0);
    expect(next.managed.length).toBe(3);
  });

  it('rejects duplicate userDataDir, default Windows HOME, and duplicate WSL isolation dir', async () => {
    await expect(
      saveInstance({
        id: '',
        name: 'Dup',
        userDataDir: 'd:\\appdata\\roaming\\antigravity\\',
        envPolicy: 'auto-follow',
        preferredDistro: '',
        lastSeenDistro: '',
        isolateHome: false,
        isolateUserProfile: false,
        isolateConfig: true,
        isolateConversations: true,
        homeDir: '',
        wslHomeDir: '',
        iconPath: '',
        createdAt: '',
      }),
    ).rejects.toThrow(/冲突/);

    await expect(
      saveInstance({
        id: '',
        name: 'BadHome',
        userDataDir: 'D:\\AGY-Profiles\\Unique',
        envPolicy: 'auto-follow',
        preferredDistro: '',
        lastSeenDistro: '',
        isolateHome: true,
        isolateUserProfile: true,
        isolateConfig: true,
        isolateConversations: true,
        homeDir: 'C:\\Users\\32188',
        wslHomeDir: '',
        iconPath: '',
        createdAt: '',
      }),
    ).rejects.toThrow(/系统默认/);

    await saveInstance({
      id: '',
      name: 'Ubuntu-1',
      userDataDir: 'D:\\AGY-Profiles\\U1',
      envPolicy: 'locked',
      preferredDistro: 'Ubuntu',
      lastSeenDistro: 'Ubuntu',
      isolateHome: true,
      isolateUserProfile: false,
      isolateConfig: true,
      isolateConversations: false,
      homeDir: '',
      wslHomeDir: '/home/ikun/.agy-instances/u1',
      iconPath: '',
      createdAt: '',
    });

    await expect(
      saveInstance({
        id: '',
        name: 'Ubuntu-2',
        userDataDir: 'D:\\AGY-Profiles\\U2',
        envPolicy: 'locked',
        preferredDistro: 'Ubuntu',
        lastSeenDistro: 'Ubuntu',
        isolateHome: true,
        isolateUserProfile: false,
        isolateConfig: true,
        isolateConversations: true,
        homeDir: '',
        wslHomeDir: '/home/ikun/.agy-instances/u1/',
        iconPath: '',
        createdAt: '',
      }),
    ).rejects.toThrow(/冲突/);
  });

  it('persists default multi-instance isolation preferences in settings', async () => {
    const updated = await updateSettings({
      defaultIsolateConfig: true,
      defaultIsolateConversations: false,
      defaultIsolateUserProfile: false,
    });
    expect(updated.defaultIsolateConfig).toBe(true);
    expect(updated.defaultIsolateConversations).toBe(false);
    expect(updated.defaultIsolateUserProfile).toBe(false);
  });

  it('reads and updates per-instance remote control settings with shared config sync', async () => {
    const initial = await getInstanceRemoteControl('a1b2c3d4');
    expect(initial.enabled).toBe(false);
    expect(initial.hostname).toBe('genshin-impact-roving-ember');
    expect(initial.sharedWith).toContain('WSL-Ubuntu');

    const updated = await updateInstanceRemoteControl({
      instanceId: 'a1b2c3d4',
      enabled: true,
      hostname: 'WSL-Arch-Main',
    });
    expect(updated.enabled).toBe(true);
    expect(updated.hostname).toBe('WSL-Arch-Main');

    const peer = await getInstanceRemoteControl('e5f6g7h8');
    expect(peer.enabled).toBe(true);
    expect(peer.hostname).toBe('WSL-Arch-Main');
  });

  it('syncs a locked instance that drifted from its preferred distro', async () => {
    const boot = await getBootstrapState();
    const ubuntu = boot.instances.managed.find((i) => i.profile.name === 'WSL-Ubuntu')!;
    expect(ubuntu.envMismatch).toBe(true);
    const updated = await syncInstanceEnv(ubuntu.profile.id, 'adopt-live');
    const after = updated.managed.find((i) => i.profile.id === ubuntu.profile.id)!;
    expect(after.envMismatch).toBe(false);
    expect(after.profile.preferredDistro).toBe('archlinux');
  });

  it('allows enabling agy-powertools on WSL and supports batch toggle and target sync', async () => {
    const enabled = await toggleAssetEnv({
      assetId: 'plugin:agy-powertools',
      envKey: 'wsl:Ubuntu',
      enabled: true,
    });
    const pt = enabled.rows.find((r) => r.id === 'plugin:agy-powertools')!;
    expect(pt.cells['wsl:Ubuntu'].enabled).toBe(true);

    const matrix = await ingestAssetToLibrary('skill:agent-browser');
    expect(matrix.rows.find((r) => r.id === 'skill:agent-browser')!.origin).toBe('library');

    const batched = await batchToggleAssets({
      envKey: 'wsl:Ubuntu',
      assetIds: ['skill:academic-humanizer', 'skill:agent-browser'],
      enabled: false,
      mountMode: 'copy',
    });
    expect(
      batched.rows.find((r) => r.id === 'skill:academic-humanizer')!.cells['wsl:Ubuntu'].enabled,
    ).toBe(false);

    const synced = await syncTargetAssets({
      sourceEnvKey: 'windows',
      targetEnvKey: 'inst:a1b2c3d4',
      kindFilter: 'skill',
    });
    expect(
      synced.rows.find((r) => r.id === 'skill:academic-humanizer')!.cells['inst:a1b2c3d4'].enabled,
    ).toBe(true);
    // Shared physical config updates peer instance in sync
    expect(
      synced.rows.find((r) => r.id === 'skill:academic-humanizer')!.cells['inst:e5f6g7h8'].enabled,
    ).toBe(true);
  });

  it('filters conversations by env and query and loads detail', async () => {
    const all = await listConversations('all', '');
    expect(all.length).toBe(3);
    const ubuntuOnly = await listConversations('wsl:Ubuntu', 'tokio');
    expect(ubuntuOnly.length).toBe(1);
    const detail = await getConversationDetail(ubuntuOnly[0].envKey, ubuntuOnly[0].id);
    expect(detail.messages.length).toBeGreaterThan(0);
    expect(detail.artifacts.length).toBe(1);
    const matrix = await getAssetsMatrix();
    expect(matrix.environments.length).toBe(4);
    expect(matrix.environments[0].targetType).toBe('instance');
  });
});
