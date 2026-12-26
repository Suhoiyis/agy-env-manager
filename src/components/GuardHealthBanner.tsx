import { ShieldAlert } from 'lucide-react';
import type { GuardHealthItem, GuardHealthReport } from '../types/models';

interface GuardHealthBannerProps {
  report: GuardHealthReport | undefined;
  onEnableGuards: (item: GuardHealthItem) => Promise<void>;
  onDismiss: (instanceId: string) => Promise<void>;
}

function shortGuardLabel(name: string): string {
  if (name.includes('delete-guard')) return '防误删 (delete-guard)';
  if (name.includes('command-guard')) return '防危险命令 (command-guard)';
  return name;
}

export function GuardHealthBanner({
  report,
  onEnableGuards,
  onDismiss,
}: GuardHealthBannerProps) {
  if (!report || report.items.length === 0) return null;

  return (
    <>
      {report.items.map((item) => (
        <div className="notice-bar warn" key={item.instanceId}>
          <ShieldAlert size={14} style={{ flexShrink: 0 }} />
          <span style={{ flex: 1, minWidth: 0 }}>
            WSL 实例「{item.instanceName}」（{item.distro}）尚未开启：
            {item.missingGuards.map(shortGuardLabel).join('、')}
          </span>
          <div className="notice-bar-actions">
            <button
              type="button"
              className="pill-btn sm"
              onClick={() => void onEnableGuards(item)}
            >
              一键开启
            </button>
            <button
              type="button"
              className="text-btn"
              onClick={() => void onDismiss(item.instanceId)}
            >
              忽略
            </button>
          </div>
        </div>
      ))}
    </>
  );
}
