import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
  count?: number;
  icon?: React.ReactNode;
  flightKey?: string;
}

interface SegmentedControlProps<T extends string> {
  options: SegmentedOption<T>[];
  value: T;
  onChange: (value: T) => void;
  variant?: 'track' | 'header' | 'compact';
  ariaLabel?: string;
}

export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  variant = 'track',
  ariaLabel,
}: SegmentedControlProps<T>) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const btnRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const [thumb, setThumb] = useState<{ left: number; width: number; ready: boolean }>({
    left: 0,
    width: 0,
    ready: false,
  });
  const firstMeasure = useRef(true);

  const measure = useCallback(() => {
    const activeBtn = btnRefs.current[value];
    const track = trackRef.current;
    if (!activeBtn || !track) return;
    const nextLeft = activeBtn.offsetLeft;
    const nextWidth = activeBtn.offsetWidth;
    setThumb((prev) =>
      prev.ready && prev.left === nextLeft && prev.width === nextWidth
        ? prev
        : { left: nextLeft, width: nextWidth, ready: true },
    );
    if (firstMeasure.current) {
      window.requestAnimationFrame(() => {
        firstMeasure.current = false;
      });
    }
  }, [value]);

  useLayoutEffect(() => {
    measure();
  }, [measure, options]);

  useEffect(() => {
    const track = trackRef.current;
    if (!track || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(track);
    return () => ro.disconnect();
  }, [measure]);

  const cls = ['segs', variant === 'header' ? 'header' : '', variant === 'compact' ? 'compact' : '']
    .filter(Boolean)
    .join(' ');

  return (
    <div ref={trackRef} className={cls} role="tablist" aria-label={ariaLabel}>
      {thumb.ready && (
        <span
          className={`segs-thumb ${firstMeasure.current ? 'still' : ''}`}
          style={{
            width: `${thumb.width}px`,
            transform: `translateX(${thumb.left}px)`,
          }}
          aria-hidden="true"
        />
      )}
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            ref={(el) => {
              btnRefs.current[opt.value] = el;
            }}
            type="button"
            role="tab"
            aria-selected={active}
            className={`opt ${active ? 'on' : ''}`}
            onClick={() => onChange(opt.value)}
          >
            <span
              className="opt-inner"
              data-nav-flight={opt.flightKey}
            >
              {opt.icon}
              <span>{opt.label}</span>
            </span>
            {opt.count !== undefined && <em>{opt.count}</em>}
          </button>
        );
      })}
    </div>
  );
}
