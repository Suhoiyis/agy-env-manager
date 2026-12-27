import { useEffect, useState } from 'react';
import type { IconMode } from '../types/models';
import { previewInstanceIcon } from '../api/bridge';
import { useI18n } from '../i18n';

interface IconPreviewBoxProps {
  iconMode: IconMode;
  iconPath: string;
  distro: string;
}

export function IconPreviewBox({ iconMode, iconPath, distro }: IconPreviewBoxProps) {
  const { t } = useI18n();
  const [src, setSrc] = useState<string>('');

  useEffect(() => {
    let active = true;
    const timer = window.setTimeout(() => {
      previewInstanceIcon(iconMode, iconPath, distro)
        .then((url) => {
          if (active) setSrc(url);
        })
        .catch(() => {
          if (active) setSrc('');
        });
    }, 100);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [iconMode, iconPath, distro]);

  return (
    <div className="icon-preview-box" title={t('iconPreview.title')}>
      {src ? (
        <img src={src} alt={t('iconPreview.alt')} width={36} height={36} />
      ) : (
        <span className="icon-preview-placeholder" />
      )}
    </div>
  );
}
