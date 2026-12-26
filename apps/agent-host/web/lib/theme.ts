export enum ThemeMode {
  LIGHT = 'light',
  DARK = 'dark',
}

const THEME_STORAGE_KEY = 'agent-host-theme';

export function readInitialTheme(): ThemeMode {
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (stored === ThemeMode.DARK || stored === ThemeMode.LIGHT) {
      return stored;
    }
  } catch {
    // Ignore storage access failures in restricted environments.
  }
  if (
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-color-scheme: dark)').matches
  ) {
    return ThemeMode.DARK;
  }
  return ThemeMode.LIGHT;
}

export function applyTheme(mode: ThemeMode): void {
  document.documentElement.dataset.theme = mode;
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, mode);
  } catch {
    // Ignore storage write failures in restricted environments.
  }
}
