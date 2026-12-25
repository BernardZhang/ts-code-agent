import { expect, it } from 'vitest';
import { readLines, searchBaseline, replaceBlocks } from './baseline-tools.js';

it('locates a distant file and reads a large UTF-8 source by line and column', async () => {
  const source = '中'.repeat(19000) + '\r\nconst value = 10;\r\n';
  const paths = new Map(
    Array.from({ length: 100 }, (_, i) => [
      'file' + String(i + 1).padStart(3, '0') + '.ts',
      String(i + 1),
    ]),
  );
  const read = async (path: string) =>
    path === 'file090.ts' ? source : 'other';
  const result = await searchBaseline(
    paths,
    read,
    { query: 'value = 10' },
    new AbortController().signal,
    'tree',
  );
  expect(result.matches).toMatchObject([
    { path: 'file090.ts', line: 2, column: 7 },
  ]);
  const first = readLines(source, {});
  expect(first.nextColumn).toBeGreaterThan(1);
  const next = readLines(source, {
    startLine: 1,
    startColumn: first.nextColumn!,
  });
  expect(next.text).toContain('中');
  expect(readLines(source, { startLine: 2, endLine: 2 }).text).toContain(
    '2 | const value = 10;',
  );
  expect(
    replaceBlocks(source, [
      { oldText: 'value = 10', newText: 'value = 20' },
      { oldText: 'const', newText: 'let' },
    ]),
  ).toBe(source.replace('const value = 10', 'let value = 20'));
  expect(() =>
    replaceBlocks(source, [{ oldText: '中', newText: 'x' }]),
  ).toThrow();
  expect(() =>
    replaceBlocks(source, [
      { oldText: 'const value', newText: 'x' },
      { oldText: 'value = 10', newText: 'y' },
    ]),
  ).toThrow();
});
