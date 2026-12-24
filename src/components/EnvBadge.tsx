interface EnvBadgeProps {
  distro: string;
  isolated?: boolean;
}

export function EnvBadge({ distro, isolated }: EnvBadgeProps) {
  if (isolated) {
    return <span className="badge badge-iso">{distro ? `${distro} (独立 HOME)` : 'Windows (独立 HOME)'}</span>;
  }
  const normalized = distro.trim().toLowerCase();
  if (!normalized) {
    return <span className="badge badge-win">Windows</span>;
  }
  if (normalized.includes('ubuntu')) {
    return <span className="badge badge-ubuntu">{distro}</span>;
  }
  if (normalized.includes('arch')) {
    return <span className="badge badge-arch">{distro}</span>;
  }
  return <span className="badge badge-neutral">{distro}</span>;
}
