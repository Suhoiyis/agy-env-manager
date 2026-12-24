import { useMemo, useState } from 'react';
import { ArchiveRestore, RefreshCw, Search } from 'lucide-react';
import type {
  AssetKind,
  AssetOrigin,
  AssetsMatrix,
  MountMode,
  ToggleAssetRequest,
} from '../types/models';
import { EnvBadge } from '../components/EnvBadge';

interface MatrixViewProps {
  matrix: AssetsMatrix;
  defaultWslMountMode: MountMode;
  onRefresh: () => Promise<void>;
  onToggle: (request: ToggleAssetRequest) => Promise<void>;
  onIngest: (assetId: string) => Promise<void>;
}

const ORIGIN_LABEL: Record<AssetOrigin, string> = {
  library: '总库托管',
  external: '外部托管',
  'auto-sync': '官方同步',
};

export function MatrixView({
  matrix,
  defaultWslMountMode,
  onRefresh,
  onToggle,
  onIngest,
}: MatrixViewProps) {
  const [kindFilter, setKindFilter] = useState<'all' | AssetKind>('all');
  const [query, setQuery] = useState('');

  const filteredRows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return matrix.rows.filter((row) => {
      if (kindFilter !== 'all' && row.kind !== kindFilter) return false;
      if (!q) return true;
      return row.name.toLowerCase().includes(q) || row.origin.toLowerCase().includes(q);
    });
  }, [matrix.rows, kindFilter, query]);

  return (
    <>
      <div className="view-header">
        <div>
          <h1 className="view-title">插件与 Skills 矩阵</h1>
          <p className="view-desc">非侵入式独立总库管理。WSL Skill 默认按单目录软链挂载，外部已有条目只读识别不抢占。</p>
        </div>
        <div className="view-actions">
          <button type="button" className="btn" onClick={onRefresh}>
            <RefreshCw size={14} /> 刷新扫描
          </button>
        </div>
      </div>

      <div className="view-scroll">
        <div className="toolbar">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div className="segmented" role="tablist">
              <button
                type="button"
                className={kindFilter === 'all' ? 'active' : ''}
                onClick={() => setKindFilter('all')}
              >
                全部 ({matrix.rows.length})
              </button>
              <button
                type="button"
                className={kindFilter === 'skill' ? 'active' : ''}
                onClick={() => setKindFilter('skill')}
              >
                Skills
              </button>
              <button
                type="button"
                className={kindFilter === 'plugin' ? 'active' : ''}
                onClick={() => setKindFilter('plugin')}
              >
                插件
              </button>
            </div>
            <div className="search-box">
              <Search size={14} />
              <input
                className="input"
                placeholder="筛选名称或来源"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>
          </div>
          <span className="hint-text">
            默认 WSL 挂载方式：{defaultWslMountMode === 'symlink' ? '软链' : '实体复制'}
          </span>
        </div>

        <div className="data-table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th className="sticky-col" style={{ minWidth: 250 }}>资产</th>
                {matrix.environments.map((env) => (
                  <th key={env.key}>
                    <EnvBadge
                      distro={env.kind === 'windows' ? '' : env.distro || env.label}
                      isolated={env.kind === 'isolated-home'}
                    />
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {filteredRows.length === 0 ? (
                <tr>
                  <td colSpan={matrix.environments.length + 1} className="empty-state">
                    没有匹配的插件或 Skill。
                  </td>
                </tr>
              ) : (
                filteredRows.map((row) => (
                  <tr key={row.id}>
                    <td className="sticky-col">
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                        <div>
                          <div style={{ fontWeight: 600 }}>
                            {row.name}
                            {row.version && (
                              <span className="hint-text mono" style={{ marginLeft: 6 }}>
                                v{row.version}
                              </span>
                            )}
                          </div>
                          <div style={{ display: 'flex', gap: 5, marginTop: 3 }}>
                            <span className="badge badge-neutral">
                              {row.kind === 'skill' ? 'Skill' : '插件'}
                            </span>
                            <span
                              className={`badge ${
                                row.origin === 'library'
                                  ? 'badge-win'
                                  : row.origin === 'external'
                                    ? 'badge-warn'
                                    : 'badge-arch'
                              }`}
                            >
                              {ORIGIN_LABEL[row.origin]}
                            </span>
                          </div>
                        </div>
                        {row.origin === 'external' && (
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => onIngest(row.id)}
                            title="复制收纳进总库（不改动外部原目录）"
                          >
                            <ArchiveRestore size={12} /> 收纳
                          </button>
                        )}
                      </div>
                    </td>

                    {matrix.environments.map((env) => {
                      const cell = row.cells[env.key] ?? {
                        enabled: false,
                        present: false,
                        disabledStaged: false,
                        mountMode: defaultWslMountMode,
                        isSymlink: false,
                        symlinkTarget: '',
                        managedByExternal: false,
                        blockedReason: null,
                      };
                      const blocked = Boolean(cell.blockedReason);
                      const isWslSkill = row.kind === 'skill' && env.kind === 'wsl';
                      const nextMode: MountMode = cell.mountMode === 'symlink' ? 'copy' : 'symlink';

                      return (
                        <td key={env.key}>
                          <div className="matrix-cell">
                            <div className="matrix-cell-top">
                              <button
                                type="button"
                                role="switch"
                                aria-checked={cell.enabled}
                                aria-label={`${row.name} 在 ${env.label} 中${cell.enabled ? '关闭' : '开启'}`}
                                className={`switch ${cell.enabled ? 'checked' : ''}`}
                                disabled={blocked}
                                title={cell.blockedReason ?? undefined}
                                onClick={() =>
                                  onToggle({
                                    assetId: row.id,
                                    envKey: env.key,
                                    enabled: !cell.enabled,
                                    mountMode: cell.mountMode,
                                  })
                                }
                              >
                                <span className="switch-thumb" />
                              </button>
                              {blocked ? (
                                <span className="hint-text">仅限 Windows</span>
                              ) : isWslSkill ? (
                                <button
                                  type="button"
                                  className="matrix-mode-btn"
                                  onClick={() =>
                                    onToggle({
                                      assetId: row.id,
                                      envKey: env.key,
                                      enabled: cell.enabled,
                                      mountMode: nextMode,
                                    })
                                  }
                                  title="点击切换软链 / 实体复制"
                                >
                                  {cell.mountMode === 'symlink' ? '软链' : '复制'}
                                </button>
                              ) : (
                                <span className="hint-text">
                                  {cell.managedByExternal
                                    ? '外部'
                                    : row.origin === 'auto-sync'
                                      ? '自动同步'
                                      : cell.enabled
                                        ? '已启用'
                                        : '未启用'}
                                </span>
                              )}
                            </div>
                            {cell.disabledStaged && (
                              <span className="hint-text">已暂存 (.skills-disabled)</span>
                            )}
                          </div>
                        </td>
                      );
                    })}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}
