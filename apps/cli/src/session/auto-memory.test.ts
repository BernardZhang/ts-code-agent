import { describe, expect, it } from 'vitest';
import { extractWorkspaceMemory } from './auto-memory.js';

describe('extractWorkspaceMemory', () => {
  it('从明确的仓库长期约定提取可去重候选', () => {
    const text = '这个仓库以后统一用 pnpm。';
    const candidate = extractWorkspaceMemory(text);
    expect(candidate).toEqual({
      id: expect.stringMatching(/^auto-[a-f0-9]{24}$/),
      text,
    });
    expect(extractWorkspaceMemory('  ' + text)).toEqual(candidate);
  });

  it.each([
    '这个仓库这次先用 pnpm。',
    '这个仓库以后都用 pnpm 吗？',
    '以后统一用 pnpm。',
    '“本仓库以后统一用 pnpm。”',
    '本仓库以后统一用 pnpm。\n这条只是引用。',
    '本仓库以后统一用 pnpm，这次例外。',
  ])('跳过作用域不明、疑问、引用和临时输入 %s', (text) => {
    expect(extractWorkspaceMemory(text)).toBeUndefined();
  });
});
