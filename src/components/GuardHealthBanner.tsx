import { ShieldAlert } from 'lucide-react';
import type { GuardHealthItem, GuardHealthReport } from '../types/models';
import { useI18n, type TranslateFn } from '../i18n';

interface GuardHealthBannerProps {
  report: GuardHealthReport | undefined;
  onEnableGuards: (item: GuardHealthItem) => Promise<void>;
  onDismiss: (instanceId: string) => Promise<void>;
}

function shortGuardLabel(name: string, t: TranslateFn): string {
  if (name.includes('delete-guard')) return t('guard.deleteLabel');
  if (name.includes('command-guard')) return t('guard.commandLabel');
  return name;
}

export function GuardHealthBanner({
  report,
  onEnableGuards,
  onDismiss,
}: GuardHealthBannerProps) {
  const { t } = useI18n();
  if (!report || report.items.length === 0) return null;

  return (
    <>
      {report.items.map((item) => (
        <div className="notice-bar warn" key={item.instanceId}>
          <ShieldAlert size={14} style={{ flexShrink: 0 }} />
          <span style={{ flex: 1, minWidth: 0 }}>
            {t('guard.banner', {
              name: item.instanceName,
              distro: item.distro,
              guards: item.missingGuards.map((g) => shortGuardLabel(g, t)).join(t('guard.joinSep')),
            })}
          </span>
          <div className="notice-bar-actions">
            <button
              type="button"
              className="pill-btn sm"
              onClick={() => void onEnableGuards(item)}
            >
              {t('guard.enable')}
            </button>
            <button
              type="button"
              className="text-btn"
              onClick={() => void onDismiss(item.instanceId)}
            >
              {t('guard.dismiss')}
            </button>
          </div>
        </div>
      ))}
    </>
  );
}
