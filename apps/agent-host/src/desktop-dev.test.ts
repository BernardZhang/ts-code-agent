import { expect, it } from 'vitest';
import { resolveDesktopPage } from './desktop-dev.js';

it('uses the custom app page when no development server is configured', () => {
  expect(resolveDesktopPage(undefined)).toBe('agent-ui://workbench/');
});

it('accepts an HTTP development server on loopback', () => {
  expect(resolveDesktopPage('http://127.0.0.1:5173/')).toBe(
    'http://127.0.0.1:5173/',
  );
});

it.each([
  'https://127.0.0.1:5173/',
  'http://192.168.1.10:5173/',
  'http://localhost.example:5173/',
  'http://user@127.0.0.1:5173/',
  'not-a-url',
])('rejects an unsafe development server URL: %s', (url) => {
  expect(() => resolveDesktopPage(url)).toThrow(
    'Desktop development server must use loopback HTTP.',
  );
});
