export const SIDEBAR_WIDTH_MIN = 200;
export const SIDEBAR_WIDTH_MAX = 424;
export const SIDEBAR_WIDTH_STEP = 8;
export const SIDEBAR_WIDTH_DEFAULT = 272;

export const INSPECTOR_WIDTH_MIN = 320;
export const INSPECTOR_WIDTH_MAX = 880;
export const INSPECTOR_WIDTH_STEP = 16;
export const INSPECTOR_WIDTH_DEFAULT = 448;

const SIDEBAR_STORAGE_KEY = 'agent-host-sidebar-width';
const INSPECTOR_STORAGE_KEY = 'agent-host-inspector-width';

export function snapPaneWidth(
  value: number,
  min: number,
  max: number,
  step: number,
): number {
  const clamped = Math.min(max, Math.max(min, value));
  const offset = Math.round((clamped - min) / step) * step;
  return Math.min(max, Math.max(min, min + offset));
}

function readStoredWidth(
  key: string,
  fallback: number,
  min: number,
  max: number,
  step: number,
): number {
  try {
    const raw = window.localStorage.getItem(key);
    if (raw !== null) {
      const parsed = Number(raw);
      if (Number.isFinite(parsed)) {
        return snapPaneWidth(parsed, min, max, step);
      }
    }
  } catch {
    // Ignore storage access failures in restricted environments.
  }
  return fallback;
}

function writeStoredWidth(key: string, value: number): void {
  try {
    window.localStorage.setItem(key, String(value));
  } catch {
    // Ignore storage write failures in restricted environments.
  }
}

export function readSidebarWidth(): number {
  return readStoredWidth(
    SIDEBAR_STORAGE_KEY,
    SIDEBAR_WIDTH_DEFAULT,
    SIDEBAR_WIDTH_MIN,
    SIDEBAR_WIDTH_MAX,
    SIDEBAR_WIDTH_STEP,
  );
}

export function saveSidebarWidth(width: number): void {
  writeStoredWidth(SIDEBAR_STORAGE_KEY, width);
}

export function readInspectorWidth(): number {
  return readStoredWidth(
    INSPECTOR_STORAGE_KEY,
    INSPECTOR_WIDTH_DEFAULT,
    INSPECTOR_WIDTH_MIN,
    INSPECTOR_WIDTH_MAX,
    INSPECTOR_WIDTH_STEP,
  );
}

export function saveInspectorWidth(width: number): void {
  writeStoredWidth(INSPECTOR_STORAGE_KEY, width);
}

export function getSidebarWidthClass(width: number): string {
  const snapped = snapPaneWidth(
    width,
    SIDEBAR_WIDTH_MIN,
    SIDEBAR_WIDTH_MAX,
    SIDEBAR_WIDTH_STEP,
  );
  return `sidebar-w-${snapped}`;
}

export function getInspectorWidthClass(width: number): string {
  const snapped = snapPaneWidth(
    width,
    INSPECTOR_WIDTH_MIN,
    INSPECTOR_WIDTH_MAX,
    INSPECTOR_WIDTH_STEP,
  );
  return `inspector-w-${snapped}`;
}
