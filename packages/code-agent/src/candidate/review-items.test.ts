import { expect, it } from 'vitest';
import { buildReviewItems } from './review-items.js';

it('creates independent stable review IDs for two hunks and requires review of binary changes', () => {
  const patch = [
    'diff --git a/a.ts b/a.ts',
    '--- a/a.ts',
    '+++ b/a.ts',
    '@@ -1 +1 @@',
    '-old',
    '+new',
    '@@ -50 +50 @@',
    '-old again',
    '+new again',
    'diff --git a/logo.bin b/logo.bin',
    'Binary files a/logo.bin and b/logo.bin differ',
    '',
  ].join('\n');
  const items = buildReviewItems(patch, ['a.ts', 'logo.bin']);
  expect(
    items.map(({ path, header, line }) => ({ path, header, line })),
  ).toEqual([
    { path: 'a.ts', header: '@@ -1 +1 @@', line: 3 },
    { path: 'a.ts', header: '@@ -50 +50 @@', line: 6 },
    { path: 'logo.bin', header: null, line: 9 },
  ]);
  expect(new Set(items.map(({ id }) => id)).size).toBe(3);
  expect(buildReviewItems(patch, ['a.ts', 'logo.bin'])).toEqual(items);
  expect(() => buildReviewItems(patch, ['a.ts'])).toThrow(/inventory/i);
});
