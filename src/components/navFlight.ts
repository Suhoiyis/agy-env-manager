export type NavTabId = 'instances' | 'matrix' | 'conversations' | 'settings';

export interface NavItemDef {
  id: NavTabId;
  label: string;
}

export const NAV_ITEMS: readonly NavItemDef[] = [
  { id: 'instances', label: '实例' },
  { id: 'matrix', label: '资产' },
  { id: 'conversations', label: '会话' },
  { id: 'settings', label: '设置' },
];

export interface FlightSnapshotEntry {
  x: number;
  y: number;
  width: number;
  height: number;
  iconSvgHtml: string;
  iconNode?: SVGElement | null;
  label: string;
}

export type FlightSnapshot = Partial<Record<NavTabId, FlightSnapshotEntry>>;

const STEP_MS = 1000 / 60;

export interface SpringTrajectory {
  points: { x: number; y: number }[];
  durationMs: number;
}

/**
 * Computes a critically/slightly-underdamped 2D spring path between two points.
 * Matches the feel of the sidebar accent indicator in SpringSidebar.tsx.
 */
export function planSpring2D(
  fromX: number,
  fromY: number,
  toX: number,
  toY: number,
  response = 0.30,
  damping = 0.84,
): SpringTrajectory {
  const k = (2 * Math.PI / response) ** 2;
  const c = (4 * Math.PI * damping) / response;
  let x = fromX;
  let y = fromY;
  let vx = 0;
  let vy = 0;
  const points: { x: number; y: number }[] = [{ x, y }];
  const maxFrames = 90;

  for (let n = 0; n < maxFrames; n++) {
    for (let i = 0; i < 4; i++) {
      const dt = STEP_MS / 4000;
      vx += (k * (toX - x) - c * vx) * dt;
      vy += (k * (toY - y) - c * vy) * dt;
      x += vx * dt;
      y += vy * dt;
    }
    if (
      Math.abs(toX - x) < 0.25 &&
      Math.abs(toY - y) < 0.25 &&
      Math.abs(vx) < 4 &&
      Math.abs(vy) < 4
    ) {
      break;
    }
    points.push({ x, y });
  }
  points.push({ x: toX, y: toY });
  return {
    points,
    durationMs: Math.max(STEP_MS, (points.length - 1) * STEP_MS),
  };
}

function selectorForScope(scope: 'sidebar' | 'header'): string {
  return scope === 'sidebar' ? '.sidebar [data-nav-flight]' : '.top-bar [data-nav-flight]';
}

export function captureNavSnapshot(scope: 'sidebar' | 'header'): FlightSnapshot {
  const snap: FlightSnapshot = {};
  const els = document.querySelectorAll<HTMLElement>(selectorForScope(scope));
  els.forEach((el) => {
    const id = el.getAttribute('data-nav-flight') as NavTabId | null;
    if (!id) return;
    const rect = el.getBoundingClientRect();
    const svg = el.querySelector('svg');
    const itemDef = NAV_ITEMS.find((n) => n.id === id);
    snap[id] = {
      x: rect.left,
      y: rect.top,
      width: rect.width,
      height: rect.height,
      iconSvgHtml: '',
      iconNode: svg ? (svg.cloneNode(true) as SVGElement) : null,
      label: el.textContent?.trim() || itemDef?.label || '',
    };
  });
  return snap;
}

/**
 * Computes resting viewport X coordinate by removing any in-flight horizontal host offset.
 * Both `.sidebar` and `.top-bar` rest at left: 0 in viewport space.
 */
export function computeRestingLeft(rectLeft: number, hostLeft: number): number {
  return rectLeft - hostLeft;
}

/**
 * Captures the destination resting positions of navigation items in viewport space,
 * compensating for CSS transitions on either `.sidebar` or `.top-bar` so flight lands on the exact final pixel.
 */
export function captureRestingNavSnapshot(scope: 'sidebar' | 'header'): FlightSnapshot {
  const snap: FlightSnapshot = {};
  const host =
    scope === 'sidebar'
      ? document.querySelector<HTMLElement>('.sidebar')
      : document.querySelector<HTMLElement>('.top-bar');
  const hostLeft = host ? host.getBoundingClientRect().left : 0;

  const els = document.querySelectorAll<HTMLElement>(selectorForScope(scope));
  els.forEach((el) => {
    const id = el.getAttribute('data-nav-flight') as NavTabId | null;
    if (!id) return;
    const rect = el.getBoundingClientRect();
    const svg = el.querySelector('svg');
    const itemDef = NAV_ITEMS.find((n) => n.id === id);
    snap[id] = {
      x: computeRestingLeft(rect.left, hostLeft),
      y: rect.top,
      width: rect.width,
      height: rect.height,
      iconSvgHtml: '',
      iconNode: svg ? (svg.cloneNode(true) as SVGElement) : null,
      label: el.textContent?.trim() || itemDef?.label || '',
    };
  });
  return snap;
}

let activeAnimations: Animation[] = [];
let activeHiddenEls: HTMLElement[] = [];
let activeLandingTimer: number | null = null;

function clearFlightStateClasses(): void {
  document.querySelector('.sidebar')?.classList.remove('flight-departing');
  document.querySelector('.top-bar .segs.header')?.classList.remove('flight-landing');
}

export function cancelNavFlight(): void {
  if (activeLandingTimer !== null) {
    window.clearTimeout(activeLandingTimer);
    activeLandingTimer = null;
  }
  for (const anim of activeAnimations) {
    try {
      anim.cancel();
    } catch {
      // Ignore already cancelled animations
    }
  }
  activeAnimations = [];
  for (const el of activeHiddenEls) {
    el.classList.remove('nav-flight-hidden');
  }
  activeHiddenEls = [];
  clearFlightStateClasses();
  const layer = document.getElementById('nav-flight-layer');
  if (layer) layer.innerHTML = '';
}

export function launchNavFlight(params: {
  from: FlightSnapshot;
  to: FlightSnapshot;
  toScope: 'sidebar' | 'header';
  activeTab: NavTabId;
}): void {
  cancelNavFlight();

  const layer = document.getElementById('nav-flight-layer');
  if (!layer) return;

  const targetEls = Array.from(
    document.querySelectorAll<HTMLElement>(selectorForScope(params.toScope)),
  );
  const anims: Animation[] = [];
  const hidden: HTMLElement[] = [];
  let maxDurationMs = 0;

  if (params.toScope === 'header') {
    document.querySelector('.sidebar')?.classList.add('flight-departing');
    document.querySelector('.top-bar .segs.header')?.classList.add('flight-landing');
  }

  const pendingAnims: { flyer: HTMLDivElement; traj: SpringTrajectory; delay: number }[] = [];
  const fragment = document.createDocumentFragment();

  NAV_ITEMS.forEach((item, idx) => {
    const fromEntry = params.from[item.id];
    const toEntry = params.to[item.id];
    if (!fromEntry || !toEntry) return;
    if (Math.hypot(toEntry.x - fromEntry.x, toEntry.y - fromEntry.y) < 1) return;

    const targetEl = targetEls.find((el) => el.getAttribute('data-nav-flight') === item.id);
    if (!targetEl || typeof HTMLElement.prototype.animate !== 'function') return;

    targetEl.classList.add('nav-flight-hidden');
    hidden.push(targetEl);

    const flyer = document.createElement('div');
    flyer.className = `nav-flyer ${item.id === params.activeTab ? 'on' : ''}`;
    flyer.style.left = '0px';
    flyer.style.top = '0px';
    flyer.style.height = `${toEntry.height}px`;
    const iconNode = toEntry.iconNode ?? fromEntry.iconNode;
    if (iconNode) {
      flyer.appendChild(iconNode.cloneNode(true));
    } else if (toEntry.iconSvgHtml || fromEntry.iconSvgHtml) {
      flyer.innerHTML = toEntry.iconSvgHtml || fromEntry.iconSvgHtml;
    }
    const labelEl = document.createElement('span');
    labelEl.textContent = toEntry.label || fromEntry.label || item.label;
    flyer.appendChild(labelEl);

    // Align vertically by center so sidebar rows and header pills stay locked on the same axis.
    const startY = fromEntry.y + (fromEntry.height - toEntry.height) / 2;
    const traj = planSpring2D(fromEntry.x, startY, toEntry.x, toEntry.y);
    const delay = idx * 16;
    maxDurationMs = Math.max(maxDurationMs, traj.durationMs + delay);

    flyer.style.transform = `translate3d(${fromEntry.x}px, ${startY}px, 0)`;
    fragment.appendChild(flyer);
    pendingAnims.push({ flyer, traj, delay });
  });

  if (pendingAnims.length > 0) {
    layer.appendChild(fragment);
    for (const { flyer, traj, delay } of pendingAnims) {
      const anim = flyer.animate(
        traj.points.map((pt) => ({ transform: `translate3d(${pt.x}px, ${pt.y}px, 0)` })),
        {
          duration: traj.durationMs,
          delay,
          easing: 'linear',
          fill: 'both',
        },
      );
      anims.push(anim);
    }
  }

  if (anims.length === 0) {
    for (const el of hidden) el.classList.remove('nav-flight-hidden');
    clearFlightStateClasses();
    layer.innerHTML = '';
    return;
  }

  activeAnimations = anims;
  activeHiddenEls = hidden;

  if (params.toScope === 'header' && maxDurationMs > 0) {
    activeLandingTimer = window.setTimeout(() => {
      document.querySelector('.top-bar .segs.header')?.classList.remove('flight-landing');
      activeLandingTimer = null;
    }, Math.round(maxDurationMs * 0.5));
  }

  Promise.allSettled(anims.map((a) => a.finished)).then(() => {
    // Guard against a newer flight having superseded this one.
    if (activeAnimations !== anims) return;
    cancelNavFlight();
  });
}
