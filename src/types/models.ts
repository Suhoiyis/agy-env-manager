export type EnvPolicy = 'auto-follow' | 'locked';
export type AssetKind = 'skill' | 'plugin';
export type AssetOrigin = 'library' | 'external' | 'auto-sync';
export type MountMode = 'symlink' | 'copy';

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
  iconPath: string;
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
}

export interface AssetMatrixRow {
  id: string;
  kind: AssetKind;
  name: string;
  origin: AssetOrigin;
  version: string;
  sourcePath: string;
  windowsOnly: boolean;
  cells: Record<string, AssetCellState>;
}

export interface AssetsMatrix {
  environments: EnvTarget[];
  rows: AssetMatrixRow[];
  warnings: string[];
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
}

export interface BatchToggleAssetsRequest {
  envKey: string;
  assetIds: string[];
  enabled: boolean;
  mountMode?: MountMode;
}

export interface SyncTargetAssetsRequest {
  sourceEnvKey: string;
  targetEnvKey: string;
  kindFilter?: AssetKind;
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
