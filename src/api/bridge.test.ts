import { beforeEach, describe, expect, it } from 'vitest';
import {
  adoptInstance,
  batchToggleAssets,
  createInstanceShortcut,
  dismissGuardWarning,
  focusInstance,
  getAppMetaInfo,
  getAssetsMatrix,
  getAutostartEnabled,
  getBootstrapState,
  getConversationDetail,
  getGlobalInstancePrefs,
  getInstancePrefsStatus,
  getInstanceRemoteControl,
  getInstanceShortcuts,
  getProcessExplorer,
  getProxyDiagnostics,
  ingestAllExternalToLibrary,
  ingestAssetToLibrary,
  listConversations,
  openExternalUrl,
  previewInstanceIcon,
  removeInstanceShortcut,
  resetMockStoreForTests,
  resolveCloseRequest,
  restartInstance,
  saveGlobalInstancePrefs,
  saveInstance,
  setAutostartEnabled,
  syncInstanceEnv,
  syncInstancePrefs,
  syncTargetAssets,
  testProxyConnection,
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

  it('syncs global unified prefs with primary-only auto-update and clears instance drift', async () => {
    const drifted = await getInstancePrefsStatus('e5f6g7h8');
    expect(drifted.aligned).toBe(false);
    expect(drifted.driftLabels).toContain('防止休眠');
    expect(drifted.driftLabels).toContain('自动更新');

    const initialGlobal = await getGlobalInstancePrefs();
    expect(initialGlobal.resolvedPrimaryId).toBe('a1b2c3d4');

    const syncedAll = await saveGlobalInstancePrefs({
      ...initialGlobal.prefs,
      keepComputerAwake: true,
      runInBackground: true,
      enableNotifications: true,
      enableSounds: false,
      autoUpdatePolicy: 'primary-only',
      primaryInstanceId: 'a1b2c3d4',
    });
    expect(syncedAll.syncedInstances).toBe(2);
    expect(syncedAll.runningNeedRestart.length).toBe(2);

    const primaryAfter = await getInstancePrefsStatus('a1b2c3d4');
    const secondaryAfter = await getInstancePrefsStatus('e5f6g7h8');
    expect(primaryAfter.aligned).toBe(true);
    expect(primaryAfter.autoCheckForUpdates).toBe(true);
    expect(primaryAfter.enableSounds).toBe(false);
    expect(secondaryAfter.aligned).toBe(true);
    expect(secondaryAfter.autoCheckForUpdates).toBe(false);

    const singleSync = await syncInstancePrefs('e5f6g7h8', 'a1b2c3d4');
    expect(singleSync.status.aligned).toBe(true);
    expect(singleSync.inheritedKeys).toBeGreaterThan(0);
  });

  it('supports non-destructive MCP toggle, cross-OS warning, sync, and library ingest', async () => {
    const disabled = await toggleAssetEnv({
      assetId: 'mcp:context7-remote',
      envKey: 'windows',
      enabled: false,
    });
    const winCell = disabled.rows.find((r) => r.id === 'mcp:context7-remote')!.cells.windows;
    expect(winCell.enabled).toBe(false);
    expect(winCell.present).toBe(true);
    expect(winCell.disabledStaged).toBe(true);

    const reEnabled = await toggleAssetEnv({
      assetId: 'mcp:context7-remote',
      envKey: 'windows',
      enabled: true,
    });
    expect(reEnabled.rows.find((r) => r.id === 'mcp:context7-remote')!.cells.windows.enabled).toBe(
      true,
    );

    const crossOs = await toggleAssetEnv({
      assetId: 'mcp:sqlite-local',
      envKey: 'wsl:Ubuntu',
      enabled: true,
    });
    expect(crossOs.warnings.length).toBeGreaterThan(0);
    expect(crossOs.warnings[0]).toContain('Windows');

    const synced = await syncTargetAssets({
      sourceEnvKey: 'windows',
      targetEnvKey: 'wsl:Ubuntu',
      kindFilter: 'mcp',
    });
    expect(synced.rows.find((r) => r.id === 'mcp:context7-remote')!.cells['wsl:Ubuntu'].enabled).toBe(
      true,
    );

    const ingested = await ingestAssetToLibrary('mcp:context7-remote');
    const row = ingested.rows.find((r) => r.id === 'mcp:context7-remote')!;
    expect(row.origin).toBe('library');
    expect(row.sourcePath).toContain('\\mcp\\context7-remote.json');
  });

  it('supports Rules & Hooks non-destructive toggle, cross-OS hook warning, merge/mirror sync, and batch ingest', async () => {
    const disabledRule = await toggleAssetEnv({
      assetId: 'rule:GEMINI.md',
      envKey: 'windows',
      enabled: false,
    });
    const winRuleCell = disabledRule.rows.find((r) => r.id === 'rule:GEMINI.md')!.cells.windows;
    expect(winRuleCell.enabled).toBe(false);
    expect(winRuleCell.disabledStaged).toBe(true);

    const restoredRule = await toggleAssetEnv({
      assetId: 'rule:GEMINI.md',
      envKey: 'windows',
      enabled: true,
    });
    expect(restoredRule.rows.find((r) => r.id === 'rule:GEMINI.md')!.cells.windows.enabled).toBe(true);

    const hookCrossOs = await toggleAssetEnv({
      assetId: 'hook:pre-commit-lint',
      envKey: 'windows',
      enabled: true,
    });
    expect(hookCrossOs.warnings.length).toBeGreaterThan(0);
    expect(hookCrossOs.warnings[0]).toContain('Hook');

    // Merge mode keeps target-only enabled items and overwrites differing hashes
    const afterMerge = await syncTargetAssets({
      sourceEnvKey: 'windows',
      targetEnvKey: 'inst:a1b2c3d4',
      kinds: ['rule', 'mcp'],
      mode: 'merge',
      overwriteExisting: true,
    });
    expect(
      afterMerge.rows.find((r) => r.id === 'rule:rules/rust-style.md')!.cells['inst:a1b2c3d4'].enabled,
    ).toBe(true);
    expect(
      afterMerge.rows.find((r) => r.id === 'rule:GEMINI.md')!.cells['inst:a1b2c3d4'].contentHash,
    ).toBe('gemini-rule-v2');

    // Mirror mode disables target-only enabled item
    const afterMirror = await syncTargetAssets({
      sourceEnvKey: 'windows',
      targetEnvKey: 'inst:a1b2c3d4',
      kinds: ['rule'],
      mode: 'mirror',
      overwriteExisting: true,
    });
    expect(
      afterMirror.rows.find((r) => r.id === 'rule:rules/rust-style.md')!.cells['inst:a1b2c3d4'].enabled,
    ).toBe(false);

    // Batch ingest moves all external items into library
    const afterIngestAll = await ingestAllExternalToLibrary();
    expect(afterIngestAll.rows.every((r) => r.origin !== 'external')).toBe(true);
  });

  it('syncs selected asset kinds when creating a new instance from a template', async () => {
    const snap = await saveInstance(
      {
        id: '',
        name: 'Win-Clone',
        userDataDir: 'D:\\AGY-Profiles\\Win-Clone',
        envPolicy: 'locked',
        preferredDistro: '',
        lastSeenDistro: '',
        isolateHome: true,
        isolateUserProfile: false,
        isolateConfig: true,
        isolateConversations: true,
        homeDir: 'D:\\AGY-Profiles\\Win-Clone\\Home',
        wslHomeDir: '',
        iconPath: '',
        createdAt: '',
      },
      'a1b2c3d4',
      {
        syncUserSettings: true,
        syncSkills: true,
        syncPlugins: true,
        syncRules: true,
        syncMcp: false,
        syncHooks: false,
      },
    );
    const created = snap.managed.find((m) => m.profile.name === 'Win-Clone')!;
    const matrix = await getAssetsMatrix();
    const key = `inst:${created.profile.id}`;
    expect(matrix.rows.find((r) => r.id === 'skill:frontend-design')!.cells[key].enabled).toBe(true);
    expect(matrix.rows.find((r) => r.id === 'plugin:github')!.cells[key].enabled).toBe(true);
    expect(matrix.rows.find((r) => r.id === 'rule:GEMINI.md')!.cells[key].enabled).toBe(true);
    expect(matrix.rows.find((r) => r.id === 'hook:pre-commit-lint')!.cells[key].enabled).toBe(false);
  });

  it('manages instance shortcuts and supports guard health dismissal', async () => {
    const initial = await getInstanceShortcuts('a1b2c3d4');
    expect(initial.desktopExists).toBe(false);
    expect(initial.startMenuExists).toBe(false);

    const withDesktop = await createInstanceShortcut('a1b2c3d4', 'desktop');
    expect(withDesktop.desktopExists).toBe(true);
    const withBoth = await createInstanceShortcut('a1b2c3d4', 'start-menu');
    expect(withBoth.startMenuExists).toBe(true);

    const afterRemove = await removeInstanceShortcut('a1b2c3d4', 'desktop');
    expect(afterRemove.desktopExists).toBe(false);
    expect(afterRemove.startMenuExists).toBe(true);

    const matrix = await getAssetsMatrix();
    expect(matrix.guardHealth).toBeDefined();
    const afterDismiss = await dismissGuardWarning('a1b2c3d4');
    expect(afterDismiss.guardHealth?.items.some((i) => i.instanceId === 'a1b2c3d4')).toBe(false);
  });

  it('supports live icon preview, focus, restart, and silent autostart toggle', async () => {
    const nonePreview = await previewInstanceIcon('none', '', 'archlinux');
    const autoPreview = await previewInstanceIcon('auto', '', 'archlinux');
    expect(nonePreview.startsWith('data:image/svg+xml')).toBe(true);
    expect(autoPreview.startsWith('data:image/svg+xml')).toBe(true);
    expect(nonePreview).not.toBe(autoPreview);

    const focused = await focusInstance('a1b2c3d4');
    expect(focused).toBe(true);

    const afterRestart = await restartInstance('a1b2c3d4');
    const restarted = afterRestart.managed.find((i) => i.profile.id === 'a1b2c3d4')!;
    expect(restarted.running).toBe(true);

    expect(await getAutostartEnabled()).toBe(false);
    expect(await setAutostartEnabled(true)).toBe(true);
    expect(await getAutostartEnabled()).toBe(true);
    expect(await setAutostartEnabled(false)).toBe(false);
  });

  it('supports close behavior settings, resolveCloseRequest, app meta, process explorer, and URL validation', async () => {
    const boot = await getBootstrapState();
    expect(boot.config.closeBehavior).toBe('ask');

    const stayUnchanged = await resolveCloseRequest('minimize-to-tray', false);
    expect(stayUnchanged.closeBehavior).toBe('ask');

    const remembered = await resolveCloseRequest('exit', true);
    expect(remembered.closeBehavior).toBe('exit');

    const updated = await updateSettings({ closeBehavior: 'minimize-to-tray' });
    expect(updated.closeBehavior).toBe('minimize-to-tray');

    const meta = await getAppMetaInfo();
    expect(meta.author).toBe('Suhoiyis');
    expect(meta.licenseName).toBe('MIT');
    expect(meta.repoUrl).toBe('https://github.com/Suhoiyis/agy-env-manager');

    const explorer = await getProcessExplorer();
    expect(explorer.entries.some((e) => e.kind === 'manager')).toBe(true);
    expect(explorer.entries.some((e) => e.kind === 'instance')).toBe(true);
    expect(explorer.totalMemoryBytes).toBeGreaterThan(0);

    await expect(openExternalUrl('http://example.com')).rejects.toThrow(/https/);
    await expect(openExternalUrl('javascript:alert(1)')).rejects.toThrow(/https/);
    await expect(openExternalUrl('https://example.com/a\nb')).rejects.toThrow(/https/);
  });

  it('persists proxy config, reports diagnostics, and adapts WSL NAT gateway in preview mode', async () => {
    const diagWin = await getProxyDiagnostics(null);
    expect(diagWin.systemProxyUrl).toBe('http://127.0.0.1:7897');
    expect(diagWin.wslNetworkingMode).toBe('nat');
    expect(diagWin.wslGatewayIp).toBeNull();

    const diagWsl = await getProxyDiagnostics('archlinux');
    expect(diagWsl.wslGatewayIp).toBe('172.17.48.1');
    expect(diagWsl.effectiveUrl).toBe('http://172.17.48.1:7897');

    const wslTest = await testProxyConnection({
      mode: 'system',
      url: '',
      noProxy: 'localhost,127.0.0.1,::1',
      autoAdaptWslNat: true,
      distro: 'archlinux',
    });
    expect(wslTest.ok).toBe(true);
    expect(wslTest.verdict).toBe('ok');
    expect(wslTest.antigravityReachable).toBe(true);
    expect(wslTest.regionCode).toBe('US');
    expect(wslTest.regionStatus).toBe('supported');
    expect(wslTest.effectiveUrl).toBe('http://172.17.48.1:7897');

    const directTest = await testProxyConnection({
      mode: 'direct',
      url: '',
      noProxy: 'localhost,127.0.0.1,::1',
      autoAdaptWslNat: true,
      distro: 'archlinux',
    });
    expect(directTest.ok).toBe(false);
    expect(directTest.verdict).toBe('fail');
    expect(directTest.antigravityReachable).toBe(false);
    expect(directTest.regionStatus).toBe('unknown');
    expect(directTest.effectiveUrl).toBe('');

    const updated = await updateSettings({
      proxy: {
        mode: 'custom',
        url: 'http://127.0.0.1:10809',
        noProxy: 'localhost,127.0.0.1,::1',
        autoAdaptWslNat: true,
      },
    });
    expect(updated.proxy?.mode).toBe('custom');
    expect(updated.proxy?.url).toBe('http://127.0.0.1:10809');
  });
});
