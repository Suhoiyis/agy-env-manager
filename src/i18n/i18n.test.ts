import { describe, expect, it } from 'vitest';
import { zhCN } from './zh-CN';
import { enUS } from './en-US';
import {
  localizeDriftLabel,
  localizeProcessEntryName,
  localizeProcessRole,
  resolveLocale,
  translate,
} from './index';
import type { ProcessTreeEntry } from '../types/models';

function extractPlaceholders(str: string): string[] {
  const matches = str.match(/\{(\w+)\}/g) ?? [];
  return [...new Set(matches)].sort();
}

describe('i18n dictionaries', () => {
  it('keeps zh-CN and en-US keys strictly identical', () => {
    const zhKeys = Object.keys(zhCN).sort();
    const enKeys = Object.keys(enUS).sort();
    expect(enKeys).toEqual(zhKeys);
  });

  it('has no empty translation values', () => {
    for (const [key, value] of Object.entries(zhCN)) {
      expect(value.trim().length, `zh-CN key "${key}" is empty`).toBeGreaterThan(0);
    }
    for (const [key, value] of Object.entries(enUS)) {
      expect(value.trim().length, `en-US key "${key}" is empty`).toBeGreaterThan(0);
    }
  });

  it('matches placeholder variables identically across locales', () => {
    for (const key of Object.keys(zhCN) as Array<keyof typeof zhCN>) {
      const zhVars = extractPlaceholders(zhCN[key]);
      const enVars = extractPlaceholders(enUS[key]);
      expect(enVars, `placeholder mismatch for key "${key}"`).toEqual(zhVars);
    }
  });
});

describe('i18n helpers', () => {
  it('resolves explicit locales and defaults system to zh-CN in Node', () => {
    expect(resolveLocale('zh-CN')).toBe('zh-CN');
    expect(resolveLocale('en-US')).toBe('en-US');
    expect(resolveLocale('system')).toBe('zh-CN');
  });

  it('interpolates parameters cleanly', () => {
    expect(translate('en-US', 'nav.status', { running: 2, total: 3, wsl: 'Ubuntu' })).toBe(
      '2/3 running · Ubuntu',
    );
    expect(translate('zh-CN', 'nav.status', { running: 2, total: 3, wsl: 'Ubuntu' })).toBe(
      '2/3 运行 · Ubuntu',
    );
    expect(translate('en-US', 'guard.banner', { name: 'WSL-Arch', distro: 'archlinux', guards: 'delete-guard' })).toContain(
      'WSL-Arch',
    );
  });

  it('localizes backend drift labels and process explorer roles/names', () => {
    const trEn = (key: keyof typeof zhCN, params?: Record<string, string | number>) =>
      translate('en-US', key, params);

    expect(localizeDriftLabel('防止休眠', trEn)).toBe('Keep awake');
    expect(localizeDriftLabel('保留在托盘', trEn)).toBe('Run in tray');
    expect(localizeDriftLabel('自动更新', trEn)).toBe('Auto-update');
    expect(localizeDriftLabel('系统通知', trEn)).toBe('Notifications');
    expect(localizeDriftLabel('事件提示音', trEn)).toBe('Sounds');
    expect(localizeDriftLabel('custom-label', trEn)).toBe('custom-label');

    expect(localizeProcessRole('WebView2 渲染', trEn)).toBe('WebView2 Renderer');
    expect(localizeProcessRole('主进程', trEn)).toBe('Main');
    expect(localizeProcessRole('语言服务 / Sidecar', trEn)).toBe('Language Server / Sidecar');
    expect(localizeProcessRole('unknown-role', trEn)).toBe('unknown-role');

    const baseEntry: ProcessTreeEntry = {
      id: '1',
      kind: 'manager',
      name: 'AGY 环境管理器（自身）',
      instanceId: null,
      distro: '',
      pid: 100,
      cdpPort: '',
      startTime: '',
      memoryBytes: 0,
      processCount: 1,
      children: [],
    };
    expect(localizeProcessEntryName(baseEntry, trEn)).toBe('AGY Env Manager (self)');
    expect(
      localizeProcessEntryName({ ...baseEntry, kind: 'unmanaged', distro: 'Ubuntu', pid: 42 }, trEn),
    ).toBe('Unmanaged WSL-Ubuntu (PID 42)');
    expect(
      localizeProcessEntryName({ ...baseEntry, kind: 'unmanaged', distro: '', pid: 42 }, trEn),
    ).toBe('Unmanaged instance (PID 42)');
    expect(
      localizeProcessEntryName({ ...baseEntry, kind: 'instance', name: 'MyCustom' }, trEn),
    ).toBe('MyCustom');
  });
});
