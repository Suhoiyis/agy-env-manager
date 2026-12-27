import { describe, expect, it } from 'vitest';
import { computeRestingLeft, NAV_ITEMS, planSpring2D } from './navFlight';

describe('navFlight spring planner', () => {
  it('converges precisely from source coordinates to target coordinates with bounded frames', () => {
    const traj = planSpring2D(24, 108, 128, 10);
    expect(traj.points.length).toBeGreaterThan(5);
    expect(traj.points.length).toBeLessThanOrEqual(92);
    expect(traj.points[0]).toEqual({ x: 24, y: 108 });
    expect(traj.points[traj.points.length - 1]).toEqual({ x: 128, y: 10 });
    expect(traj.durationMs).toBeGreaterThan(100);
    expect(traj.durationMs).toBeLessThan(1800);
  });

  it('uses unified concise labels for both sidebar and topbar navigation', () => {
    expect(NAV_ITEMS.map((item) => item.label)).toEqual(['实例', '资产', '会话', '设置']);
  });

  it('removes host horizontal offset for both header and sidebar resting snapshots', () => {
    expect(computeRestingLeft(301, 212)).toBe(89);
    expect(computeRestingLeft(-184, -212)).toBe(28);
    expect(computeRestingLeft(89, 0)).toBe(89);
  });
});
