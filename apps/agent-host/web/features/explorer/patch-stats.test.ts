import { describe, expect, it } from 'vitest';
import { countPatchLines, formatBreadcrumbPath } from './patch-stats.js';

describe('patch-stats', () => {
  it('counts added and removed content lines while ignoring diff headers', () => {
    const patch = [
      'diff --git a/src/a.ts b/src/a.ts',
      'index 1111111..2222222 100644',
      '--- a/src/a.ts',
      '+++ b/src/a.ts',
      '@@ -1,3 +1,4 @@',
      ' const a = 1;',
      '-const b = 2;',
      '+const b = 3;',
      '+const c = 4;',
      ' export { a };',
    ].join('\n');

    expect(countPatchLines(patch)).toEqual({ added: 2, removed: 1 });
  });

  it('returns zero counts for empty patch slices', () => {
    expect(countPatchLines('')).toEqual({ added: 0, removed: 0 });
  });

  it('formats short paths with spaced slashes and abbreviates deep paths', () => {
    expect(formatBreadcrumbPath('README.md')).toEqual({
      display: 'README.md',
      full: 'README.md',
    });
    expect(formatBreadcrumbPath('apps/agent-host/src/index.ts')).toEqual({
      display: 'apps / agent-host / src / index.ts',
      full: 'apps/agent-host/src/index.ts',
    });
    expect(
      formatBreadcrumbPath('apps/agent-host/src/conversations/contract.ts', 4),
    ).toEqual({
      display: '… / agent-host / src / conversations / contract.ts',
      full: 'apps/agent-host/src/conversations/contract.ts',
    });
  });
});
