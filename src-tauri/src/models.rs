use std::collections::HashMap;
use serde::{Deserialize, Serialize};

fn default_true() -> bool {
    true
}

pub fn default_no_proxy() -> String {
    "localhost,127.0.0.1,::1".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "kebab-case")]
pub enum ProxyMode {
    #[default]
    System,
    Custom,
    Direct,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProxyConfig {
    #[serde(default)]
    pub mode: ProxyMode,
    #[serde(default)]
    pub url: String,
    #[serde(default = "default_no_proxy")]
    pub no_proxy: String,
    #[serde(default = "default_true")]
    pub auto_adapt_wsl_nat: bool,
}

impl Default for ProxyConfig {
    fn default() -> Self {
        Self {
            mode: ProxyMode::System,
            url: String::new(),
            no_proxy: default_no_proxy(),
            auto_adapt_wsl_nat: true,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "kebab-case")]
pub enum InstanceProxyMode {
    #[default]
    Inherit,
    System,
    Custom,
    Direct,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct InstanceProxyConfig {
    #[serde(default)]
    pub mode: InstanceProxyMode,
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub no_proxy: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyDiagnostics {
    pub system_proxy_url: String,
    pub system_proxy_source: String,
    pub wsl_networking_mode: String,
    pub wsl_auto_proxy: bool,
    pub wsl_config_exists: bool,
    pub wsl_gateway_ip: Option<String>,
    pub effective_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TestProxyRequest {
    #[serde(default)]
    pub mode: ProxyMode,
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub no_proxy: String,
    #[serde(default = "default_true")]
    pub auto_adapt_wsl_nat: bool,
    pub distro: Option<String>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum ProxyCheckStatus {
    Ok,
    Warn,
    Fail,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum ProxyRegionStatus {
    Supported,
    Limited,
    Unsupported,
    Unknown,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyTestResult {
    pub ok: bool,
    pub verdict: ProxyCheckStatus,
    pub latency_ms: u64,
    pub effective_url: String,
    pub target_url: String,
    pub status_code: Option<u16>,
    pub antigravity_reachable: bool,
    pub antigravity_status_code: Option<u16>,
    pub antigravity_latency_ms: Option<u64>,
    pub region_code: Option<String>,
    pub region_status: ProxyRegionStatus,
    pub region_source: String,
    pub message: String,
    pub hint: String,
    pub wsl_networking_mode: String,
    pub wsl_gateway_ip: Option<String>,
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
    Mcp,
    Rule,
    Hook,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuleMetadata {
    pub scope: String,
    pub size_bytes: u64,
    pub preview: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HookMetadata {
    #[serde(default)]
    pub events: Vec<String>,
    pub summary: String,
    pub has_windows_path: bool,
    pub has_posix_path: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginBundleMeta {
    pub skill_count: usize,
    pub mcp_count: usize,
    pub hook_count: usize,
    pub rule_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum SyncMode {
    Merge,
    Mirror,
}

impl Default for SyncMode {
    fn default() -> Self {
        Self::Merge
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewInstanceSyncOptions {
    #[serde(default = "default_true")]
    pub sync_user_settings: bool,
    #[serde(default = "default_true")]
    pub sync_skills: bool,
    #[serde(default = "default_true")]
    pub sync_plugins: bool,
    #[serde(default = "default_true")]
    pub sync_rules: bool,
    #[serde(default)]
    pub sync_mcp: bool,
    #[serde(default)]
    pub sync_hooks: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpMetadata {
    pub transport: String,
    pub summary: String,
    pub has_windows_path: bool,
    pub has_posix_path: bool,
    #[serde(default)]
    pub env_keys: Vec<String>,
    #[serde(default)]
    pub header_keys: Vec<String>,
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

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum IconMode {
    None,
    Auto,
    CustomBadge,
    CustomFull,
}

impl Default for IconMode {
    fn default() -> Self {
        Self::Auto
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShortcutStatus {
    pub desktop_exists: bool,
    pub start_menu_exists: bool,
    pub desktop_path: String,
    pub start_menu_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GuardHealthItem {
    pub instance_id: String,
    pub instance_name: String,
    pub distro: String,
    pub env_key: String,
    pub missing_guards: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GuardHealthReport {
    pub windows_enabled_guards: Vec<String>,
    pub items: Vec<GuardHealthItem>,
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
    #[serde(default)]
    pub icon_mode: IconMode,
    pub icon_path: String,
    #[serde(default)]
    pub proxy: InstanceProxyConfig,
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

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum AutoUpdatePolicy {
    PrimaryOnly,
    AllOn,
    AllOff,
}

impl Default for AutoUpdatePolicy {
    fn default() -> Self {
        Self::PrimaryOnly
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GlobalInstancePrefs {
    #[serde(default)]
    pub initialized: bool,
    #[serde(default)]
    pub keep_computer_awake: bool,
    #[serde(default)]
    pub run_in_background: bool,
    #[serde(default = "default_true")]
    pub enable_notifications: bool,
    #[serde(default = "default_true")]
    pub enable_sounds: bool,
    #[serde(default)]
    pub auto_update_policy: AutoUpdatePolicy,
    #[serde(default)]
    pub primary_instance_id: String,
}

impl Default for GlobalInstancePrefs {
    fn default() -> Self {
        Self {
            initialized: false,
            keep_computer_awake: false,
            run_in_background: false,
            enable_notifications: true,
            enable_sounds: true,
            auto_update_policy: AutoUpdatePolicy::PrimaryOnly,
            primary_instance_id: String::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "kebab-case")]
pub enum CloseBehavior {
    #[default]
    Ask,
    MinimizeToTray,
    Exit,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub enum LanguagePref {
    #[default]
    #[serde(rename = "system")]
    System,
    #[serde(rename = "zh-CN")]
    ZhCn,
    #[serde(rename = "en-US")]
    EnUs,
}

impl LanguagePref {
    pub fn resolve_is_english(&self) -> bool {
        match self {
            LanguagePref::ZhCn => false,
            LanguagePref::EnUs => true,
            LanguagePref::System => system_locale_is_english(),
        }
    }
}

fn system_locale_is_english() -> bool {
    #[cfg(windows)]
    {
        #[link(name = "kernel32")]
        extern "system" {
            fn GetUserDefaultUILanguage() -> u16;
        }
        let lang_id = unsafe { GetUserDefaultUILanguage() };
        // Primary language ID 0x04 is LANG_CHINESE
        (lang_id & 0x03ff) != 0x04
    }
    #[cfg(not(windows))]
    {
        let raw = std::env::var("LC_ALL")
            .or_else(|_| std::env::var("LANG"))
            .unwrap_or_else(|_| "zh-CN".to_string());
        !raw.to_lowercase().starts_with("zh")
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppMetaInfo {
    pub app_name: String,
    pub version: String,
    pub git_commit: String,
    pub git_commit_date: String,
    pub build_date: String,
    pub tauri_version: String,
    pub rustc_version: String,
    pub os_info: String,
    pub author: String,
    pub repo_url: String,
    pub issues_url: String,
    pub license_name: String,
    pub config_dir: String,
    pub profiles_root: String,
    pub library_root: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProcessChildEntry {
    pub pid: u32,
    pub name: String,
    pub role: String,
    pub memory_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProcessTreeEntry {
    pub id: String,
    pub kind: String,
    pub name: String,
    pub instance_id: Option<String>,
    pub distro: String,
    pub pid: u32,
    pub cdp_port: String,
    pub start_time: String,
    pub memory_bytes: u64,
    pub process_count: usize,
    pub children: Vec<ProcessChildEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProcessExplorerSnapshot {
    pub collected_at: String,
    pub total_memory_bytes: u64,
    pub entries: Vec<ProcessTreeEntry>,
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
    #[serde(default)]
    pub global_instance_prefs: GlobalInstancePrefs,
    #[serde(default = "default_true")]
    pub separate_taskbar_icons: bool,
    #[serde(default)]
    pub close_behavior: CloseBehavior,
    #[serde(default)]
    pub language: LanguagePref,
    #[serde(default)]
    pub dismissed_guard_warnings: Vec<String>,
    #[serde(default)]
    pub proxy: ProxyConfig,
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
    pub separate_taskbar_icons: Option<bool>,
    pub close_behavior: Option<CloseBehavior>,
    pub language: Option<LanguagePref>,
    pub proxy: Option<ProxyConfig>,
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
    #[serde(default)]
    pub content_hash: String,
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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mcp_meta: Option<McpMetadata>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rule_meta: Option<RuleMetadata>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hook_meta: Option<HookMetadata>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plugin_meta: Option<PluginBundleMeta>,
    pub cells: HashMap<String, AssetCellState>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetsMatrix {
    pub environments: Vec<EnvTarget>,
    pub rows: Vec<AssetMatrixRow>,
    #[serde(default)]
    pub warnings: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub guard_health: Option<GuardHealthReport>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToggleAssetRequest {
    pub asset_id: String,
    pub env_key: String,
    pub enabled: bool,
    pub mount_mode: Option<MountMode>,
    #[serde(default)]
    pub overwrite: Option<bool>,
    #[serde(default)]
    pub source_env_key: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchToggleAssetsRequest {
    pub env_key: String,
    pub asset_ids: Vec<String>,
    pub enabled: bool,
    pub mount_mode: Option<MountMode>,
    #[serde(default)]
    pub overwrite: Option<bool>,
    #[serde(default)]
    pub source_env_key: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncTargetAssetsRequest {
    pub source_env_key: String,
    pub target_env_key: String,
    pub kind_filter: Option<AssetKind>,
    #[serde(default)]
    pub kinds: Option<Vec<AssetKind>>,
    #[serde(default)]
    pub mode: Option<SyncMode>,
    #[serde(default)]
    pub overwrite_existing: Option<bool>,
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
pub struct GlobalPrefsState {
    pub prefs: GlobalInstancePrefs,
    pub resolved_primary_id: String,
    pub resolved_primary_name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GlobalPrefsSyncResult {
    pub prefs: GlobalInstancePrefs,
    pub resolved_primary_id: String,
    pub resolved_primary_name: String,
    pub synced_instances: usize,
    pub running_need_restart: Vec<String>,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstancePrefsStatus {
    pub keep_computer_awake: bool,
    pub run_in_background: bool,
    pub auto_check_for_updates: bool,
    pub enable_notifications: bool,
    pub enable_sounds: bool,
    pub expected_auto_update: bool,
    pub is_primary: bool,
    pub aligned: bool,
    pub drift_labels: Vec<String>,
    pub shared_config_with: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncInstancePrefsResult {
    pub status: InstancePrefsStatus,
    pub running_need_restart: bool,
    pub inherited_keys: usize,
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn language_pref_serde_roundtrip() {
        assert_eq!(serde_json::to_string(&LanguagePref::System).unwrap(), r#""system""#);
        assert_eq!(serde_json::to_string(&LanguagePref::ZhCn).unwrap(), r#""zh-CN""#);
        assert_eq!(serde_json::to_string(&LanguagePref::EnUs).unwrap(), r#""en-US""#);

        assert_eq!(serde_json::from_str::<LanguagePref>(r#""system""#).unwrap(), LanguagePref::System);
        assert_eq!(serde_json::from_str::<LanguagePref>(r#""zh-CN""#).unwrap(), LanguagePref::ZhCn);
        assert_eq!(serde_json::from_str::<LanguagePref>(r#""en-US""#).unwrap(), LanguagePref::EnUs);
    }

    #[test]
    fn language_pref_defaults_to_system_when_missing() {
        let raw = r#"{
            "schemaVersion": 1,
            "antigravityExe": "",
            "profilesRoot": "",
            "libraryRoot": "",
            "defaultWslMountMode": "symlink",
            "pollIntervalSeconds": 3,
            "instances": []
        }"#;
        let cfg: AppConfig = serde_json::from_str(raw).unwrap();
        assert_eq!(cfg.language, LanguagePref::System);
    }

    #[test]
    fn language_pref_resolve_explicit_values() {
        assert!(!LanguagePref::ZhCn.resolve_is_english());
        assert!(LanguagePref::EnUs.resolve_is_english());
    }
}
