import { useEffect, useState } from 'react';
import type { IconMode } from '../types/models';
import { previewInstanceIcon } from '../api/bridge';

interface IconPreviewBoxProps {
  iconMode: IconMode;
  iconPath: string;
  distro: string;
}

export function IconPreviewBox({ iconMode, iconPath, distro }: IconPreviewBoxProps) {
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
    <div className="icon-preview-box" title="窗口与快捷方式图标实时预览">
      {src ? (
        <img src={src} alt="图标预览" width={36} height={36} />
      ) : (
        <span className="icon-preview-placeholder" />
      )}
    </div>
  );
}
