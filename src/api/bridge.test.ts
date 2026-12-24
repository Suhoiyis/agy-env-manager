import { beforeEach, describe, expect, it } from 'vitest';
import {
  adoptInstance,
  getAssetsMatrix,
  getBootstrapState,
  getConversationDetail,
  ingestAssetToLibrary,
  listConversations,
  resetMockStoreForTests,
  saveInstance,
  syncInstanceEnv,
  toggleAssetEnv,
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

  it('rejects duplicate userDataDir and system default HOME isolation', async () => {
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
        homeDir: '',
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
        isolateUserProfile: false,
        homeDir: 'C:\\Users\\32188',
        iconPath: '',
        createdAt: '',
      }),
    ).rejects.toThrow(/系统默认/);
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

  it('blocks enabling agy-powertools on WSL and allows ingesting external skills', async () => {
    await expect(
      toggleAssetEnv({
        assetId: 'plugin:agy-powertools',
        envKey: 'wsl:Ubuntu',
        enabled: true,
      }),
    ).rejects.toThrow(/Windows/);

    const matrix = await ingestAssetToLibrary('skill:agent-browser');
    const row = matrix.rows.find((r) => r.id === 'skill:agent-browser')!;
    expect(row.origin).toBe('library');

    const toggled = await toggleAssetEnv({
      assetId: 'skill:academic-humanizer',
      envKey: 'wsl:Ubuntu',
      enabled: false,
      mountMode: 'copy',
    });
    const academic = toggled.rows.find((r) => r.id === 'skill:academic-humanizer')!;
    expect(academic.cells['wsl:Ubuntu'].enabled).toBe(false);
    expect(academic.cells['wsl:Ubuntu'].disabledStaged).toBe(true);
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
    expect(matrix.environments.length).toBe(3);
  });
});
