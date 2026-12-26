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

/* Original frameless sculpted winged '>_ ' brand mark (F1) */
export function BrandLayersIcon({ size = 18 }: { size?: number }) {
  return (
    <svg viewBox="0 0 20 20" width={size} height={size} fill="none" aria-hidden="true">
      <defs>
        <linearGradient id="agy-brand-wing" x1="5" y1="2.4" x2="5" y2="17.6" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#2B7BFF" />
          <stop offset="28%" stopColor="#00C264" />
          <stop offset="50%" stopColor="#FFD82B" />
          <stop offset="72%" stopColor="#FF6A30" />
          <stop offset="100%" stopColor="#F73A3A" />
        </linearGradient>
        <linearGradient id="agy-brand-cursor" x1="12.2" y1="14.2" x2="18" y2="16.6" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#38BDF8" />
          <stop offset="52%" stopColor="#0284C7" />
          <stop offset="100%" stopColor="#1D4ED8" />
        </linearGradient>
      </defs>
      <path
        className="tm-prompt"
        d="M2.03 2.81C2.73 2.27 3.59 2.73 5 3.59C6.95 4.77 9.06 5.23 11.02 6.33C12.42 7.11 13.2 8.36 13.2 10C13.2 11.64 12.42 12.89 11.02 13.67C9.06 14.77 6.95 15.23 5 16.41C3.59 17.27 2.73 17.73 2.03 17.19C1.33 16.64 1.56 15.7 2.5 15C4.3 13.67 5.94 12.97 6.88 11.88C7.5 11.17 7.66 10.63 7.66 10C7.66 9.38 7.5 8.83 6.88 8.13C5.94 7.03 4.3 6.33 2.5 5C1.56 4.3 1.33 3.36 2.03 2.81Z"
        fill="url(#agy-brand-wing)"
      />
      <rect
        className="tm-cursor"
        x="12.2"
        y="14.2"
        width="5.8"
        height="2.4"
        rx="1.2"
        fill="url(#agy-brand-cursor)"
      />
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
