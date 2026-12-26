import { useEffect, useMemo, useState } from 'react';
import {
  ArchiveRestore,
  ChevronRight,
  CopyCheck,
  FileText,
  FolderOpen,
  Layers,
  Plug,
  Power,
  PowerOff,
  Puzzle,
  RefreshCw,
  Search,
  Sparkles,
  Webhook,
} from 'lucide-react';
import type {
  AssetKind,
  AssetMatrixRow,
  AssetOrigin,
  AssetsMatrix,
  BatchToggleAssetsRequest,
  EnvTarget,
  GuardHealthItem,
  MountMode,
  SyncMode,
  SyncTargetAssetsRequest,
  ToggleAssetRequest,
} from '../types/models';
import { EnvBadge } from '../components/EnvBadge';
import { SegmentedControl } from '../components/SegmentedControl';
import { ConfirmActionModal } from '../components/ConfirmActionModal';
import { GuardHealthBanner } from '../components/GuardHealthBanner';

interface MatrixViewProps {
  matrix: AssetsMatrix;
  defaultWslMountMode: MountMode;
  onToggle: (request: ToggleAssetRequest) => Promise<void>;
  onBatchToggle: (request: BatchToggleAssetsRequest) => Promise<void>;
  onSyncTarget: (request: SyncTargetAssetsRequest) => Promise<void>;
  onIngest: (assetId: string, sourceEnvKey?: string) => Promise<void>;
  onIngestAllExternal: () => Promise<void>;
  onEnableGuards: (item: GuardHealthItem) => Promise<void>;
  onDismissGuardWarning: (instanceId: string) => Promise<void>;
  onOpenFolder: (path: string) => Promise<void>;
}

const ORIGIN_LABEL: Record<AssetOrigin, string> = {
  library: '总库备份',
  external: '仅在实例',
  'auto-sync': '自动同步',
};

const KIND_SCOPE_LABEL: Record<'all' | AssetKind, string> = {
  all: '全部',
  skill: 'Skills',
  plugin: '插件',
  mcp: 'MCP',
  rule: 'Rules',
  hook: 'Hooks',
};

function targetEnvHint(env: EnvTarget): string {
  if (env.kind === 'windows') return env.isolated ? 'Win·隔' : 'Win';
  if (env.kind === 'isolated-home') return 'Win·隔';
  return env.isolated ? `${env.distro}·隔` : env.distro;
}

function formatBundleMeta(row: AssetMatrixRow): string {
  if (row.kind !== 'plugin' || !row.pluginMeta) return '';
  const parts: string[] = [];
  if (row.pluginMeta.skillCount > 0) parts.push(`${row.pluginMeta.skillCount} Skills`);
  if (row.pluginMeta.mcpCount > 0) parts.push(`${row.pluginMeta.mcpCount} MCP`);
  if (row.pluginMeta.hookCount > 0) parts.push(`${row.pluginMeta.hookCount} Hooks`);
  if (row.pluginMeta.ruleCount > 0) parts.push(`${row.pluginMeta.ruleCount} Rules`);
  return parts.length > 0 ? `内含 ${parts.join(' · ')}` : '';
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

function rowSubtitle(
  row: AssetMatrixRow,
  activeTarget: EnvTarget | null,
  singleCell: AssetMatrixRow['cells'][string] | undefined,
): string {
  if (activeTarget && singleCell?.isSymlink) {
    return `软链 → ${singleCell.symlinkTarget}`;
  }
  if (activeTarget && singleCell?.disabledStaged) {
    if (row.kind === 'mcp') return '已停用 (disabled: true)';
    if (row.kind === 'hook') return '已停用 (enabled: false)';
    if (row.kind === 'rule') return '已无损暂存 (.rules-disabled)';
    return '已无损暂存 (.skills-disabled)';
  }
  if (row.kind === 'mcp' && row.mcpMeta?.summary) {
    return row.mcpMeta.summary;
  }
  if (row.kind === 'rule' && row.ruleMeta) {
    const scope = row.ruleMeta.scope === 'root' ? '全局根规则' : 'rules 目录';
    const preview = row.ruleMeta.preview ? ` · ${row.ruleMeta.preview}` : '';
    return `${scope} (${formatBytes(row.ruleMeta.sizeBytes)})${preview}`;
  }
  if (row.kind === 'hook' && row.hookMeta?.summary) {
    return row.hookMeta.summary;
  }
  if (row.kind === 'plugin') {
    const bundle = formatBundleMeta(row);
    if (bundle) return bundle;
  }
  return row.sourcePath;
}

interface PendingConfirm {
  title: string;
  description: string;
  details?: string[];
  confirmLabel: string;
  danger?: boolean;
  action: () => Promise<void>;
}

export function MatrixView({
  matrix,
  defaultWslMountMode,
  onToggle,
  onBatchToggle,
  onSyncTarget,
  onIngest,
  onIngestAllExternal,
  onEnableGuards,
  onDismissGuardWarning,
  onOpenFolder,
}: MatrixViewProps) {
  const [kindFilter, setKindFilter] = useState<'all' | AssetKind>('all');
  const [query, setQuery] = useState('');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [activeTargetKey, setActiveTargetKey] = useState<string>('compare');
  const [batchTargetKey, setBatchTargetKey] = useState<string>('');
  const [syncSourceKey, setSyncSourceKey] = useState<string>('');
  const [syncMode, setSyncMode] = useState<SyncMode>('merge');
  const [busyKeys, setBusyKeys] = useState<Record<string, boolean>>({});
  const [batchBusy, setBatchBusy] = useState(false);
  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirm | null>(null);
  const [stuck, setStuck] = useState(false);

  const instanceTargets = useMemo(
    () => matrix.environments.filter((e) => e.targetType === 'instance'),
    [matrix.environments],
  );
  const fallbackTargets = useMemo(
    () => matrix.environments.filter((e) => e.targetType !== 'instance'),
    [matrix.environments],
  );

  useEffect(() => {
    if (
      activeTargetKey !== 'compare' &&
      !matrix.environments.some((e) => e.key === activeTargetKey)
    ) {
      setActiveTargetKey('compare');
    }
    if (!batchTargetKey || !matrix.environments.some((e) => e.key === batchTargetKey)) {
      setBatchTargetKey(matrix.environments[0]?.key ?? '');
    }
  }, [matrix.environments, activeTargetKey, batchTargetKey]);

  const activeTarget = useMemo(
    () => matrix.environments.find((e) => e.key === activeTargetKey) ?? null,
    [matrix.environments, activeTargetKey],
  );

  const syncCandidates = useMemo(
    () =>
      activeTarget
        ? matrix.environments.filter(
            (e) => e.key !== activeTarget.key && e.configDirKey !== activeTarget.configDirKey,
          )
        : [],
    [matrix.environments, activeTarget],
  );

  useEffect(() => {
    if (syncCandidates.length === 0) {
      setSyncSourceKey('');
    } else if (!syncCandidates.some((c) => c.key === syncSourceKey)) {
      setSyncSourceKey(syncCandidates[0].key);
    }
  }, [syncCandidates, syncSourceKey]);

  const counts = useMemo(() => {
    let skill = 0;
    let plugin = 0;
    let mcp = 0;
    let rule = 0;
    let hook = 0;
    let external = 0;
    for (const r of matrix.rows) {
      if (r.kind === 'skill') skill++;
      else if (r.kind === 'plugin') plugin++;
      else if (r.kind === 'mcp') mcp++;
      else if (r.kind === 'rule') rule++;
      else hook++;
      if (r.origin === 'external') external++;
    }
    return { all: matrix.rows.length, skill, plugin, mcp, rule, hook, external };
  }, [matrix.rows]);

  const filteredRows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return matrix.rows.filter((row) => {
      if (kindFilter !== 'all' && row.kind !== kindFilter) return false;
      if (!q) return true;
      return (
        row.name.toLowerCase().includes(q) ||
        row.origin.toLowerCase().includes(q) ||
        (row.ruleMeta?.preview.toLowerCase().includes(q) ?? false) ||
        (row.hookMeta?.summary.toLowerCase().includes(q) ?? false) ||
        (row.mcpMeta?.summary.toLowerCase().includes(q) ?? false)
      );
    });
  }, [matrix.rows, kindFilter, query]);

  const scopeLabel = KIND_SCOPE_LABEL[kindFilter];

  const syncStats = useMemo(() => {
    if (!activeTarget || !syncSourceKey) {
      return { willEnable: 0, willUpdate: 0, willDisable: 0 };
    }
    let willEnable = 0;
    let willUpdate = 0;
    let willDisable = 0;
    for (const row of filteredRows) {
      const src = row.cells[syncSourceKey];
      const dst = row.cells[activeTarget.key];
      if (!src) continue;
      if (src.enabled) {
        if (!dst?.enabled) {
          willEnable++;
        } else if (
          src.contentHash &&
          dst.contentHash &&
          src.contentHash !== dst.contentHash
        ) {
          willUpdate++;
        }
      } else if (dst?.enabled) {
        willDisable++;
      }
    }
    return { willEnable, willUpdate, willDisable };
  }, [activeTarget, syncSourceKey, filteredRows]);

  const enabledCountForBatchTarget = useMemo(() => {
    const key = activeTarget ? activeTarget.key : batchTargetKey;
    if (!key) return 0;
    return filteredRows.filter((r) => Boolean(r.cells[key]?.enabled)).length;
  }, [activeTarget, batchTargetKey, filteredRows]);

  async function runCellToggle(req: ToggleAssetRequest) {
    const key = `${req.assetId}::${req.envKey}`;
    setBusyKeys((prev) => ({ ...prev, [key]: true }));
    try {
      await onToggle(req);
    } finally {
      setBusyKeys((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
    }
  }

  async function executeBatchForTarget(targetKey: string, enabled: boolean) {
    if (!targetKey || filteredRows.length === 0) return;
    setBatchBusy(true);
    try {
      await onBatchToggle({
        envKey: targetKey,
        assetIds: filteredRows.map((r) => r.id),
        enabled,
      });
    } finally {
      setBatchBusy(false);
    }
  }

  function requestBatchForTarget(targetKey: string, enabled: boolean) {
    if (!targetKey || filteredRows.length === 0) return;
    if (!enabled && enabledCountForBatchTarget >= 2) {
      const targetName =
        matrix.environments.find((e) => e.key === targetKey)?.label ?? targetKey;
      setPendingConfirm({
        title: `确认停用 ${scopeLabel}`,
        description: `将在「${targetName}」中无损停用 ${enabledCountForBatchTarget} 项已启用的 ${scopeLabel}，原配置与密钥均会保留。`,
        confirmLabel: `停用 ${enabledCountForBatchTarget} 项`,
        danger: true,
        action: () => executeBatchForTarget(targetKey, false),
      });
      return;
    }
    void executeBatchForTarget(targetKey, enabled);
  }

  async function executeRowToggleAll(assetId: string, enabled: boolean) {
    setBatchBusy(true);
    try {
      const seenCfg = new Set<string>();
      for (const env of matrix.environments) {
        if (seenCfg.has(env.configDirKey)) continue;
        seenCfg.add(env.configDirKey);
        await onToggle({
          assetId,
          envKey: env.key,
          enabled,
        });
      }
    } finally {
      setBatchBusy(false);
    }
  }

  function requestRowToggleAll(row: AssetMatrixRow, enabled: boolean) {
    if (!enabled) {
      setPendingConfirm({
        title: `在所有目标中停用「${row.name}」`,
        description: '所有实例与环境中该资产都将被无损停用（保留原配置与密钥，随时可重新开启）。',
        confirmLabel: '全部停用',
        danger: true,
        action: () => executeRowToggleAll(row.id, false),
      });
      return;
    }
    void executeRowToggleAll(row.id, true);
  }

  async function executeSyncFromSource() {
    if (!activeTarget || !syncSourceKey) return;
    setBatchBusy(true);
    try {
      await onSyncTarget({
        sourceEnvKey: syncSourceKey,
        targetEnvKey: activeTarget.key,
        kindFilter: kindFilter === 'all' ? undefined : kindFilter,
        mode: syncMode,
        overwriteExisting: true,
      });
    } finally {
      setBatchBusy(false);
    }
  }

  function requestSyncFromSource() {
    if (!activeTarget || !syncSourceKey) return;
    if (syncMode === 'mirror' && syncStats.willDisable > 0) {
      const srcLabel =
        syncCandidates.find((c) => c.key === syncSourceKey)?.label ?? syncSourceKey;
      setPendingConfirm({
        title: `镜像对齐确认（${scopeLabel}）`,
        description: `将按「${srcLabel}」的当前状态镜像对齐「${activeTarget.label}」：`,
        details: [
          `启用缺少项：${syncStats.willEnable} 项`,
          `覆盖更新有差异项：${syncStats.willUpdate} 项`,
          `无损停用「${activeTarget.label}」独有项：${syncStats.willDisable} 项`,
        ],
        confirmLabel: '确认镜像对齐',
        danger: true,
        action: executeSyncFromSource,
      });
      return;
    }
    void executeSyncFromSource();
  }

  async function runIngestAllExternal() {
    setBatchBusy(true);
    try {
      await onIngestAllExternal();
    } finally {
      setBatchBusy(false);
    }
  }

  function renderGlyph(kind: AssetKind) {
    if (kind === 'skill') return <Sparkles size={15} />;
    if (kind === 'mcp') return <Plug size={15} />;
    if (kind === 'rule') return <FileText size={15} />;
    if (kind === 'hook') return <Webhook size={15} />;
    return <Puzzle size={15} />;
  }

  return (
    <main className="view" onScroll={(e) => setStuck(e.currentTarget.scrollTop > 4)}>
      <div className={`view-bar ${stuck ? 'stuck' : ''}`}>
        <div className="view-bar-left">
          <SegmentedControl
            value={kindFilter}
            onChange={setKindFilter}
            ariaLabel="筛选资产类型"
            options={[
              { value: 'all', label: '全部', count: counts.all },
              { value: 'skill', label: 'Skills', count: counts.skill },
              { value: 'plugin', label: '插件', count: counts.plugin },
              { value: 'mcp', label: 'MCP', count: counts.mcp },
              { value: 'rule', label: 'Rules', count: counts.rule },
              { value: 'hook', label: 'Hooks', count: counts.hook },
            ]}
          />
        </div>
        <div className="view-bar-right">
          <div className="pm-find">
            <Search size={13} />
            <input
              type="search"
              placeholder="搜索名称、命令或摘要"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
        </div>
      </div>

      {/* Instance-first target switcher */}
      <div className="target-strip" role="tablist" aria-label="目标实例或环境">
        <button
          type="button"
          role="tab"
          aria-selected={activeTargetKey === 'compare'}
          className={`target-pill ${activeTargetKey === 'compare' ? 'on' : ''}`}
          onClick={() => setActiveTargetKey('compare')}
        >
          <Layers size={13} />
          <span>对比矩阵</span>
        </button>

        {instanceTargets.map((env) => (
          <button
            key={env.key}
            type="button"
            role="tab"
            aria-selected={activeTargetKey === env.key}
            className={`target-pill ${activeTargetKey === env.key ? 'on' : ''}`}
            onClick={() => setActiveTargetKey(env.key)}
            title={env.configPath}
          >
            <span className={`target-dot ${env.running ? 'live' : ''}`} />
            <span>{env.label}</span>
            <span className="target-env-tag">{targetEnvHint(env)}</span>
          </button>
        ))}

        {fallbackTargets.length > 0 && (
          <>
            <span className="target-divider" aria-hidden="true" />
            {fallbackTargets.map((env) => (
              <button
                key={env.key}
                type="button"
                role="tab"
                aria-selected={activeTargetKey === env.key}
                className={`target-pill muted ${activeTargetKey === env.key ? 'on' : ''}`}
                onClick={() => setActiveTargetKey(env.key)}
                title={env.configPath}
              >
                <span>{env.label}</span>
              </button>
            ))}
          </>
        )}
      </div>

      {/* Action / batch bar */}
      {activeTarget ? (
        <div className="target-action-bar">
          <div className="target-action-meta">
            <EnvBadge
              distro={activeTarget.kind === 'wsl' ? activeTarget.distro : ''}
              isolated={activeTarget.isolated}
            />
            <span className="mono hint-line target-path" title={activeTarget.configPath}>
              {activeTarget.configPath}
            </span>
          </div>
          <div className="target-action-controls">
            {syncCandidates.length > 0 && (
              <div className="sync-group">
                <select
                  className="field-select compact-select"
                  value={syncSourceKey}
                  onChange={(e) => setSyncSourceKey(e.target.value)}
                  disabled={batchBusy}
                  aria-label="选择同步源实例"
                >
                  {syncCandidates.map((c) => (
                    <option key={c.key} value={c.key}>
                      从 {c.label} 同步
                    </option>
                  ))}
                </select>
                <SegmentedControl<SyncMode>
                  variant="compact"
                  value={syncMode}
                  onChange={setSyncMode}
                  ariaLabel="同步模式"
                  options={[
                    { value: 'merge', label: '合并' },
                    { value: 'mirror', label: '镜像' },
                  ]}
                />
                <button
                  type="button"
                  className="pill-btn sm"
                  disabled={batchBusy || !syncSourceKey}
                  onClick={requestSyncFromSource}
                  title={
                    syncMode === 'merge'
                      ? `增量合并：启用缺少项 ${syncStats.willEnable}，更新差异项 ${syncStats.willUpdate}（保留本实例独有项）`
                      : `镜像对齐：启用 ${syncStats.willEnable}，更新 ${syncStats.willUpdate}，停用独有项 ${syncStats.willDisable}`
                  }
                >
                  <CopyCheck size={13} /> 同步
                  {(syncStats.willEnable + syncStats.willUpdate > 0 ||
                    (syncMode === 'mirror' && syncStats.willDisable > 0)) && (
                    <span className="hint-line tabular">
                      (
                      {syncMode === 'mirror'
                        ? `+${syncStats.willEnable}/~${syncStats.willUpdate}/-${syncStats.willDisable}`
                        : `+${syncStats.willEnable}/~${syncStats.willUpdate}`}
                      )
                    </span>
                  )}
                </button>
              </div>
            )}

            <button
              type="button"
              className="pill-btn sm"
              disabled={batchBusy || filteredRows.length === 0}
              onClick={() => requestBatchForTarget(activeTarget.key, true)}
            >
              <Power size={13} /> 全启 {scopeLabel} ({filteredRows.length})
            </button>
            <button
              type="button"
              className="pill-btn sm"
              disabled={batchBusy || filteredRows.length === 0}
              onClick={() => requestBatchForTarget(activeTarget.key, false)}
            >
              <PowerOff size={13} /> 全停 {scopeLabel} ({filteredRows.length})
            </button>
            <button
              type="button"
              className="icon-btn"
              onClick={() => void onOpenFolder(activeTarget.configPath)}
              title="打开该实例配置目录"
              aria-label="打开配置目录"
            >
              <FolderOpen size={14} />
            </button>
          </div>
        </div>
      ) : (
        <div className="target-action-bar">
          <div className="target-action-meta">
            <span className="note" style={{ fontSize: 12, color: 'var(--muted)' }}>
              默认 WSL Skill 挂载：{defaultWslMountMode === 'symlink' ? '软链' : '实体复制'}
            </span>
            {counts.external > 0 && (
              <button
                type="button"
                className="pill-btn ring sm"
                disabled={batchBusy}
                onClick={() => void runIngestAllExternal()}
                title="将所有仅在实例中的资产复制收纳进独立总库，方便跨环境复用与 ZIP 备份"
              >
                <ArchiveRestore size={13} /> 全部入库 ({counts.external})
              </button>
            )}
          </div>
          {matrix.environments.length > 0 && (
            <div className="target-action-controls">
              <select
                className="field-select compact-select"
                value={batchTargetKey}
                onChange={(e) => setBatchTargetKey(e.target.value)}
                disabled={batchBusy}
                aria-label="选择批量操作目标"
              >
                {matrix.environments.map((env) => (
                  <option key={env.key} value={env.key}>
                    {env.label} ({targetEnvHint(env)})
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="pill-btn sm"
                disabled={batchBusy || filteredRows.length === 0 || !batchTargetKey}
                onClick={() => requestBatchForTarget(batchTargetKey, true)}
              >
                <Power size={13} /> 全启 ({filteredRows.length})
              </button>
              <button
                type="button"
                className="pill-btn sm"
                disabled={batchBusy || filteredRows.length === 0 || !batchTargetKey}
                onClick={() => requestBatchForTarget(batchTargetKey, false)}
              >
                <PowerOff size={13} /> 全停 ({filteredRows.length})
              </button>
            </div>
          )}
        </div>
      )}

      <GuardHealthBanner
        report={matrix.guardHealth}
        onEnableGuards={onEnableGuards}
        onDismiss={onDismissGuardWarning}
      />

      {activeTarget && activeTarget.sharedWith.length > 0 && (
        <div className="notice-bar info">
          <i className="dot" />
          <span>
            当前与 {activeTarget.sharedWith.join('、')} 共享同一份物理配置；变更会联动生效。如需独立配置，请在「实例与环境」为对应实例开启多开隔离。
          </span>
        </div>
      )}

      <div className="section-head">
        <h2>{activeTarget ? `${activeTarget.label} · 资产与配置` : '非侵入式资产总库'}</h2>
        <span className="note">{filteredRows.length}</span>
      </div>

      <div className="list">
        {filteredRows.length === 0 ? (
          <div className="empty-state">没有匹配的 Skills、插件、MCP、Rules 或 Hooks。</div>
        ) : (
          filteredRows.map((row) => {
            const isOpen = expandedId === row.id;
            const singleCell = activeTarget ? row.cells[activeTarget.key] : undefined;
            const singleEnabled = Boolean(singleCell?.enabled);
            const singleMode: MountMode = singleCell?.mountMode ?? defaultWslMountMode;
            const singleBusy = activeTarget
              ? Boolean(busyKeys[`${row.id}::${activeTarget.key}`]) || batchBusy
              : false;
            const singleIsWslSkill = Boolean(
              activeTarget && row.kind === 'skill' && activeTarget.kind === 'wsl',
            );
            const syncSourceCell =
              activeTarget && syncSourceKey ? row.cells[syncSourceKey] : undefined;
            const hasContentDiff = Boolean(
              activeTarget &&
                syncSourceKey &&
                singleEnabled &&
                syncSourceCell?.enabled &&
                singleCell?.contentHash &&
                syncSourceCell.contentHash &&
                singleCell.contentHash !== syncSourceCell.contentHash,
            );
            const subText = rowSubtitle(row, activeTarget, singleCell);

            return (
              <div className="list-item" key={row.id}>
                <div
                  className={`row clickable ${isOpen ? 'open' : ''}`}
                  onClick={() => setExpandedId(isOpen ? null : row.id)}
                >
                  <div className="row-glyph">{renderGlyph(row.kind)}</div>

                  <div className="row-who">
                    <div className="row-title-line">
                      <span className="row-name">{row.name}</span>
                      {row.version && (
                        <span className="mono hint-line">v{row.version}</span>
                      )}
                      {row.kind === 'mcp' && row.mcpMeta && (
                        <span className="origin-chip library">
                          {row.mcpMeta.transport === 'http'
                            ? 'HTTP'
                            : row.mcpMeta.transport === 'stdio'
                              ? 'Stdio'
                              : 'MCP'}
                        </span>
                      )}
                      {row.kind === 'rule' && row.ruleMeta && (
                        <span className="origin-chip library">
                          {row.ruleMeta.scope === 'root' ? '全局规则' : 'Rule'}
                        </span>
                      )}
                      {row.kind === 'hook' &&
                        row.hookMeta?.events.slice(0, 2).map((ev) => (
                          <span key={ev} className="origin-chip library">
                            {ev}
                          </span>
                        ))}
                      <span className={`origin-chip ${row.origin}`}>
                        {ORIGIN_LABEL[row.origin]}
                      </span>
                      {row.name === 'agy-powertools' && (
                        <span className="origin-chip library">Win / WSL</span>
                      )}
                      {hasContentDiff && (
                        <span className="diff-chip">内容有差异</span>
                      )}
                    </div>
                    <div className="row-sub">
                      <span className="row-sub-path mono" title={subText}>
                        {subText}
                      </span>
                      {row.origin === 'external' && (
                        <button
                          type="button"
                          className="text-btn accent"
                          onClick={(e) => {
                            e.stopPropagation();
                            void onIngest(
                              row.id,
                              activeTarget && singleEnabled ? activeTarget.key : undefined,
                            );
                          }}
                          title="复制收纳进总库（不动原目录），便于跨环境复用与 ZIP 备份"
                        >
                          收纳进总库
                        </button>
                      )}
                      {hasContentDiff && activeTarget && (
                        <button
                          type="button"
                          className="text-btn accent"
                          disabled={singleBusy}
                          onClick={(e) => {
                            e.stopPropagation();
                            void runCellToggle({
                              assetId: row.id,
                              envKey: activeTarget.key,
                              enabled: true,
                              mountMode: singleMode,
                              overwrite: true,
                              sourceEnvKey: syncSourceKey,
                            });
                          }}
                          title="用当前所选源实例的内容覆盖更新该目标"
                        >
                          <RefreshCw size={11} /> 覆盖更新
                        </button>
                      )}
                    </div>
                  </div>

                  {activeTarget ? (
                    <div className="env-toggles" onClick={(e) => e.stopPropagation()}>
                      {singleIsWslSkill && (
                        <SegmentedControl
                          variant="compact"
                          value={singleMode}
                          onChange={(nextMode) =>
                            void runCellToggle({
                              assetId: row.id,
                              envKey: activeTarget.key,
                              enabled: singleEnabled,
                              mountMode: nextMode,
                            })
                          }
                          options={[
                            { value: 'symlink', label: '软链' },
                            { value: 'copy', label: '复制' },
                          ]}
                        />
                      )}
                      <button
                        type="button"
                        role="switch"
                        aria-checked={singleEnabled}
                        disabled={singleBusy}
                        className={`lib-switch ${singleEnabled ? 'on' : ''} ${singleBusy ? 'busy' : ''}`}
                        onClick={() =>
                          void runCellToggle({
                            assetId: row.id,
                            envKey: activeTarget.key,
                            enabled: !singleEnabled,
                            mountMode: singleMode,
                          })
                        }
                      >
                        <i />
                      </button>
                      <button
                        type="button"
                        className={`row-chev ${isOpen ? 'open' : ''}`}
                        onClick={() => setExpandedId(isOpen ? null : row.id)}
                        aria-label={isOpen ? '收起详情' : '展开详情'}
                      >
                        <ChevronRight size={15} />
                      </button>
                    </div>
                  ) : (
                    <div className="env-toggles" onClick={(e) => e.stopPropagation()}>
                      {matrix.environments.map((env) => {
                        const cell = row.cells[env.key];
                        const enabled = Boolean(cell?.enabled);
                        const mode = cell?.mountMode ?? defaultWslMountMode;
                        const showMode = enabled && row.kind === 'skill' && env.kind === 'wsl';
                        const isBusy = Boolean(busyKeys[`${row.id}::${env.key}`]) || batchBusy;

                        return (
                          <button
                            key={env.key}
                            type="button"
                            disabled={isBusy}
                            className={`env-toggle-chip ${enabled ? 'on' : ''} ${isBusy ? 'busy' : ''}`}
                            title={`${row.name} · ${env.label} (${targetEnvHint(env)})：点击${enabled ? '无损停用' : '启用'}${env.sharedWith.length ? ` · 与 ${env.sharedWith.join(', ')} 共享` : ''}`}
                            onClick={() =>
                              void runCellToggle({
                                assetId: row.id,
                                envKey: env.key,
                                enabled: !enabled,
                                mountMode: mode,
                              })
                            }
                          >
                            <span className="dot" />
                            <span>{env.label}</span>
                            {showMode && (
                              <span className="mode-tag">
                                {mode === 'symlink' ? '链' : '复'}
                              </span>
                            )}
                          </button>
                        );
                      })}

                      <button
                        type="button"
                        className={`row-chev ${isOpen ? 'open' : ''}`}
                        onClick={() => setExpandedId(isOpen ? null : row.id)}
                        aria-label={isOpen ? '收起详情' : '展开详情'}
                      >
                        <ChevronRight size={15} />
                      </button>
                    </div>
                  )}
                </div>

                <div className={`exp-wrap ${isOpen ? 'open' : ''}`}>
                  <div className="exp-inner">
                    <div className="exp-body">
                      {row.kind === 'mcp' &&
                        row.mcpMeta &&
                        (row.mcpMeta.envKeys.length > 0 || row.mcpMeta.headerKeys.length > 0) && (
                          <div className="hint-line mono" style={{ paddingBottom: 4 }}>
                            {row.mcpMeta.envKeys.length > 0 && (
                              <span>环境变量：{row.mcpMeta.envKeys.join(', ')}</span>
                            )}
                            {row.mcpMeta.envKeys.length > 0 &&
                              row.mcpMeta.headerKeys.length > 0 && <span> · </span>}
                            {row.mcpMeta.headerKeys.length > 0 && (
                              <span>请求头：{row.mcpMeta.headerKeys.join(', ')}</span>
                            )}
                            <span>（值已在预览中脱敏，磁盘原样保留）</span>
                          </div>
                        )}
                      {row.kind === 'hook' && row.hookMeta && (
                        <div className="hint-line mono" style={{ paddingBottom: 4 }}>
                          触发事件：{row.hookMeta.events.join(', ') || '未识别'} · 命令预览：
                          {row.hookMeta.summary || '（空）'}
                        </div>
                      )}
                      {row.kind === 'plugin' && row.pluginMeta && (
                        <div className="bundle-meta" style={{ paddingBottom: 4 }}>
                          {formatBundleMeta(row) || '插件包内未检测到附加 Skills / MCP / Hooks / Rules'}
                        </div>
                      )}
                      <div className="row-bulk-head">
                        <span className="hint-line">跨实例快速操作</span>
                        <div style={{ display: 'flex', gap: 10 }}>
                          {row.origin === 'library' && activeTarget && singleEnabled && (
                            <button
                              type="button"
                              className="text-btn accent"
                              disabled={batchBusy}
                              onClick={() => void onIngest(row.id, activeTarget.key)}
                              title="将当前实例中已修改的版本写回独立总库"
                            >
                              刷新总库
                            </button>
                          )}
                          <button
                            type="button"
                            className="text-btn accent"
                            disabled={batchBusy}
                            onClick={() => requestRowToggleAll(row, true)}
                          >
                            所有目标启用
                          </button>
                          <button
                            type="button"
                            className="text-btn"
                            disabled={batchBusy}
                            onClick={() => requestRowToggleAll(row, false)}
                          >
                            所有目标停用
                          </button>
                        </div>
                      </div>

                      {matrix.environments.map((env) => {
                        const cell = row.cells[env.key];
                        const enabled = Boolean(cell?.enabled);
                        const mode: MountMode = cell?.mountMode ?? defaultWslMountMode;
                        const isWslSkill = row.kind === 'skill' && env.kind === 'wsl';
                        const isBusy = Boolean(busyKeys[`${row.id}::${env.key}`]) || batchBusy;

                        return (
                          <div className="matrix-env-detail" key={env.key}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                              <span className="row-name" style={{ fontSize: 12.5 }}>{env.label}</span>
                              <EnvBadge
                                distro={env.kind === 'wsl' ? env.distro : ''}
                                isolated={env.isolated}
                              />
                              {env.sharedWith.length > 0 && (
                                <span className="hint-line">
                                  共享：{env.sharedWith.join('、')}
                                </span>
                              )}
                              <span
                                className="hint-line mono"
                                style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                              >
                                {cell?.isSymlink
                                  ? `→ ${cell.symlinkTarget}`
                                  : cell?.disabledStaged
                                    ? row.kind === 'mcp'
                                      ? '已停用 (disabled: true)'
                                      : row.kind === 'hook'
                                        ? '已停用 (enabled: false)'
                                        : row.kind === 'rule'
                                          ? '已暂存 (.rules-disabled)'
                                          : '已暂存 (.skills-disabled)'
                                    : cell?.managedByExternal
                                      ? '仅在实例中'
                                      : enabled
                                        ? '已启用'
                                        : '未启用'}
                              </span>
                            </div>

                            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexShrink: 0 }}>
                              {isWslSkill && (
                                <SegmentedControl
                                  variant="compact"
                                  value={mode}
                                  onChange={(nextMode) =>
                                    void runCellToggle({
                                      assetId: row.id,
                                      envKey: env.key,
                                      enabled,
                                      mountMode: nextMode,
                                    })
                                  }
                                  options={[
                                    { value: 'symlink', label: '软链' },
                                    { value: 'copy', label: '复制' },
                                  ]}
                                />
                              )}
                              <button
                                type="button"
                                role="switch"
                                aria-checked={enabled}
                                disabled={isBusy}
                                className={`lib-switch ${enabled ? 'on' : ''} ${isBusy ? 'busy' : ''}`}
                                onClick={() =>
                                  void runCellToggle({
                                    assetId: row.id,
                                    envKey: env.key,
                                    enabled: !enabled,
                                    mountMode: mode,
                                  })
                                }
                              >
                                <i />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>

      {(kindFilter === 'mcp' || kindFilter === 'hook' || kindFilter === 'rule') && (
        <div className="matrix-footnote">
          提示：由插件内置提供的 {KIND_SCOPE_LABEL[kindFilter]} 随插件启停联动，请在「插件」分类中统一开关。
        </div>
      )}

      {pendingConfirm && (
        <ConfirmActionModal
          title={pendingConfirm.title}
          description={pendingConfirm.description}
          details={pendingConfirm.details}
          confirmLabel={pendingConfirm.confirmLabel}
          danger={pendingConfirm.danger}
          onCancel={() => setPendingConfirm(null)}
          onConfirm={() => {
            const act = pendingConfirm.action;
            setPendingConfirm(null);
            void act();
          }}
        />
      )}
    </main>
  );
}
