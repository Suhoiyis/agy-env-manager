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
const SPRING_RESPONSE = 0.34;
const SPRING_DAMPING = 0.86;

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
  label,
  count,
  icon,
  buttonRef,
  onClick,
}: {
  active: boolean;
  label: string;
  count?: number;
  icon: React.ReactNode;
  buttonRef?: (el: HTMLButtonElement | null) => void;
  onClick: () => void;
}) {
  const { playClass, trigger } = useNavPlay(440);
  return (
    <button
      ref={buttonRef}
      type="button"
      aria-current={active ? 'page' : undefined}
      className={`nav-row ${active ? 'on' : ''} ${playClass}`}
      onMouseEnter={trigger}
      onClick={onClick}
    >
      {icon}
      <span>{label}</span>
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
  const brandPlay = useNavPlay(440);
  const settingsPlay = useNavPlay(360);
  const hlRef = useRef<HTMLDivElement | null>(null);
  const rowRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const stateRef = useRef<{ y: number; vy: number; plan: SpringPlan | null }>({
    y: 0,
    vy: 0,
    plan: null,
  });
  const [hlVisible, setHlVisible] = useState(false);

  const isMainTab = activeTab !== 'settings';

  useLayoutEffect(() => {
    const hl = hlRef.current;
    const row = isMainTab ? rowRefs.current[activeTab] : null;
    if (!hl || !row) {
      setHlVisible(false);
      return;
    }

    const targetY = row.offsetTop;
    const reduced =
      document.documentElement.getAttribute('data-motion') === 'reduce' ||
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const st = stateRef.current;
    if (!hlVisible || reduced || typeof hl.animate !== 'function') {
      for (const a of st.plan?.runs ?? []) a.cancel();
      st.plan = null;
      st.y = targetY;
      st.vy = 0;
      hl.style.transform = `translateY(${targetY}px)`;
      setHlVisible(true);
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
    hl.style.transform = `translateY(${targetY}px)`;
    const anim = hl.animate(
      at.map((pt) => ({ transform: `translateY(${pt.y}px)` })),
      { duration: (at.length - 1) * STEP_MS, easing: 'linear' },
    );
    st.plan = { t0: now, at, runs: [anim] };
  }, [activeTab, isMainTab, open, hlVisible]);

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
      const next = Math.min(280, Math.max(176, startW + (ev.clientX - startX)));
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
    <aside className={`sidebar ${open ? '' : 'closed'}`} aria-label="侧边导航">
      <div className="side-top">
        <button
          type="button"
          className="icon-btn side-toggle on"
          onClick={onToggleOpen}
          title="收起侧栏"
          aria-label="收起侧栏"
        >
          <SidebarToggleIcon />
        </button>
        <div className={`brand ${brandPlay.playClass}`} onMouseEnter={brandPlay.trigger}>
          <span className="brand-mark">
            <BrandLayersIcon size={17} />
          </span>
          <span>AGY 控制台</span>
        </div>
      </div>

      <div className="side-scroll">
        <nav className={`nav-stack ${hlVisible && isMainTab ? 'hl-on' : ''}`}>
          <div
            ref={hlRef}
            className="nav-top-hl"
            style={{ opacity: hlVisible && isMainTab ? 1 : 0 }}
            aria-hidden="true"
          />
          <span className="nav-gl">工作区</span>
          <SidebarNavRow
            active={activeTab === 'instances'}
            label="实例与环境"
            count={managedCount}
            icon={<InstancesNavIcon />}
            buttonRef={(el) => {
              rowRefs.current.instances = el;
            }}
            onClick={() => onSelectTab('instances')}
          />
          <SidebarNavRow
            active={activeTab === 'matrix'}
            label="插件与 Skills"
            count={assetCount}
            icon={<MatrixNavIcon />}
            buttonRef={(el) => {
              rowRefs.current.matrix = el;
            }}
            onClick={() => onSelectTab('matrix')}
          />
          <SidebarNavRow
            active={activeTab === 'conversations'}
            label="会话中心"
            count={conversationCount}
            icon={<ConversationsNavIcon />}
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
          <SettingsNavIcon size={15} />
          <span>设置与备份</span>
        </button>

        <div className="side-status" title={`WSL: ${wslLabel}`}>
          <i className={`pulse-dot ${wslHasError ? 'warn' : runningCount > 0 ? '' : 'idle'}`} />
          <span className="tabular">
            {runningCount}/{managedCount} 运行中 · {wslLabel}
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
