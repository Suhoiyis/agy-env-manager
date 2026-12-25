use std::collections::HashMap;
use serde::{Deserialize, Serialize};

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub enum EnvPolicy {
    #[serde(rename = "auto-follow")]
    AutoFollow,
    #[serde(rename = "locked")]
    Locked,
}

impl Default for EnvPolicy {
    fn default() -> Self {
        Self::AutoFollow
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum AssetKind {
    Skill,
    Plugin,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub enum AssetOrigin {
    #[serde(rename = "library")]
    Library,
    #[serde(rename = "external")]
    External,
    #[serde(rename = "auto-sync")]
    AutoSync,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum MountMode {
    Symlink,
    Copy,
}

impl Default for MountMode {
    fn default() -> Self {
        Self::Symlink
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstanceProfile {
    pub id: String,
    pub name: String,
    pub user_data_dir: String,
    pub env_policy: EnvPolicy,
    pub preferred_distro: String,
    pub last_seen_distro: String,
    pub isolate_home: bool,
    pub isolate_user_profile: bool,
    #[serde(default = "default_true")]
    pub isolate_config: bool,
    #[serde(default = "default_true")]
    pub isolate_conversations: bool,
    pub home_dir: String,
    #[serde(default)]
    pub wsl_home_dir: String,
    pub icon_path: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunningInstance {
    pub pid: u32,
    pub user_data_dir: String,
    pub distro: String,
    pub state_distro: String,
    pub has_distro_flag: bool,
    pub cdp_port: String,
    pub start_time: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstanceViewItem {
    pub profile: InstanceProfile,
    pub running: bool,
    pub pid: Option<u32>,
    pub cdp_port: String,
    pub live_distro: String,
    pub env_mismatch: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppConfig {
    pub schema_version: u32,
    pub antigravity_exe: String,
    pub profiles_root: String,
    pub library_root: String,
    pub default_wsl_mount_mode: MountMode,
    pub poll_interval_seconds: u64,
    #[serde(default = "default_true")]
    pub default_isolate_config: bool,
    #[serde(default = "default_true")]
    pub default_isolate_conversations: bool,
    #[serde(default = "default_true")]
    pub default_isolate_user_profile: bool,
    pub instances: Vec<InstanceProfile>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettingsPatch {
    pub antigravity_exe: Option<String>,
    pub profiles_root: Option<String>,
    pub library_root: Option<String>,
    pub default_wsl_mount_mode: Option<MountMode>,
    pub poll_interval_seconds: Option<u64>,
    pub default_isolate_config: Option<bool>,
    pub default_isolate_conversations: Option<bool>,
    pub default_isolate_user_profile: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstancesSnapshot {
    pub wsl_distros: Vec<String>,
    pub wsl_error: Option<String>,
    pub managed: Vec<InstanceViewItem>,
    pub unmanaged: Vec<RunningInstance>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EnvSwitchedEvent {
    pub instance_id: String,
    pub instance_name: String,
    pub previous_distro: String,
    pub new_distro: String,
    pub policy: EnvPolicy,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EnvBinding {
    pub enabled: bool,
    pub mount_mode: MountMode,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryItem {
    pub id: String,
    pub kind: AssetKind,
    pub name: String,
    pub origin: AssetOrigin,
    pub source_path: String,
    pub version: String,
    pub env_bindings: HashMap<String, EnvBinding>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryManifest {
    pub schema_version: u32,
    pub items: Vec<LibraryItem>,
}

impl Default for LibraryManifest {
    fn default() -> Self {
        Self {
            schema_version: 1,
            items: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EnvTarget {
    pub key: String,
    pub label: String,
    pub kind: String,
    pub target_type: String,
    pub instance_id: Option<String>,
    pub distro: String,
    pub home_dir: String,
    pub isolated: bool,
    pub running: bool,
    pub config_dir_key: String,
    pub shared_with: Vec<String>,
    pub config_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetCellState {
    pub enabled: bool,
    pub present: bool,
    pub disabled_staged: bool,
    pub mount_mode: MountMode,
    pub is_symlink: bool,
    pub symlink_target: String,
    pub managed_by_external: bool,
    pub blocked_reason: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetMatrixRow {
    pub id: String,
    pub kind: AssetKind,
    pub name: String,
    pub origin: AssetOrigin,
    pub version: String,
    pub source_path: String,
    pub windows_only: bool,
    pub cells: HashMap<String, AssetCellState>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetsMatrix {
    pub environments: Vec<EnvTarget>,
    pub rows: Vec<AssetMatrixRow>,
    #[serde(default)]
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToggleAssetRequest {
    pub asset_id: String,
    pub env_key: String,
    pub enabled: bool,
    pub mount_mode: Option<MountMode>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchToggleAssetsRequest {
    pub env_key: String,
    pub asset_ids: Vec<String>,
    pub enabled: bool,
    pub mount_mode: Option<MountMode>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncTargetAssetsRequest {
    pub source_env_key: String,
    pub target_env_key: String,
    pub kind_filter: Option<AssetKind>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteControlSettings {
    pub enabled: bool,
    pub hostname: String,
    pub config_path: String,
    pub shared_with: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateRemoteControlRequest {
    pub instance_id: String,
    pub enabled: bool,
    pub hostname: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConversationSummary {
    pub id: String,
    pub env_key: String,
    pub env_label: String,
    pub title: String,
    pub summary: String,
    pub updated_at: String,
    pub message_count: usize,
    pub artifact_count: usize,
    pub size_bytes: u64,
    pub brain_dir: String,
    pub source: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscriptMessage {
    pub index: usize,
    pub role: String,
    pub timestamp: String,
    pub content: String,
    pub truncated: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArtifactFile {
    pub name: String,
    pub path: String,
    pub size_bytes: u64,
    pub preview: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConversationDetail {
    pub summary: ConversationSummary,
    pub messages: Vec<TranscriptMessage>,
    pub artifacts: Vec<ArtifactFile>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BootstrapState {
    pub config: AppConfig,
    pub instances: InstancesSnapshot,
    pub is_preview_mode: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BundleResult {
    pub path: String,
    pub instance_count: usize,
    pub asset_count: usize,
    pub included_files: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportBundleData {
    pub schema_version: u32,
    pub exported_at: String,
    pub config: AppConfig,
    pub library_manifest: LibraryManifest,
}
