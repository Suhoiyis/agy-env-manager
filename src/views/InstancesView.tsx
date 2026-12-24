import { useState } from 'react';
import {
  AlertTriangle,
  Edit3,
  Lock,
  Play,
  Plus,
  RefreshCw,
  Square,
  Trash2,
  Unlock,
} from 'lucide-react';
import type {
  InstanceProfile,
  InstancesSnapshot,
  RunningInstance,
} from '../types/models';
import { EnvBadge } from '../components/EnvBadge';
import { InstanceModal } from '../components/InstanceModal';
import { DeleteInstanceModal } from '../components/DeleteInstanceModal';

interface InstancesViewProps {
  snapshot: InstancesSnapshot;
  profilesRoot: string;
  onRefresh: () => Promise<void>;
  onSaveProfile: (profile: InstanceProfile) => Promise<void>;
  onDeleteProfile: (instanceId: string, deleteData: boolean) => Promise<void>;
  onAdopt: (running: RunningInstance) => Promise<void>;
  onLaunch: (instanceId: string) => Promise<void>;
  onStop: (instanceId: string) => Promise<void>;
  onSyncEnv: (instanceId: string, action: 'adopt-live' | 'restart-locked') => Promise<void>;
}

export function InstancesView({
  snapshot,
  profilesRoot,
  onRefresh,
  onSaveProfile,
  onDeleteProfile,
  onAdopt,
  onLaunch,
  onStop,
  onSyncEnv,
}: InstancesViewProps) {
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<InstanceProfile | null>(null);
  const [deleting, setDeleting] = useState<InstanceProfile | null>(null);

  function openNew() {
    setEditing(null);
    setModalOpen(true);
  }

  function openEdit(profile: InstanceProfile) {
    setEditing(profile);
    setModalOpen(true);
  }

  async function togglePolicy(profile: InstanceProfile) {
    await onSaveProfile({
      ...profile,
      envPolicy: profile.envPolicy === 'auto-follow' ? 'locked' : 'auto-follow',
    });
  }

  return (
    <>
      <div className="view-header">
        <div>
          <h1 className="view-title">实例与环境</h1>
          <p className="view-desc">接管运行中的 Antigravity 实例，实时追踪所处环境并按策略自动跟随或锁定。</p>
        </div>
        <div className="view-actions">
          <button type="button" className="btn" onClick={onRefresh}>
            <RefreshCw size={14} /> 刷新
          </button>
          <button type="button" className="btn btn-primary" onClick={openNew}>
            <Plus size={14} /> 新建实例
          </button>
        </div>
      </div>

      <div className="view-scroll">
        {snapshot.wslError && (
          <div className="banner banner-warn">
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <AlertTriangle size={15} />
              <span>WSL 枚举异常：{snapshot.wslError}</span>
            </div>
          </div>
        )}

        {snapshot.unmanaged.length > 0 && (
          <div className="banner banner-info" style={{ flexDirection: 'column', alignItems: 'stretch' }}>
            <div style={{ fontWeight: 600 }}>
              发现 {snapshot.unmanaged.length} 个未纳管的运行中实例
            </div>
            <div className="unmanaged-list">
              {snapshot.unmanaged.map((item) => (
                <div className="unmanaged-row" key={`${item.pid}-${item.userDataDir}`}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                    <span className="status-dot run" />
                    <span className="mono">PID {item.pid}</span>
                    <EnvBadge distro={item.stateDistro || item.distro} />
                    <span className="mono path-cell" title={item.userDataDir}>{item.userDataDir}</span>
                  </div>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => onAdopt(item)}
                  >
                    一键纳管
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="data-table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>实例名称</th>
                <th>状态</th>
                <th>当前环境</th>
                <th>切换策略</th>
                <th>隔离模式</th>
                <th>User Data 目录</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {snapshot.managed.length === 0 ? (
                <tr>
                  <td colSpan={7} className="empty-state">
                    暂未纳管任何实例。你可以点击上方「新建实例」，或从发现的运行实例中一键纳管。
                  </td>
                </tr>
              ) : (
                snapshot.managed.map((item) => {
                  const { profile } = item;
                  return (
                    <tr key={profile.id}>
                      <td>
                        <div style={{ fontWeight: 600 }}>{profile.name}</div>
                        {item.cdpPort && (
                          <div className="mono hint-text">CDP :{item.cdpPort}</div>
                        )}
                      </td>
                      <td>
                        <span className={`badge ${item.running ? 'badge-run' : 'badge-stop'}`}>
                          <span className={`status-dot ${item.running ? 'run' : 'stop'}`} />
                          {item.running ? `运行中 ${item.pid ?? ''}` : '未运行'}
                        </span>
                      </td>
                      <td>
                        <EnvBadge distro={item.liveDistro} />
                        {item.envMismatch && (
                          <div className="mismatch-box">
                            <span>已偏离锁定环境：{profile.preferredDistro || 'Windows'}</span>
                            <button
                              type="button"
                              className="btn btn-sm"
                              onClick={() => onSyncEnv(profile.id, 'adopt-live')}
                            >
                              同步为当前环境
                            </button>
                            <button
                              type="button"
                              className="btn btn-sm"
                              onClick={() => onSyncEnv(profile.id, 'restart-locked')}
                            >
                              按锁定环境重启
                            </button>
                          </div>
                        )}
                      </td>
                      <td>
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => togglePolicy(profile)}
                          title="点击切换自动跟随/锁定"
                        >
                          {profile.envPolicy === 'locked' ? (
                            <>
                              <Lock size={12} /> 锁定
                            </>
                          ) : (
                            <>
                              <Unlock size={12} /> 自动跟随
                            </>
                          )}
                        </button>
                      </td>
                      <td>
                        {profile.isolateHome ? (
                          <span className="badge badge-iso">
                            {profile.isolateUserProfile ? 'HOME+UP' : '独立 HOME'}
                          </span>
                        ) : (
                          <span className="badge badge-neutral">环境默认</span>
                        )}
                      </td>
                      <td className="mono path-cell" title={profile.userDataDir}>
                        {profile.userDataDir}
                      </td>
                      <td>
                        <div className="row-actions">
                          {item.running ? (
                            <button
                              type="button"
                              className="btn btn-sm"
                              onClick={() => onStop(profile.id)}
                              title="停止实例"
                            >
                              <Square size={12} /> 停止
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="btn btn-primary btn-sm"
                              onClick={() => onLaunch(profile.id)}
                              title="启动实例"
                            >
                              <Play size={12} /> 启动
                            </button>
                          )}
                          <button
                            type="button"
                            className="btn btn-sm btn-ghost"
                            onClick={() => openEdit(profile)}
                            aria-label="编辑"
                            title="编辑"
                          >
                            <Edit3 size={14} />
                          </button>
                          <button
                            type="button"
                            className="btn btn-sm btn-ghost"
                            onClick={() => setDeleting(profile)}
                            aria-label="删除"
                            title="删除"
                          >
                            <Trash2 size={14} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {modalOpen && (
        <InstanceModal
          existing={editing}
          wslDistros={snapshot.wslDistros}
          profilesRoot={profilesRoot}
          onClose={() => setModalOpen(false)}
          onSave={onSaveProfile}
        />
      )}

      {deleting && (
        <DeleteInstanceModal
          profile={deleting}
          onClose={() => setDeleting(null)}
          onConfirm={async (deleteData) => {
            await onDeleteProfile(deleting.id, deleteData);
            setDeleting(null);
          }}
        />
      )}
    </>
  );
}
