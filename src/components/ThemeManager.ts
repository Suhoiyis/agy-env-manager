export type ThemePref = 'system' | 'light' | 'dark';

const THEME_KEY = 'agy-theme';
const MOTION_KEY = 'agy-reduce-motion';

export function getSavedTheme(): ThemePref {
  try {
    const raw = window.localStorage.getItem(THEME_KEY);
    if (raw === 'light' || raw === 'dark' || raw === 'system') return raw;
  } catch {
    // ignore storage errors
  }
  return 'system';
}

export function applyTheme(pref: ThemePref): void {
  const root = document.documentElement;
  if (pref === 'system') {
    root.removeAttribute('data-theme');
  } else {
    root.setAttribute('data-theme', pref);
  }
  try {
    window.localStorage.setItem(THEME_KEY, pref);
  } catch {
    // ignore storage errors
  }
}

export function getSavedReduceMotion(): boolean {
  try {
    return window.localStorage.getItem(MOTION_KEY) === '1';
  } catch {
    return false;
  }
}

export function applyReduceMotion(reduce: boolean): void {
  const root = document.documentElement;
  if (reduce) {
    root.setAttribute('data-motion', 'reduce');
  } else {
    root.removeAttribute('data-motion');
  }
  try {
    window.localStorage.setItem(MOTION_KEY, reduce ? '1' : '0');
  } catch {
    // ignore storage errors
  }
}

export function initAppearance(): { theme: ThemePref; reduceMotion: boolean } {
  const theme = getSavedTheme();
  const reduceMotion = getSavedReduceMotion();
  applyTheme(theme);
  applyReduceMotion(reduceMotion);
  return { theme, reduceMotion };
}
