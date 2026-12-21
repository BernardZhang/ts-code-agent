import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { RepositoryExplorer } from './repository-explorer.js';

it('finds bounded declaration candidates and excludes dependency files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'repository-explorer-'));
  const context = { signal: new AbortController().signal };
  try {
    await mkdir(join(root, 'node_modules'));
    await writeFile(
      join(root, 'node_modules', 'ignored.ts'),
      'export const sample = 2;',
    );
    await writeFile(
      join(root, 'source.ts'),
      '// heading\nexport async function sample() {}\n',
    );
    const explorer = new RepositoryExplorer(root);
    expect(
      await explorer.explore({ path: '.', symbol: 'sample' }, context),
    ).toEqual({
      matches: [{ path: 'source.ts', line: 2 }],
      partial: false,
    });
    await Promise.all(
      Array.from({ length: 205 }, (_, i) =>
        writeFile(join(root, `fixture-${i}.txt`), 'fixture'),
      ),
    );
    const index = await explorer.explore({ path: '.' }, context);
    expect(index).toMatchObject({ partial: true });
    expect(index.files).toHaveLength(30);
    await expect(explorer.explore({ path: '..' }, context)).rejects.toThrow();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
