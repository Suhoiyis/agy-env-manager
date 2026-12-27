import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import type { LanguagePref, Locale, ProcessTreeEntry } from '../types/models';
import { zhCN, type TranslationKey } from './zh-CN';
import { enUS } from './en-US';

export type { TranslationKey };
export type TranslationParams = Record<string, string | number>;
export type TranslateFn = (key: TranslationKey, params?: TranslationParams) => string;

const LANGUAGE_KEY = 'agy-language';

const MESSAGES: Record<Locale, Record<TranslationKey, string>> = {
  'zh-CN': zhCN,
  'en-US': enUS,
};

let activeLocale: Locale = resolveLocale('system');

export function resolveLocale(pref: LanguagePref): Locale {
  if (pref === 'zh-CN' || pref === 'en-US') return pref;
  if (typeof navigator === 'undefined') return 'zh-CN';
  const navLang = (navigator.language || 'zh-CN').toLowerCase();
  return navLang.startsWith('zh') ? 'zh-CN' : 'en-US';
}

export function getSavedLanguage(): LanguagePref {
  if (typeof window === 'undefined') return 'system';
  try {
    const raw = window.localStorage.getItem(LANGUAGE_KEY);
    if (raw === 'system' || raw === 'zh-CN' || raw === 'en-US') return raw;
  } catch {
    // ignore storage errors
  }
  return 'system';
}

export function translate(
  locale: Locale,
  key: TranslationKey,
  params?: TranslationParams,
): string {
  const dict = MESSAGES[locale] ?? zhCN;
  let template: string = dict[key] ?? zhCN[key] ?? key;
  if (params) {
    template = template.replace(/\{(\w+)\}/g, (match, name: string) => {
      if (Object.prototype.hasOwnProperty.call(params, name)) {
        return String(params[name]);
      }
      return match;
    });
  }
  return template;
}

export function t(key: TranslationKey, params?: TranslationParams): string {
  return translate(activeLocale, key, params);
}

export function applyLanguage(pref: LanguagePref): Locale {
  const nextLocale = resolveLocale(pref);
  activeLocale = nextLocale;
  if (typeof document !== 'undefined') {
    document.documentElement.lang = nextLocale;
    document.title = translate(nextLocale, 'app.title');
  }
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(LANGUAGE_KEY, pref);
    } catch {
      // ignore storage errors
    }
  }
  return nextLocale;
}

export function initLanguage(): { language: LanguagePref; locale: Locale } {
  const language = getSavedLanguage();
  const locale = applyLanguage(language);
  return { language, locale };
}

interface I18nContextValue {
  language: LanguagePref;
  locale: Locale;
  setLanguage: (pref: LanguagePref) => void;
  t: TranslateFn;
}

const I18nContext = createContext<I18nContextValue | null>(null);

export function I18nProvider({ children }: { children: ReactNode }) {
  const [language, setLanguageState] = useState<LanguagePref>(() => getSavedLanguage());
  const [locale, setLocale] = useState<Locale>(() => applyLanguage(getSavedLanguage()));

  const setLanguage = useCallback((pref: LanguagePref) => {
    const resolved = applyLanguage(pref);
    setLanguageState(pref);
    setLocale(resolved);
  }, []);

  const boundT = useCallback<TranslateFn>(
    (key, params) => translate(locale, key, params),
    [locale],
  );

  const value = useMemo<I18nContextValue>(
    () => ({ language, locale, setLanguage, t: boundT }),
    [language, locale, setLanguage, boundT],
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (!ctx) {
    return {
      language: 'system',
      locale: activeLocale,
      setLanguage: () => {},
      t,
    };
  }
  return ctx;
}

const DRIFT_LABEL_MAP: Record<string, TranslationKey> = {
  防止休眠: 'drift.keepAwake',
  保留在托盘: 'drift.runInBg',
  自动更新: 'drift.autoUpdate',
  系统通知: 'drift.notifications',
  事件提示音: 'drift.sounds',
};

export function localizeDriftLabel(label: string, tr: TranslateFn): string {
  const key = DRIFT_LABEL_MAP[label];
  return key ? tr(key) : label;
}

const PROCESS_ROLE_MAP: Record<string, TranslationKey> = {
  'WebView2 渲染': 'procRole.webviewRender',
  'WebView2 工具': 'procRole.webviewUtil',
  'WebView2 GPU': 'procRole.webviewGpu',
  管理器主进程: 'procRole.managerMain',
  'GPU 进程': 'procRole.gpu',
  渲染进程: 'procRole.render',
  工具进程: 'procRole.util',
  崩溃监控: 'procRole.crash',
  '语言服务 / Sidecar': 'procRole.sidecar',
  主进程: 'procRole.main',
  子进程: 'procRole.child',
};

export function localizeProcessRole(role: string, tr: TranslateFn): string {
  const key = PROCESS_ROLE_MAP[role];
  return key ? tr(key) : role;
}

export function localizeProcessEntryName(entry: ProcessTreeEntry, tr: TranslateFn): string {
  if (entry.kind === 'manager') {
    return tr('proc.entry.manager');
  }
  if (entry.kind === 'unmanaged') {
    return entry.distro
      ? tr('proc.entry.unmanagedWsl', { distro: entry.distro, pid: entry.pid })
      : tr('proc.entry.unmanaged', { pid: entry.pid });
  }
  return entry.name;
}
