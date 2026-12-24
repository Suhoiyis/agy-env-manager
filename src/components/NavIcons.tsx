import { useCallback, useRef, useState } from 'react';

export function useNavPlay(durationMs = 420) {
  const [playing, setPlaying] = useState(false);
  const timerRef = useRef<number | null>(null);

  const trigger = useCallback(() => {
    if (playing) return;
    setPlaying(true);
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      setPlaying(false);
      timerRef.current = null;
    }, durationMs);
  }, [playing, durationMs]);

  return { playClass: playing ? 'nav-play' : '', trigger };
}

/* Original overlapping dual-environment terminal pane mark */
export function BrandLayersIcon({ size = 18 }: { size?: number }) {
  return (
    <svg viewBox="0 0 20 20" width={size} height={size} aria-hidden="true">
      <g fill="none" stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round">
        <rect className="pane-back" x="6.5" y="3.2" width="10.2" height="9.2" rx="2" opacity="0.55" />
        <rect className="pane-front" x="3.2" y="7.4" width="10.4" height="9.2" rx="2" fill="var(--bg-rail, var(--bg))" />
        <path className="pane-front" d="M6.2 11l1.8 1.5-1.8 1.5" />
      </g>
    </svg>
  );
}

export function SidebarToggleIcon({ size = 15 }: { size?: number }) {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} aria-hidden="true">
      <rect className="st-pane" x="2.25" y="3.25" width="4" height="9.5" rx="1" />
      <g fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round">
        <rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2" />
        <path d="M6.5 2.75v10.5" />
      </g>
    </svg>
  );
}

/* Original terminal frame with >_ prompt */
export function InstancesNavIcon({ size = 16 }: { size?: number }) {
  return (
    <svg className="nav-ic" viewBox="0 0 20 20" width={size} height={size} aria-hidden="true">
      <g fill="none" stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round">
        <rect x="2.8" y="3.8" width="14.4" height="12.4" rx="2.4" />
        <path className="tm-prompt" d="M6.2 7.8 8.9 10l-2.7 2.2" />
        <path className="tm-cursor" d="M10.4 12.2h3.4" />
      </g>
    </svg>
  );
}

/* Original 2x2 modular tiles (top-right pops on hover) */
export function MatrixNavIcon({ size = 16 }: { size?: number }) {
  return (
    <svg className="nav-ic" viewBox="0 0 20 20" width={size} height={size} aria-hidden="true">
      <g fill="none" stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round">
        <rect x="3.2" y="3.2" width="5.6" height="5.6" rx="1.4" />
        <rect x="3.2" y="11.2" width="5.6" height="5.6" rx="1.4" />
        <rect x="11.2" y="11.2" width="5.6" height="5.6" rx="1.4" />
        <rect className="mod-pop" x="11.2" y="3.2" width="5.6" height="5.6" rx="1.4" />
      </g>
    </svg>
  );
}

/* Original stacked conversation stream lines */
export function ConversationsNavIcon({ size = 16 }: { size?: number }) {
  return (
    <svg className="nav-ic" viewBox="0 0 20 20" width={size} height={size} aria-hidden="true">
      <g fill="none" stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round">
        <rect x="3.2" y="3.4" width="13.6" height="13.2" rx="2.4" />
        <path className="st-l1" pathLength="1" d="M6.4 8h7.2" />
        <path className="st-l2" pathLength="1" d="M6.4 11.8h4.8" />
      </g>
    </svg>
  );
}

/* Original precision horizontal sliders */
export function SettingsNavIcon({ size = 16 }: { size?: number }) {
  return (
    <svg className="nav-ic" viewBox="0 0 20 20" width={size} height={size} aria-hidden="true">
      <g fill="none" stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round">
        <path d="M3.2 6.8h13.6" />
        <path d="M3.2 13.2h13.6" />
        <circle className="sl-top" cx="7.2" cy="6.8" r="2.1" fill="var(--bg-rail, var(--bg))" />
        <circle className="sl-bot" cx="12.8" cy="13.2" r="2.1" fill="var(--bg-rail, var(--bg))" />
      </g>
    </svg>
  );
}
