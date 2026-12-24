interface EnvBadgeProps {
  distro: string;
  isolated?: boolean;
}

export function EnvBadge({ distro, isolated }: EnvBadgeProps) {
  if (isolated) {
    return (
      <span className="env-chip iso">
        <i />
        {distro ? `${distro} (独立)` : 'Windows (独立)'}
      </span>
    );
  }
  const normalized = distro.trim().toLowerCase();
  if (!normalized) {
    return (
      <span className="env-chip win">
        <i />
        Windows
      </span>
    );
  }
  if (normalized.includes('ubuntu')) {
    return (
      <span className="env-chip ubuntu">
        <i />
        {distro}
      </span>
    );
  }
  if (normalized.includes('arch')) {
    return (
      <span className="env-chip arch">
        <i />
        {distro}
      </span>
    );
  }
  return (
    <span className="env-chip">
      <i style={{ background: 'var(--muted)' }} />
      {distro}
    </span>
  );
}
