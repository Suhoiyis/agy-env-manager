import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  BrandLayersIcon,
  ConversationsNavIcon,
  InstancesNavIcon,
  MatrixNavIcon,
  SettingsNavIcon,
  SidebarToggleIcon,
  useNavPlay,
} from './NavIcons';
import { useI18n } from '../i18n';

export type NavTab = 'instances' | 'matrix' | 'conversations' | 'settings';

interface SpringSidebarProps {
  open: boolean;
  activeTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
  onToggleOpen: () => void;
  runningCount: number;
  managedCount: number;
  assetCount: number;
  conversationCount: number;
  wslLabel: string;
  wslHasError: boolean;
  width: number;
  onWidthChange: (w: number) => void;
}

const STEP_MS = 1000 / 60;
const SPRING_RESPONSE = 0.28;
const SPRING_DAMPING = 0.84;
const INDICATOR_H = 16;

interface SpringPlan {
  t0: number;
  at: { y: number; vy: number }[];
  runs: Animation[];
}

function planSpring(fromY: number, fromVy: number, targetY: number) {
  const k = (2 * Math.PI / SPRING_RESPONSE) ** 2;
  const c = 4 * Math.PI * SPRING_DAMPING / SPRING_RESPONSE;
  let y = fromY;
  let vy = fromVy;
  const at: { y: number; vy: number }[] = [{ y, vy }];
  for (let n = 0; n < 120; n++) {
    for (let i = 0; i < 4; i++) {
      const dt = STEP_MS / 4000;
      vy += (k * (targetY - y) - c * vy) * dt;
      y += vy * dt;
    }
    if (Math.abs(targetY - y) < 0.2 && Math.abs(vy) < 4) break;
    at.push({ y, vy });
  }
  at.push({ y: targetY, vy: 0 });
  return at;
}

function SidebarNavRow({
  active,
  flightKey,
  label,
  count,
  icon,
  buttonRef,
  onClick,
}: {
  active: boolean;
  flightKey: NavTab;
  label: string;
  count?: number;
  icon: React.ReactNode;
  buttonRef?: (el: HTMLButtonElement | null) => void;
  onClick: () => void;
}) {
  const { playClass, trigger } = useNavPlay(400);
  return (
    <button
      ref={buttonRef}
      type="button"
      aria-current={active ? 'page' : undefined}
      className={`nav-row ${active ? 'on' : ''} ${playClass}`}
      onMouseEnter={trigger}
      onClick={onClick}
    >
      <span className="nav-flight-anchor" data-nav-flight={flightKey}>
        {icon}
        <span>{label}</span>
      </span>
      {count !== undefined && count > 0 && <em>{count}</em>}
    </button>
  );
}

export function SpringSidebar({
  open,
  activeTab,
  onSelectTab,
  onToggleOpen,
  runningCount,
  managedCount,
  assetCount,
  conversationCount,
  wslLabel,
  wslHasError,
  width,
  onWidthChange,
}: SpringSidebarProps) {
  const { t } = useI18n();
  const brandPlay = useNavPlay(380);
  const settingsPlay = useNavPlay(380);
  const indRef = useRef<HTMLDivElement | null>(null);
  const rowRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const stateRef = useRef<{ y: number; vy: number; plan: SpringPlan | null }>({
    y: 0,
    vy: 0,
    plan: null,
  });
  const [indVisible, setIndVisible] = useState(false);

  const isMainTab = activeTab !== 'settings';

  useLayoutEffect(() => {
    const ind = indRef.current;
    const row = isMainTab ? rowRefs.current[activeTab] : null;
    if (!ind || !row) {
      setIndVisible(false);
      return;
    }

    const targetY = row.offsetTop + Math.round((row.offsetHeight - INDICATOR_H) / 2);
    const reduced =
      document.documentElement.getAttribute('data-motion') === 'reduce' ||
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const st = stateRef.current;
    if (!indVisible || reduced || typeof ind.animate !== 'function') {
      for (const a of st.plan?.runs ?? []) a.cancel();
      st.plan = null;
      st.y = targetY;
      st.vy = 0;
      ind.style.transform = `translateY(${targetY}px)`;
      setIndVisible(true);
      return;
    }

    const now = performance.now();
    if (st.plan) {
      const f = Math.max(0, (now - st.plan.t0) / STEP_MS);
      const i = Math.min(Math.floor(f), st.plan.at.length - 1);
      const j = Math.min(i + 1, st.plan.at.length - 1);
      const u = Math.min(1, f - i);
      st.y = st.plan.at[i].y + (st.plan.at[j].y - st.plan.at[i].y) * u;
      st.vy = st.plan.at[i].vy + (st.plan.at[j].vy - st.plan.at[i].vy) * u;
      for (const a of st.plan.runs) a.cancel();
    }

    const at = planSpring(st.y, st.vy, targetY);
    st.y = targetY;
    st.vy = 0;
    ind.style.transform = `translateY(${targetY}px)`;
    const anim = ind.animate(
      at.map((pt) => ({ transform: `translateY(${pt.y}px)` })),
      { duration: (at.length - 1) * STEP_MS, easing: 'linear' },
    );
    st.plan = { t0: now, at, runs: [anim] };
  }, [activeTab, isMainTab, open, indVisible]);

  useEffect(() => {
    return () => {
      for (const a of stateRef.current.plan?.runs ?? []) a.cancel();
    };
  }, []);

  function startResize(e: React.PointerEvent<HTMLDivElement>) {
    e.preventDefault();
    const startX = e.clientX;
    const startW = width;
    document.body.classList.add('side-drag');

    const onMove = (ev: PointerEvent) => {
      const next = Math.min(280, Math.max(180, startW + (ev.clientX - startX)));
      onWidthChange(next);
    };
    const onUp = () => {
      document.body.classList.remove('side-drag');
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  }

  return (
    <aside className={`sidebar ${open ? '' : 'closed'}`} aria-label={t('nav.sidebarAria')}>
      <div className="side-top" data-tauri-drag-region>
        <button
          type="button"
          className="icon-btn side-toggle on"
          onClick={onToggleOpen}
          title={t('nav.collapseSidebar')}
          aria-label={t('nav.collapseSidebar')}
        >
          <SidebarToggleIcon />
        </button>
        <div
          className={`brand ${brandPlay.playClass}`}
          onMouseEnter={brandPlay.trigger}
          data-tauri-drag-region
        >
          <span className="brand-mark" data-tauri-drag-region>
            <BrandLayersIcon size={17} />
          </span>
          <span data-tauri-drag-region>{t('app.brandShort')}</span>
        </div>
      </div>

      <div className="side-scroll">
        <nav className="nav-stack">
          <div
            ref={indRef}
            className="nav-indicator"
            style={{ opacity: indVisible && isMainTab ? 1 : 0 }}
            aria-hidden="true"
          />
          <span className="nav-gl">{t('nav.group')}</span>
          <SidebarNavRow
            active={activeTab === 'instances'}
            flightKey="instances"
            label={t('nav.instances')}
            count={managedCount}
            icon={<InstancesNavIcon size={15} />}
            buttonRef={(el) => {
              rowRefs.current.instances = el;
            }}
            onClick={() => onSelectTab('instances')}
          />
          <SidebarNavRow
            active={activeTab === 'matrix'}
            flightKey="matrix"
            label={t('nav.assets')}
            count={assetCount}
            icon={<MatrixNavIcon size={15} />}
            buttonRef={(el) => {
              rowRefs.current.matrix = el;
            }}
            onClick={() => onSelectTab('matrix')}
          />
          <SidebarNavRow
            active={activeTab === 'conversations'}
            flightKey="conversations"
            label={t('nav.conversations')}
            count={conversationCount}
            icon={<ConversationsNavIcon size={15} />}
            buttonRef={(el) => {
              rowRefs.current.conversations = el;
            }}
            onClick={() => onSelectTab('conversations')}
          />
        </nav>
      </div>

      <div className="side-foot">
        <button
          type="button"
          aria-current={activeTab === 'settings' ? 'page' : undefined}
          className={`nav-row ${activeTab === 'settings' ? 'foot-active' : ''} ${settingsPlay.playClass}`}
          onMouseEnter={settingsPlay.trigger}
          onClick={() => onSelectTab('settings')}
        >
          <span className="nav-flight-anchor" data-nav-flight="settings">
            <SettingsNavIcon size={15} />
            <span>{t('nav.settings')}</span>
          </span>
        </button>

        <div className="side-status" title={`WSL: ${wslLabel}`}>
          <i className={`pulse-dot ${wslHasError ? 'warn' : runningCount > 0 ? '' : 'idle'}`} />
          <span className="tabular">
            {t('nav.status', { running: runningCount, total: managedCount, wsl: wslLabel })}
          </span>
        </div>
      </div>

      <div
        className="side-edge"
        role="separator"
        aria-orientation="vertical"
        onPointerDown={startResize}
      />
    </aside>
  );
}
