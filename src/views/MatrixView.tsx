import { useMemo, useState } from 'react';
import { ChevronRight, Puzzle, Search, Sparkles } from 'lucide-react';
import type {
  AssetKind,
  AssetOrigin,
  AssetsMatrix,
  MountMode,
  ToggleAssetRequest,
} from '../types/models';
import { EnvBadge } from '../components/EnvBadge';
import { SegmentedControl } from '../components/SegmentedControl';

interface MatrixViewProps {
  matrix: AssetsMatrix;
  defaultWslMountMode: MountMode;
  onToggle: (request: ToggleAssetRequest) => Promise<void>;
  onIngest: (assetId: string) => Promise<void>;
}

const ORIGIN_LABEL: Record<AssetOrigin, string> = {
  library: '总库',
  external: '外部',
  'auto-sync': '自动同步',
};

export function MatrixView({
  matrix,
  defaultWslMountMode,
  onToggle,
  onIngest,
}: MatrixViewProps) {
  const [kindFilter, setKindFilter] = useState<'all' | AssetKind>('all');
  const [query, setQuery] = useState('');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [stuck, setStuck] = useState(false);

  const counts = useMemo(() => {
    let skills = 0;
    let plugins = 0;
    for (const r of matrix.rows) {
      if (r.kind === 'skill') skills++;
      else plugins++;
    }
    return { all: matrix.rows.length, skill: skills, plugin: plugins };
  }, [matrix.rows]);

  const filteredRows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return matrix.rows.filter((row) => {
      if (kindFilter !== 'all' && row.kind !== kindFilter) return false;
      if (!q) return true;
      return row.name.toLowerCase().includes(q) || row.origin.toLowerCase().includes(q);
    });
  }, [matrix.rows, kindFilter, query]);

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
            ]}
          />
        </div>
        <div className="view-bar-right">
          <div className="pm-find">
            <Search size={13} />
            <input
              type="search"
              placeholder="搜索名称或来源"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
        </div>
      </div>

      <div className="section-head">
        <h2>非侵入式资产总库</h2>
        <span className="note">
          默认 WSL Skill 挂载：{defaultWslMountMode === 'symlink' ? '软链' : '实体复制'}
        </span>
      </div>

      <div className="list">
        {filteredRows.length === 0 ? (
          <div className="empty-state">没有匹配的插件或 Skill。</div>
        ) : (
          filteredRows.map((row) => {
            const isOpen = expandedId === row.id;
            return (
              <div className="list-item" key={row.id}>
                <div
                  className={`row clickable ${isOpen ? 'open' : ''}`}
                  onClick={() => setExpandedId(isOpen ? null : row.id)}
                >
                  <div className="row-glyph">
                    {row.kind === 'skill' ? <Sparkles size={15} /> : <Puzzle size={15} />}
                  </div>

                  <div className="row-who">
                    <div className="row-title-line">
                      <span className="row-name">{row.name}</span>
                      {row.version && (
                        <span className="mono hint-line">v{row.version}</span>
                      )}
                      <span className={`origin-chip ${row.origin}`}>
                        {ORIGIN_LABEL[row.origin]}
                      </span>
                    </div>
                    <div className="row-sub">
                      <span className="row-sub-path mono" title={row.sourcePath}>
                        {row.sourcePath}
                      </span>
                      {row.origin === 'external' && (
                        <button
                          type="button"
                          className="text-btn accent"
                          onClick={(e) => {
                            e.stopPropagation();
                            void onIngest(row.id);
                          }}
                          title="复制收纳进总库（不动原目录）"
                        >
                          收纳进总库
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="env-toggles" onClick={(e) => e.stopPropagation()}>
                    {matrix.environments.map((env) => {
                      const cell = row.cells[env.key];
                      const enabled = Boolean(cell?.enabled);
                      const blocked = Boolean(cell?.blockedReason);
                      const mode = cell?.mountMode ?? defaultWslMountMode;
                      const showMode = enabled && row.kind === 'skill' && env.kind === 'wsl';

                      return (
                        <button
                          key={env.key}
                          type="button"
                          disabled={blocked}
                          className={`env-toggle-chip ${enabled ? 'on' : ''} ${blocked ? 'blocked' : ''}`}
                          title={
                            cell?.blockedReason ??
                            `${row.name} · ${env.label}：点击${enabled ? '无损停用' : '启用'}`
                          }
                          onClick={() =>
                            void onToggle({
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
                </div>

                <div className={`exp-wrap ${isOpen ? 'open' : ''}`}>
                  <div className="exp-inner">
                    <div className="exp-body">
                      {matrix.environments.map((env) => {
                        const cell = row.cells[env.key];
                        const enabled = Boolean(cell?.enabled);
                        const blocked = Boolean(cell?.blockedReason);
                        const mode: MountMode = cell?.mountMode ?? defaultWslMountMode;
                        const isWslSkill = row.kind === 'skill' && env.kind === 'wsl';

                        return (
                          <div className="matrix-env-detail" key={env.key}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                              <EnvBadge
                                distro={env.kind === 'windows' ? '' : env.distro || env.label}
                                isolated={env.kind === 'isolated-home'}
                              />
                              <span className="hint-line mono" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                {blocked
                                  ? cell?.blockedReason
                                  : cell?.isSymlink
                                    ? `→ ${cell.symlinkTarget}`
                                    : cell?.disabledStaged
                                      ? '已暂存 (.skills-disabled)'
                                      : cell?.managedByExternal
                                        ? '外部托管目录'
                                        : enabled
                                          ? '已启用'
                                          : '未启用'}
                              </span>
                            </div>

                            {!blocked && (
                              <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexShrink: 0 }}>
                                {isWslSkill && (
                                  <SegmentedControl
                                    variant="compact"
                                    value={mode}
                                    onChange={(nextMode) =>
                                      void onToggle({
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
                                  className={`lib-switch ${enabled ? 'on' : ''}`}
                                  onClick={() =>
                                    void onToggle({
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
                            )}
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
    </main>
  );
}
