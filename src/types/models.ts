export type EnvPolicy = 'auto-follow' | 'locked';
export type AssetKind = 'skill' | 'plugin' | 'mcp' | 'rule' | 'hook';
export type SyncMode = 'merge' | 'mirror';
export type IconMode = 'none' | 'auto' | 'custom-badge' | 'custom-full';

export interface ShortcutStatus {
  desktopExists: boolean;
  startMenuExists: boolean;
  desktopPath: string;
  startMenuPath: string;
}

export interface GuardHealthItem {
  instanceId: string;
  instanceName: string;
  distro: string;
  envKey: string;
  missingGuards: string[];
}

export interface GuardHealthReport {
  windowsEnabledGuards: string[];
  items: GuardHealthItem[];
}

export interface McpMetadata {
  transport: 'http' | 'stdio' | 'unknown';
  summary: string;
  hasWindowsPath: boolean;
  hasPosixPath: boolean;
  envKeys: string[];
  headerKeys: string[];
}

export interface RuleMetadata {
  scope: 'root' | 'rules-dir';
  sizeBytes: number;
  preview: string;
}

export interface HookMetadata {
  events: string[];
  summary: string;
  hasWindowsPath: boolean;
  hasPosixPath: boolean;
}

export interface PluginBundleMeta {
  skillCount: number;
  mcpCount: number;
  hookCount: number;
  ruleCount: number;
}

export interface NewInstanceSyncOptions {
  syncUserSettings: boolean;
  syncSkills: boolean;
  syncPlugins: boolean;
  syncRules: boolean;
  syncMcp: boolean;
  syncHooks: boolean;
}
export type AssetOrigin = 'library' | 'external' | 'auto-sync';
export type MountMode = 'symlink' | 'copy';
export type AutoUpdatePolicy = 'primary-only' | 'all-on' | 'all-off';
export type CloseBehavior = 'ask' | 'minimize-to-tray' | 'exit';
export type LanguagePref = 'system' | 'zh-CN' | 'en-US';
export type Locale = 'zh-CN' | 'en-US';
export type ProxyMode = 'system' | 'custom' | 'direct';
export type InstanceProxyMode = 'inherit' | 'system' | 'custom' | 'direct';

export interface ProxyConfig {
  mode: ProxyMode;
  url: string;
  noProxy: string;
  autoAdaptWslNat: boolean;
}

export interface InstanceProxyConfig {
  mode: InstanceProxyMode;
  url: string;
  noProxy: string;
}

export interface ProxyDiagnostics {
  systemProxyUrl: string;
  systemProxySource: string;
  wslNetworkingMode: string;
  wslAutoProxy: boolean;
  wslConfigExists: boolean;
  wslGatewayIp: string | null;
  effectiveUrl: string;
}

export interface TestProxyRequest {
  mode: ProxyMode;
  url: string;
  noProxy: string;
  autoAdaptWslNat: boolean;
  distro?: string | null;
}

export type ProxyCheckStatus = 'ok' | 'warn' | 'fail';
export type ProxyRegionStatus = 'supported' | 'limited' | 'unsupported' | 'unknown';

export interface ProxyTestResult {
  ok: boolean;
  verdict: ProxyCheckStatus;
  latencyMs: number;
  effectiveUrl: string;
  targetUrl: string;
  statusCode: number | null;
  antigravityReachable: boolean;
  antigravityStatusCode: number | null;
  antigravityLatencyMs: number | null;
  regionCode: string | null;
  regionStatus: ProxyRegionStatus;
  regionSource: string;
  message: string;
  hint: string;
  wslNetworkingMode: string;
  wslGatewayIp: string | null;
}

export interface AppMetaInfo {
  appName: string;
  version: string;
  gitCommit: string;
  gitCommitDate: string;
  buildDate: string;
  tauriVersion: string;
  rustcVersion: string;
  osInfo: string;
  author: string;
  repoUrl: string;
  issuesUrl: string;
  licenseName: string;
  configDir: string;
  profilesRoot: string;
  libraryRoot: string;
}

export interface ProcessChildEntry {
  pid: number;
  name: string;
  role: string;
  memoryBytes: number;
}

export interface ProcessTreeEntry {
  id: string;
  kind: 'manager' | 'instance' | 'unmanaged';
  name: string;
  instanceId: string | null;
  distro: string;
  pid: number;
  cdpPort: string;
  startTime: string;
  memoryBytes: number;
  processCount: number;
  children: ProcessChildEntry[];
}

export interface ProcessExplorerSnapshot {
  collectedAt: string;
  totalMemoryBytes: number;
  entries: ProcessTreeEntry[];
}

export interface GlobalInstancePrefs {
  initialized: boolean;
  keepComputerAwake: boolean;
  runInBackground: boolean;
  enableNotifications: boolean;
  enableSounds: boolean;
  autoUpdatePolicy: AutoUpdatePolicy;
  primaryInstanceId: string;
}

export interface GlobalPrefsState {
  prefs: GlobalInstancePrefs;
  resolvedPrimaryId: string;
  resolvedPrimaryName: string;
}

export interface GlobalPrefsSyncResult {
  prefs: GlobalInstancePrefs;
  resolvedPrimaryId: string;
  resolvedPrimaryName: string;
  syncedInstances: number;
  runningNeedRestart: string[];
  warnings: string[];
}

export interface InstancePrefsStatus {
  keepComputerAwake: boolean;
  runInBackground: boolean;
  autoCheckForUpdates: boolean;
  enableNotifications: boolean;
  enableSounds: boolean;
  expectedAutoUpdate: boolean;
  isPrimary: boolean;
  aligned: boolean;
  driftLabels: string[];
  sharedConfigWith: string[];
}

export interface SyncInstancePrefsResult {
  status: InstancePrefsStatus;
  runningNeedRestart: boolean;
  inheritedKeys: number;
}

export interface InstanceProfile {
  id: string;
  name: string;
  userDataDir: string;
  envPolicy: EnvPolicy;
  preferredDistro: string;
  lastSeenDistro: string;
  isolateHome: boolean;
  isolateUserProfile: boolean;
  isolateConfig: boolean;
  isolateConversations: boolean;
  homeDir: string;
  wslHomeDir: string;
  iconMode?: IconMode;
  iconPath: string;
  proxy?: InstanceProxyConfig;
  createdAt: string;
}

export interface RunningInstance {
  pid: number;
  userDataDir: string;
  distro: string;
  stateDistro: string;
  hasDistroFlag: boolean;
  cdpPort: string;
  startTime: string;
}

export interface InstanceViewItem {
  profile: InstanceProfile;
  running: boolean;
  pid: number | null;
  cdpPort: string;
  liveDistro: string;
  envMismatch: boolean;
}

export interface AppConfig {
  schemaVersion: number;
  antigravityExe: string;
  profilesRoot: string;
  libraryRoot: string;
  defaultWslMountMode: MountMode;
  pollIntervalSeconds: number;
  defaultIsolateConfig: boolean;
  defaultIsolateConversations: boolean;
  defaultIsolateUserProfile: boolean;
  globalInstancePrefs?: GlobalInstancePrefs;
  separateTaskbarIcons?: boolean;
  closeBehavior?: CloseBehavior;
  language?: LanguagePref;
  dismissedGuardWarnings?: string[];
  proxy?: ProxyConfig;
  instances: InstanceProfile[];
}

export interface AppSettingsPatch {
  antigravityExe?: string;
  profilesRoot?: string;
  libraryRoot?: string;
  defaultWslMountMode?: MountMode;
  pollIntervalSeconds?: number;
  defaultIsolateConfig?: boolean;
  defaultIsolateConversations?: boolean;
  defaultIsolateUserProfile?: boolean;
  separateTaskbarIcons?: boolean;
  closeBehavior?: CloseBehavior;
  language?: LanguagePref;
  proxy?: ProxyConfig;
}

export interface InstancesSnapshot {
  wslDistros: string[];
  wslError: string | null;
  managed: InstanceViewItem[];
  unmanaged: RunningInstance[];
}

export interface EnvSwitchedEvent {
  instanceId: string;
  instanceName: string;
  previousDistro: string;
  newDistro: string;
  policy: EnvPolicy;
}

export interface EnvTarget {
  key: string;
  label: string;
  kind: 'windows' | 'wsl' | 'isolated-home';
  targetType: 'instance' | 'environment';
  instanceId: string | null;
  distro: string;
  homeDir: string;
  isolated: boolean;
  running: boolean;
  configDirKey: string;
  sharedWith: string[];
  configPath: string;
}

export interface AssetCellState {
  enabled: boolean;
  present: boolean;
  disabledStaged: boolean;
  mountMode: MountMode;
  isSymlink: boolean;
  symlinkTarget: string;
  managedByExternal: boolean;
  blockedReason: string | null;
  contentHash?: string;
}

export interface AssetMatrixRow {
  id: string;
  kind: AssetKind;
  name: string;
  origin: AssetOrigin;
  version: string;
  sourcePath: string;
  windowsOnly: boolean;
  mcpMeta?: McpMetadata;
  ruleMeta?: RuleMetadata;
  hookMeta?: HookMetadata;
  pluginMeta?: PluginBundleMeta;
  cells: Record<string, AssetCellState>;
}

export interface AssetsMatrix {
  environments: EnvTarget[];
  rows: AssetMatrixRow[];
  warnings: string[];
  guardHealth?: GuardHealthReport;
}

export interface ConversationSummary {
  id: string;
  envKey: string;
  envLabel: string;
  title: string;
  summary: string;
  updatedAt: string;
  messageCount: number;
  artifactCount: number;
  sizeBytes: number;
  brainDir: string;
  source: 'sqlite' | 'brain-fallback';
}

export interface TranscriptMessage {
  index: number;
  role: string;
  timestamp: string;
  content: string;
  truncated: boolean;
}

export interface ArtifactFile {
  name: string;
  path: string;
  sizeBytes: number;
  preview: string;
}

export interface ConversationDetail {
  summary: ConversationSummary;
  messages: TranscriptMessage[];
  artifacts: ArtifactFile[];
}

export interface BootstrapState {
  config: AppConfig;
  instances: InstancesSnapshot;
  isPreviewMode: boolean;
}

export interface ToggleAssetRequest {
  assetId: string;
  envKey: string;
  enabled: boolean;
  mountMode?: MountMode;
  overwrite?: boolean;
  sourceEnvKey?: string;
}

export interface BatchToggleAssetsRequest {
  envKey: string;
  assetIds: string[];
  enabled: boolean;
  mountMode?: MountMode;
  overwrite?: boolean;
  sourceEnvKey?: string;
}

export interface SyncTargetAssetsRequest {
  sourceEnvKey: string;
  targetEnvKey: string;
  kindFilter?: AssetKind;
  kinds?: AssetKind[];
  mode?: SyncMode;
  overwriteExisting?: boolean;
}

export interface RemoteControlSettings {
  enabled: boolean;
  hostname: string;
  configPath: string;
  sharedWith: string[];
}

export interface UpdateRemoteControlRequest {
  instanceId: string;
  enabled: boolean;
  hostname: string;
}

export interface BundleResult {
  path: string;
  instanceCount: number;
  assetCount: number;
  includedFiles: boolean;
}
