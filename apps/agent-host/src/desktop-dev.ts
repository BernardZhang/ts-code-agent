import { fileURLToPath } from 'node:url';

export const DESKTOP_PAGE = 'agent-ui://workbench/';
export const DESKTOP_PRELOAD_FILE = './desktop-preload.cjs';

export function resolveDesktopPreloadPath(moduleUrl: string): string {
  return fileURLToPath(new URL(DESKTOP_PRELOAD_FILE, moduleUrl));
}

const loopbackHosts = new Set(['127.0.0.1', 'localhost', '[::1]']);
const invalidDevelopmentUrl =
  'Desktop development server must use loopback HTTP.';

export function resolveDesktopPage(devServerUrl: string | undefined): string {
  if (devServerUrl === undefined) {
    return DESKTOP_PAGE;
  }

  let url: URL;
  try {
    url = new URL(devServerUrl);
  } catch {
    throw new Error(invalidDevelopmentUrl);
  }
  if (
    url.protocol !== 'http:' ||
    !loopbackHosts.has(url.hostname) ||
    url.username ||
    url.password
  ) {
    throw new Error(invalidDevelopmentUrl);
  }
  return url.href;
}
