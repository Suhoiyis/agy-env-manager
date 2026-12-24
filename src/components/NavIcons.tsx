import { useCallback, useRef, useState } from 'react';

export function useNavPlay(durationMs = 460) {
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

export function BrandLayersIcon({ size = 18 }: { size?: number }) {
  return (
    <svg viewBox="0 0 20 20" width={size} height={size} aria-hidden="true">
      <g fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round">
        <path className="bm-bot" d="M3.5 13.4 10 16.7l6.5-3.3" />
        <path className="bm-mid" d="M3.5 10 10 13.3l6.5-3.3" />
        <path className="bm-top" d="M10 3.3 3.5 6.6 10 9.9l6.5-3.3Z" />
      </g>
    </svg>
  );
}

export function SidebarToggleIcon({ size = 15 }: { size?: number }) {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} aria-hidden="true">
      <rect className="st-pane" x="2.5" y="3.5" width="4" height="9" rx="1" />
      <g fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round">
        <rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2.25" />
        <path d="M6.75 2.75v10.5" />
      </g>
    </svg>
  );
}

export function InstancesNavIcon({ size = 16 }: { size?: number }) {
  return (
    <svg className="nav-ic" viewBox="0 0 20 20" width={size} height={size} aria-hidden="true">
      <g fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
        <rect x="4" y="7.6" width="12" height="9.5" rx="3" />
        <path className="a-eye" d="M8 11.2v1.6" />
        <path className="a-eye" d="M12 11.2v1.6" />
        <path d="M10 7.6V5.2" />
        <circle className="a-ball" cx="10" cy="4" r="1.1" />
        <path className="a-sl" opacity="0" d="M7.4 2.4a3.2 3.2 0 0 0 0 3.2" />
        <path className="a-sr" opacity="0" d="M12.6 2.4a3.2 3.2 0 0 1 0 3.2" />
      </g>
    </svg>
  );
}

export function MatrixNavIcon({ size = 16 }: { size?: number }) {
  return (
    <svg className="nav-ic" viewBox="0 0 20 20" width={size} height={size} aria-hidden="true">
      <g fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
        <path className="p-slot" opacity="0" strokeDasharray="1.4 1.8" d="M8 3.5h4v2.5a1.5 1.5 0 0 0 3 0V3.5h1.5v13H4v-4h2.5a1.5 1.5 0 0 0 0-3H4v-6z" />
        <path className="p-pc" d="M8 3.5h4v2.5a1.5 1.5 0 0 0 3 0V3.5h1.5v13H4v-4h2.5a1.5 1.5 0 0 0 0-3H4v-6z" />
      </g>
    </svg>
  );
}

export function ConversationsNavIcon({ size = 16 }: { size?: number }) {
  return (
    <svg className="nav-ic" viewBox="0 0 20 20" width={size} height={size} aria-hidden="true">
      <g fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
        <path className="s-bub" d="M5.5 4h9A1.5 1.5 0 0 1 16 5.5v6a1.5 1.5 0 0 1-1.5 1.5h-7L4 16V5.5A1.5 1.5 0 0 1 5.5 4z" />
      </g>
      <g fill="currentColor">
        <circle className="s-dot" opacity="0" cx="7.4" cy="8.5" r=".95" />
        <circle className="s-dot s-d2" opacity="0" cx="10" cy="8.5" r=".95" />
        <circle className="s-dot s-d3" opacity="0" cx="12.6" cy="8.5" r=".95" />
      </g>
    </svg>
  );
}

export function SettingsNavIcon({ size = 16 }: { size?: number }) {
  return (
    <svg className="nav-ic" viewBox="0 0 24 24" width={size} height={size} aria-hidden="true">
      <g className="st-g" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
        <circle cx="12" cy="12" r="3" />
      </g>
    </svg>
  );
}
