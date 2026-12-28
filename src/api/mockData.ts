import type {
  AppConfig,
  AssetMatrixRow,
  AssetsMatrix,
  ConversationDetail,
  ConversationSummary,
  EnvTarget,
  InstanceProfile,
  RunningInstance,
} from '../types/models';

export interface MockStore {
  config: AppConfig;
  wslDistros: string[];
  wslError: string | null;
  runningByUd: Record<string, RunningInstance>;
  unmanaged: RunningInstance[];
  environments: EnvTarget[];
  matrixRows: AssetMatrixRow[];
  conversations: ConversationDetail[];
  remoteControlByConfigKey: Record<string, { enabled: boolean; hostname: string }>;
  appStorageByUd: Record<
    string,
    { keepComputerAwake: boolean; runInBackground: boolean; autoCheckForUpdates: boolean }
  >;
  notifByConfigKey: Record<string, { enableNotifications: boolean; enableSounds: boolean }>;
  shortcutsByInstanceId: Record<string, { desktopExists: boolean; startMenuExists: boolean }>;
}

export function createInitialMockStore(): MockStore {
  const archProfile: InstanceProfile = {
    id: 'a1b2c3d4',
    name: 'WSL-Arch',
    userDataDir: 'D:\\AppData\\Roaming\\Antigravity',
    envPolicy: 'auto-follow',
    preferredDistro: 'archlinux',
    lastSeenDistro: 'archlinux',
    isolateHome: false,
    isolateUserProfile: false,
    isolateConfig: true,
    isolateConversations: true,
    homeDir: '',
    wslHomeDir: '',
    iconMode: 'auto',
    iconPath: '',
    proxy: { mode: 'inherit', url: '', noProxy: '' },
    createdAt: '2026-12-24T10:15:00+08:00',
  };

  const ubuntuProfile: InstanceProfile = {
    id: 'e5f6g7h8',
    name: 'WSL-Ubuntu',
    userDataDir: 'D:\\AGY-Profiles\\WSL-Ubuntu',
    envPolicy: 'locked',
    preferredDistro: 'Ubuntu',
    lastSeenDistro: 'Ubuntu',
    isolateHome: false,
    isolateUserProfile: false,
    isolateConfig: true,
    isolateConversations: true,
    homeDir: '',
    wslHomeDir: '',
    iconMode: 'auto',
    iconPath: '',
    proxy: { mode: 'inherit', url: '', noProxy: '' },
    createdAt: '2026-12-24T11:30:00+08:00',
  };

  const environments: EnvTarget[] = [
    {
      key: 'inst:a1b2c3d4',
      label: 'WSL-Arch',
      kind: 'wsl',
      targetType: 'instance',
      instanceId: 'a1b2c3d4',
      distro: 'archlinux',
      homeDir: '/home/yua',
      isolated: false,
      running: true,
      configDirKey: 'wsl:archlinux:/home/yua/.gemini/config',
      sharedWith: ['WSL-Ubuntu'],
      configPath: '\\\\wsl.localhost\\archlinux\\home\\yua\\.gemini\\config',
    },
    {
      key: 'inst:e5f6g7h8',
      label: 'WSL-Ubuntu',
      kind: 'wsl',
      targetType: 'instance',
      instanceId: 'e5f6g7h8',
      distro: 'archlinux',
      homeDir: '/home/yua',
      isolated: false,
      running: true,
      configDirKey: 'wsl:archlinux:/home/yua/.gemini/config',
      sharedWith: ['WSL-Arch'],
      configPath: '\\\\wsl.localhost\\archlinux\\home\\yua\\.gemini\\config',
    },
    {
      key: 'windows',
      label: 'Windows',
      kind: 'windows',
      targetType: 'environment',
      instanceId: null,
      distro: '',
      homeDir: 'C:\\Users\\32188',
      isolated: false,
      running: false,
      configDirKey: 'win:c:\\users\\32188\\.gemini\\config',
      sharedWith: [],
      configPath: 'C:\\Users\\32188\\.gemini\\config',
    },
    {
      key: 'wsl:Ubuntu',
      label: 'Ubuntu',
      kind: 'wsl',
      targetType: 'environment',
      instanceId: null,
      distro: 'Ubuntu',
      homeDir: '/home/ikun',
      isolated: false,
      running: false,
      configDirKey: 'wsl:ubuntu:/home/ikun/.gemini/config',
      sharedWith: [],
      configPath: '\\\\wsl.localhost\\Ubuntu\\home\\ikun\\.gemini\\config',
    },
  ];

  const matrixRows: AssetMatrixRow[] = [
    {
      id: 'skill:academic-humanizer',
      kind: 'skill',
      name: 'academic-humanizer',
      origin: 'library',
      version: '',
      sourcePath: 'C:\\Users\\32188\\AppData\\Roaming\\AgyEnvManager\\library\\skills\\academic-humanizer',
      windowsOnly: false,
      cells: {
        'inst:a1b2c3d4': { enabled: false, present: false, disabledStaged: false, mountMode: 'symlink', isSymlink: false, symlinkTarget: '', managedByExternal: false, blockedReason: null },
        'inst:e5f6g7h8': { enabled: false, present: false, disabledStaged: false, mountMode: 'symlink', isSymlink: false, symlinkTarget: '', managedByExternal: false, blockedReason: null },
        windows: { enabled: true, present: true, disabledStaged: false, mountMode: 'copy', isSymlink: false, symlinkTarget: '', managedByExternal: false, blockedReason: null },
        'wsl:Ubuntu': { enabled: true, present: true, disabledStaged: false, mountMode: 'symlink', isSymlink: true, symlinkTarget: '/mnt/c/Users/32188/AppData/Roaming/AgyEnvManager/library/skills/academic-humanizer', managedByExternal: false, blockedReason: null },
      },
    },
    {
      id: 'skill:agent-browser',
      kind: 'skill',
      name: 'agent-browser',
      origin: 'external',
      version: '',
      sourcePath: 'C:\\Users\\32188\\.gemini\\config\\skills\\agent-browser',
      windowsOnly: false,
      cells: {
        'inst:a1b2c3d4': { enabled: false, present: false, disabledStaged: false, mountMode: 'symlink', isSymlink: false, symlinkTarget: '', managedByExternal: true, blockedReason: null },
        'inst:e5f6g7h8': { enabled: false, present: false, disabledStaged: false, mountMode: 'symlink', isSymlink: false, symlinkTarget: '', managedByExternal: true, blockedReason: null },
        windows: { enabled: true, present: true, disabledStaged: false, mountMode: 'copy', isSymlink: false, symlinkTarget: '', managedByExternal: true, blockedReason: null },
        'wsl:Ubuntu': { enabled: false, present: false, disabledStaged: false, mountMode: 'symlink', isSymlink: false, symlinkTarget: '', managedByExternal: true, blockedReason: null },
      },
    },
    {
      id: 'skill:frontend-design',
      kind: 'skill',
      name: 'frontend-design',
      origin: 'library',
      version: '',
      sourcePath: 'C:\\Users\\32188\\AppData\\Roaming\\AgyEnvManager\\library\\skills\\frontend-design',
      windowsOnly: false,
      cells: {
        'inst:a1b2c3d4': { enabled: true, present: true, disabledStaged: false, mountMode: 'symlink', isSymlink: true, symlinkTarget: '/mnt/c/Users/32188/AppData/Roaming/AgyEnvManager/library/skills/frontend-design', managedByExternal: false, blockedReason: null },
        'inst:e5f6g7h8': { enabled: true, present: true, disabledStaged: false, mountMode: 'symlink', isSymlink: true, symlinkTarget: '/mnt/c/Users/32188/AppData/Roaming/AgyEnvManager/library/skills/frontend-design', managedByExternal: false, blockedReason: null },
        windows: { enabled: true, present: true, disabledStaged: false, mountMode: 'copy', isSymlink: false, symlinkTarget: '', managedByExternal: false, blockedReason: null },
        'wsl:Ubuntu': { enabled: true, present: true, disabledStaged: false, mountMode: 'copy', isSymlink: false, symlinkTarget: '', managedByExternal: false, blockedReason: null },
      },
    },
    {
      id: 'plugin:agy-powertools',
      kind: 'plugin',
      name: 'agy-powertools',
      origin: 'external',
      version: '2.20.22',
      sourcePath: 'C:\\Users\\32188\\.gemini\\config\\plugins\\agy-powertools',
      windowsOnly: false,
      pluginMeta: { skillCount: 2, mcpCount: 1, hookCount: 1, ruleCount: 0 },
      cells: {
        'inst:a1b2c3d4': { enabled: false, present: false, disabledStaged: false, mountMode: 'copy', isSymlink: false, symlinkTarget: '', managedByExternal: true, blockedReason: null, contentHash: '' },
        'inst:e5f6g7h8': { enabled: false, present: false, disabledStaged: false, mountMode: 'copy', isSymlink: false, symlinkTarget: '', managedByExternal: true, blockedReason: null, contentHash: '' },
        windows: { enabled: true, present: true, disabledStaged: false, mountMode: 'copy', isSymlink: false, symlinkTarget: '', managedByExternal: true, blockedReason: null, contentHash: 'pt-v220' },
        'wsl:Ubuntu': { enabled: false, present: false, disabledStaged: false, mountMode: 'copy', isSymlink: false, symlinkTarget: '', managedByExternal: true, blockedReason: null, contentHash: '' },
      },
    },
    {
      id: 'plugin:superpowers',
      kind: 'plugin',
      name: 'superpowers',
      origin: 'auto-sync',
      version: '7.0.2-agy',
      sourcePath: 'C:\\Users\\32188\\.gemini\\config\\plugins\\superpowers',
      windowsOnly: false,
      pluginMeta: { skillCount: 14, mcpCount: 0, hookCount: 1, ruleCount: 1 },
      cells: {
        'inst:a1b2c3d4': { enabled: true, present: true, disabledStaged: false, mountMode: 'copy', isSymlink: false, symlinkTarget: '', managedByExternal: false, blockedReason: null, contentHash: 'sp-702' },
        'inst:e5f6g7h8': { enabled: true, present: true, disabledStaged: false, mountMode: 'copy', isSymlink: false, symlinkTarget: '', managedByExternal: false, blockedReason: null, contentHash: 'sp-702' },
        windows: { enabled: true, present: true, disabledStaged: false, mountMode: 'copy', isSymlink: false, symlinkTarget: '', managedByExternal: false, blockedReason: null, contentHash: 'sp-702' },
        'wsl:Ubuntu': { enabled: true, present: true, disabledStaged: false, mountMode: 'copy', isSymlink: false, symlinkTarget: '', managedByExternal: false, blockedReason: null, contentHash: 'sp-702' },
      },
    },
    {
      id: 'plugin:github',
      kind: 'plugin',
      name: 'github',
      origin: 'library',
      version: '0.0.18',
      sourcePath: 'C:\\Users\\32188\\AppData\\Roaming\\AgyEnvManager\\library\\plugins\\github',
      windowsOnly: false,
      pluginMeta: { skillCount: 1, mcpCount: 1, hookCount: 0, ruleCount: 0 },
      cells: {
        'inst:a1b2c3d4': { enabled: true, present: true, disabledStaged: false, mountMode: 'copy', isSymlink: false, symlinkTarget: '', managedByExternal: false, blockedReason: null, contentHash: 'gh-018' },
        'inst:e5f6g7h8': { enabled: true, present: true, disabledStaged: false, mountMode: 'copy', isSymlink: false, symlinkTarget: '', managedByExternal: false, blockedReason: null, contentHash: 'gh-018' },
        windows: { enabled: true, present: true, disabledStaged: false, mountMode: 'copy', isSymlink: false, symlinkTarget: '', managedByExternal: false, blockedReason: null, contentHash: 'gh-018' },
        'wsl:Ubuntu': { enabled: false, present: false, disabledStaged: false, mountMode: 'copy', isSymlink: false, symlinkTarget: '', managedByExternal: false, blockedReason: null, contentHash: '' },
      },
    },
    {
      id: 'mcp:context7-remote',
      kind: 'mcp',
      name: 'context7-remote',
      origin: 'external',
      version: '',
      sourcePath: 'C:\\Users\\32188\\.gemini\\config\\mcp_config.json#context7-remote',
      windowsOnly: false,
      mcpMeta: {
        transport: 'http',
        summary: 'https://mcp.context7.com/mcp',
        hasWindowsPath: false,
        hasPosixPath: false,
        envKeys: [],
        headerKeys: ['Authorization'],
      },
      cells: {
        'inst:a1b2c3d4': { enabled: false, present: true, disabledStaged: true, mountMode: 'copy', isSymlink: false, symlinkTarget: '', managedByExternal: true, blockedReason: null },
        'inst:e5f6g7h8': { enabled: false, present: true, disabledStaged: true, mountMode: 'copy', isSymlink: false, symlinkTarget: '', managedByExternal: true, blockedReason: null },
        windows: { enabled: true, present: true, disabledStaged: false, mountMode: 'copy', isSymlink: false, symlinkTarget: '', managedByExternal: true, blockedReason: null },
        'wsl:Ubuntu': { enabled: false, present: false, disabledStaged: false, mountMode: 'copy', isSymlink: false, symlinkTarget: '', managedByExternal: true, blockedReason: null },
      },
    },
    {
      id: 'mcp:sqlite-local',
      kind: 'mcp',
      name: 'sqlite-local',
      origin: 'external',
      version: '',
      sourcePath: 'C:\\Users\\32188\\.gemini\\config\\mcp_config.json#sqlite-local',
      windowsOnly: false,
      mcpMeta: {
        transport: 'stdio',
        summary: 'npx -y @modelcontextprotocol/server-sqlite D:\\data\\app.db',
        hasWindowsPath: true,
        hasPosixPath: false,
        envKeys: ['DB_READONLY'],
        headerKeys: [],
      },
      cells: {
        'inst:a1b2c3d4': { enabled: false, present: false, disabledStaged: false, mountMode: 'copy', isSymlink: false, symlinkTarget: '', managedByExternal: true, blockedReason: null, contentHash: '' },
        'inst:e5f6g7h8': { enabled: false, present: false, disabledStaged: false, mountMode: 'copy', isSymlink: false, symlinkTarget: '', managedByExternal: true, blockedReason: null, contentHash: '' },
        windows: { enabled: true, present: true, disabledStaged: false, mountMode: 'copy', isSymlink: false, symlinkTarget: '', managedByExternal: true, blockedReason: null, contentHash: 'sqlite-v1' },
        'wsl:Ubuntu': { enabled: false, present: false, disabledStaged: false, mountMode: 'copy', isSymlink: false, symlinkTarget: '', managedByExternal: true, blockedReason: null, contentHash: '' },
      },
    },
    {
      id: 'rule:GEMINI.md',
      kind: 'rule',
      name: 'GEMINI.md',
      origin: 'external',
      version: '',
      sourcePath: 'C:\\Users\\32188\\.gemini\\config\\GEMINI.md',
      windowsOnly: false,
      ruleMeta: {
        scope: 'root',
        sizeBytes: 1240,
        preview: '始终使用简洁中文沟通，修改代码后执行对应测试验证。',
      },
      cells: {
        'inst:a1b2c3d4': { enabled: true, present: true, disabledStaged: false, mountMode: 'copy', isSymlink: false, symlinkTarget: '', managedByExternal: true, blockedReason: null, contentHash: 'gemini-rule-v1' },
        'inst:e5f6g7h8': { enabled: true, present: true, disabledStaged: false, mountMode: 'copy', isSymlink: false, symlinkTarget: '', managedByExternal: true, blockedReason: null, contentHash: 'gemini-rule-v1' },
        windows: { enabled: true, present: true, disabledStaged: false, mountMode: 'copy', isSymlink: false, symlinkTarget: '', managedByExternal: true, blockedReason: null, contentHash: 'gemini-rule-v2' },
        'wsl:Ubuntu': { enabled: false, present: false, disabledStaged: false, mountMode: 'copy', isSymlink: false, symlinkTarget: '', managedByExternal: true, blockedReason: null, contentHash: '' },
      },
    },
    {
      id: 'rule:rules/rust-style.md',
      kind: 'rule',
      name: 'rules/rust-style.md',
      origin: 'library',
      version: '',
      sourcePath: 'C:\\Users\\32188\\AppData\\Roaming\\AgyEnvManager\\library\\rules\\rules\\rust-style.md',
      windowsOnly: false,
      ruleMeta: {
        scope: 'rules-dir',
        sizeBytes: 680,
        preview: '优先返回 Result<T, String>，避免在生产路径使用 unwrap()。',
      },
      cells: {
        'inst:a1b2c3d4': { enabled: true, present: true, disabledStaged: false, mountMode: 'copy', isSymlink: false, symlinkTarget: '', managedByExternal: false, blockedReason: null, contentHash: 'rust-style-v1' },
        'inst:e5f6g7h8': { enabled: true, present: true, disabledStaged: false, mountMode: 'copy', isSymlink: false, symlinkTarget: '', managedByExternal: false, blockedReason: null, contentHash: 'rust-style-v1' },
        windows: { enabled: false, present: false, disabledStaged: false, mountMode: 'copy', isSymlink: false, symlinkTarget: '', managedByExternal: false, blockedReason: null, contentHash: '' },
        'wsl:Ubuntu': { enabled: false, present: false, disabledStaged: false, mountMode: 'copy', isSymlink: false, symlinkTarget: '', managedByExternal: false, blockedReason: null, contentHash: '' },
      },
    },
    {
      id: 'hook:pre-commit-lint',
      kind: 'hook',
      name: 'pre-commit-lint',
      origin: 'external',
      version: '',
      sourcePath: '\\\\wsl.localhost\\archlinux\\home\\yua\\.gemini\\config\\hooks.json#pre-commit-lint',
      windowsOnly: false,
      hookMeta: {
        events: ['PostToolUse'],
        summary: './scripts/lint.sh --token ••••',
        hasWindowsPath: false,
        hasPosixPath: true,
      },
      cells: {
        'inst:a1b2c3d4': { enabled: true, present: true, disabledStaged: false, mountMode: 'copy', isSymlink: false, symlinkTarget: '', managedByExternal: true, blockedReason: null, contentHash: 'hook-lint-v1' },
        'inst:e5f6g7h8': { enabled: true, present: true, disabledStaged: false, mountMode: 'copy', isSymlink: false, symlinkTarget: '', managedByExternal: true, blockedReason: null, contentHash: 'hook-lint-v1' },
        windows: { enabled: false, present: false, disabledStaged: false, mountMode: 'copy', isSymlink: false, symlinkTarget: '', managedByExternal: true, blockedReason: null, contentHash: '' },
        'wsl:Ubuntu': { enabled: false, present: false, disabledStaged: false, mountMode: 'copy', isSymlink: false, symlinkTarget: '', managedByExternal: true, blockedReason: null, contentHash: '' },
      },
    },
  ];

  const conv1: ConversationSummary = {
    id: 'ba69cbdf-a701-4a20-8643-ef3412dcdc77',
    envKey: 'windows',
    envLabel: 'Windows',
    title: 'Antigravity WSL 环境管理器架构定调',
    summary: '完成 Tauri v2 设计定稿、修复 probe.ps1 与过渡版 WinForms 并启动新工程脚手架。',
    updatedAt: '2026-12-25T04:45:00+08:00',
    messageCount: 14,
    artifactCount: 2,
    sizeBytes: 186420,
    brainDir: 'C:\\Users\\32188\\.gemini\\antigravity\\brain\\ba69cbdf-a701-4a20-8643-ef3412dcdc77',
    source: 'sqlite',
  };

  const conv2: ConversationSummary = {
    id: '3ee9c628-b51d-447b-9fad-86ac2d018d61',
    envKey: 'wsl:Ubuntu',
    envLabel: 'Ubuntu',
    title: 'Rust async runner 编译优化排查',
    summary: '在 Ubuntu WSL 内对比 tokio runtime 线程开销并精简 Cargo 依赖特性。',
    updatedAt: '2026-12-24T22:18:00+08:00',
    messageCount: 9,
    artifactCount: 1,
    sizeBytes: 94210,
    brainDir: '\\\\wsl.localhost\\Ubuntu\\home\\ikun\\.gemini\\antigravity\\brain\\3ee9c628-b51d-447b-9fad-86ac2d018d61',
    source: 'sqlite',
  };

  const conv3: ConversationSummary = {
    id: '1e16982b-1645-4ba1-aa65-be10dbd5174e',
    envKey: 'inst:a1b2c3d4',
    envLabel: 'WSL-Arch',
    title: 'Arch 内核网络桥接与代理转发调试',
    summary: '核实 mirrored networking 模式下 localhost 与宿主机端口映射行为。',
    updatedAt: '2026-12-24T17:05:00+08:00',
    messageCount: 6,
    artifactCount: 0,
    sizeBytes: 42800,
    brainDir: '\\\\wsl.localhost\\archlinux\\home\\yua\\.gemini\\antigravity\\brain\\1e16982b-1645-4ba1-aa65-be10dbd5174e',
    source: 'brain-fallback',
  };

  return {
    config: {
      schemaVersion: 1,
      antigravityExe: 'C:\\Users\\32188\\AppData\\Local\\Programs\\antigravity\\Antigravity.exe',
      profilesRoot: 'D:\\AGY-Profiles',
      libraryRoot: 'C:\\Users\\32188\\AppData\\Roaming\\AgyEnvManager\\library',
      defaultWslMountMode: 'symlink',
      pollIntervalSeconds: 3,
      defaultIsolateConfig: true,
      defaultIsolateConversations: true,
      defaultIsolateUserProfile: true,
      globalInstancePrefs: {
        initialized: true,
        keepComputerAwake: true,
        runInBackground: true,
        enableNotifications: true,
        enableSounds: true,
        autoUpdatePolicy: 'primary-only',
        primaryInstanceId: '',
      },
      separateTaskbarIcons: true,
      closeBehavior: 'ask',
      language: 'system',
      dismissedGuardWarnings: [],
      proxy: {
        mode: 'system',
        url: '',
        noProxy: 'localhost,127.0.0.1,::1',
        autoAdaptWslNat: true,
      },
      instances: [archProfile, ubuntuProfile],
    },
    wslDistros: ['Ubuntu', 'archlinux'],
    wslError: null,
    runningByUd: {
      [normalizeMockPath(archProfile.userDataDir)]: {
        pid: 31544,
        userDataDir: archProfile.userDataDir,
        distro: 'archlinux',
        stateDistro: 'archlinux',
        hasDistroFlag: true,
        cdpPort: '52891',
        startTime: '2026-12-25 04:12:08',
      },
      [normalizeMockPath(ubuntuProfile.userDataDir)]: {
        pid: 28910,
        userDataDir: ubuntuProfile.userDataDir,
        distro: 'archlinux',
        stateDistro: 'archlinux',
        hasDistroFlag: false,
        cdpPort: '53104',
        startTime: '2026-12-25 04:19:42',
      },
    },
    unmanaged: [
      {
        pid: 40112,
        userDataDir: 'D:\\AGY-Profiles\\Win-Sandbox',
        distro: '',
        stateDistro: '',
        hasDistroFlag: true,
        cdpPort: '54420',
        startTime: '2026-12-25 04:26:11',
      },
    ],
    environments,
    matrixRows,
    remoteControlByConfigKey: {
      'win:c:\\users\\32188\\.gemini\\config': {
        enabled: true,
        hostname: 'genshin-impact-deep-ion',
      },
      'wsl:archlinux:/home/yua/.gemini/config': {
        enabled: false,
        hostname: 'genshin-impact-roving-ember',
      },
      'wsl:ubuntu:/home/ikun/.gemini/config': {
        enabled: false,
        hostname: 'ubuntu-dev',
      },
    },
    appStorageByUd: {
      [normalizeMockPath(archProfile.userDataDir)]: {
        keepComputerAwake: true,
        runInBackground: true,
        autoCheckForUpdates: true,
      },
      [normalizeMockPath(ubuntuProfile.userDataDir)]: {
        keepComputerAwake: false,
        runInBackground: true,
        autoCheckForUpdates: true,
      },
    },
    notifByConfigKey: {
      'win:c:\\users\\32188\\.gemini\\config': {
        enableNotifications: true,
        enableSounds: true,
      },
      'wsl:archlinux:/home/yua/.gemini/config': {
        enableNotifications: true,
        enableSounds: true,
      },
      'wsl:ubuntu:/home/ikun/.gemini/config': {
        enableNotifications: true,
        enableSounds: true,
      },
    },
    shortcutsByInstanceId: {},
    conversations: [
      {
        summary: conv1,
        messages: [
          {
            index: 1,
            role: 'user',
            timestamp: '2026-12-25T04:31:38+08:00',
            content: '桌面端希望用低内存占用方案，支持接管现有实例、动态跟随环境切换，以及跨环境插件和 Skill 开关矩阵。',
            truncated: false,
          },
          {
            index: 2,
            role: 'assistant',
            timestamp: '2026-12-25T04:33:10+08:00',
            content: '已确认选用 Tauri v2（Rust + React/TypeScript）路线，采用独立总库与非侵入式外部资产识别策略。',
            truncated: false,
          },
        ],
        artifacts: [
          {
            name: '2026-12-25-agy-env-manager-tauri-design.md',
            path: 'docs/superpowers/specs/2026-12-25-agy-env-manager-tauri-design.md',
            sizeBytes: 9420,
            preview: '# Antigravity WSL 环境管理器（Tauri v2）设计文档\n\n- 桌面端选用 Tauri v2，复用 WebView2。\n- 插件与 Skill 使用非侵入式总库与开关矩阵。\n- 会话浏览器严格只读，通过 DB 快照避免锁表。',
          },
        ],
      },
      {
        summary: conv2,
        messages: [
          {
            index: 1,
            role: 'user',
            timestamp: '2026-12-24T22:10:00+08:00',
            content: '帮我看看 Rust 子进程轮询为什么在 WSL 上耗时偏高。',
            truncated: false,
          },
          {
            index: 2,
            role: 'assistant',
            timestamp: '2026-12-24T22:14:22+08:00',
            content: '建议改为 `notify` 监听 `wsl_state.json` 变更事件，并把进程对账频率放宽到 3 秒一次。',
            truncated: false,
          },
        ],
        artifacts: [
          {
            name: 'benchmark-notes.md',
            path: '\\\\wsl.localhost\\Ubuntu\\home\\ikun\\.gemini\\antigravity\\brain\\3ee9c628-b51d-447b-9fad-86ac2d018d61\\benchmark-notes.md',
            sizeBytes: 1840,
            preview: '# Polling Benchmark\n\n- 500ms polling: ~3.1% CPU\n- notify + 3s reconcile: <0.2% CPU',
          },
        ],
      },
      {
        summary: conv3,
        messages: [
          {
            index: 1,
            role: 'user',
            timestamp: '2026-12-24T17:01:00+08:00',
            content: '确认一下 Arch 里 CDP 端口是否能直接被 Windows 宿主机访问。',
            truncated: false,
          },
          {
            index: 2,
            role: 'assistant',
            timestamp: '2026-12-24T17:04:15+08:00',
            content: 'Antigravity 主进程与 DevToolsActivePort 都在 Windows 侧，直接读取对应 userDataDir 即可。',
            truncated: false,
          },
        ],
        artifacts: [],
      },
    ],
  };
}

export function normalizeMockPath(path: string): string {
  return path.trim().replace(/[\\/]+$/, '').toLowerCase();
}

export function buildMockMatrix(store: MockStore): AssetsMatrix {
  const guardNames = ['agy-powertools-mods-delete-guard', 'agy-powertools-mods-command-guard'];
  const winEnvs = store.environments.filter((e) => e.kind === 'windows');
  const windowsEnabledGuards = guardNames.filter((name) => {
    const row = store.matrixRows.find((r) => r.id === `plugin:${name}`);
    return Boolean(row && winEnvs.some((e) => row.cells[e.key]?.enabled));
  });
  const dismissed = new Set(store.config.dismissedGuardWarnings ?? []);
  const items = windowsEnabledGuards.length
    ? store.environments
        .filter((e) => e.targetType === 'instance' && e.kind === 'wsl' && e.instanceId && !dismissed.has(e.instanceId))
        .map((env) => {
          const missingGuards = windowsEnabledGuards.filter((name) => {
            const row = store.matrixRows.find((r) => r.id === `plugin:${name}`);
            return !row?.cells[env.key]?.enabled;
          });
          return {
            instanceId: env.instanceId!,
            instanceName: env.label,
            distro: env.distro,
            envKey: env.key,
            missingGuards,
          };
        })
        .filter((item) => item.missingGuards.length > 0)
    : [];

  return {
    environments: store.environments.map((env) => ({ ...env, sharedWith: [...env.sharedWith] })),
    rows: store.matrixRows.map((row) => ({
      ...row,
      cells: Object.fromEntries(
        Object.entries(row.cells).map(([k, v]) => [k, { ...v }]),
      ),
    })),
    warnings: [],
    guardHealth: {
      windowsEnabledGuards,
      items,
    },
  };
}
