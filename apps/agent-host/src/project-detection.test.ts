import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  computeDirectPolicyFingerprint,
  detectProjectValidationOptions,
  readScriptPreview,
} from './project-detection.js';
import { ValidationChannel } from './ui-contract.js';

describe('M3 Project Validation Detection', () => {
  it('detects package.json scripts with pnpm lockfile and reads script preview', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'agent-detect-node-'));
    try {
      await writeFile(
        join(dir, 'package.json'),
        JSON.stringify({
          name: 'sample',
          scripts: {
            test: 'vitest run',
            typecheck: 'tsc --noEmit',
            lint: 'eslint .',
          },
        }),
        'utf8',
      );
      await writeFile(join(dir, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n');

      const options = await detectProjectValidationOptions(dir);
      expect(options.map((o) => o.argv)).toEqual([
        ['pnpm', 'run', 'test'],
        ['pnpm', 'run', 'typecheck'],
        ['pnpm', 'run', 'lint'],
      ]);
      expect(options[0]!.channel).toBe(ValidationChannel.LOCAL_SANDBOX);

      const preview = await readScriptPreview(dir, ['pnpm', 'run', 'test']);
      expect(preview).toBe('vitest run');

      const fp1 = await computeDirectPolicyFingerprint(
        dir,
        ValidationChannel.LOCAL_SANDBOX,
        ['pnpm', 'run', 'test'],
      );
      await writeFile(
        join(dir, 'package.json'),
        JSON.stringify({
          name: 'sample',
          scripts: { test: 'vitest run --bail=1' },
        }),
        'utf8',
      );
      const fp2 = await computeDirectPolicyFingerprint(
        dir,
        ValidationChannel.LOCAL_SANDBOX,
        ['pnpm', 'run', 'test'],
      );
      expect(fp2).not.toBe(fp1);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('detects Python pytest/ruff with .venv preference and static HTML fallback', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'agent-detect-py-'));
    try {
      await writeFile(
        join(dir, 'pyproject.toml'),
        '[tool.pytest.ini_options]\n[tool.ruff]\n',
        'utf8',
      );
      await mkdir(join(dir, '.venv', 'bin'), { recursive: true });
      await writeFile(join(dir, '.venv', 'bin', 'pytest'), '#!/bin/sh\n');
      await writeFile(join(dir, 'tank.html'), '<h1>Tank</h1>', 'utf8');

      const options = await detectProjectValidationOptions(dir);
      expect(options).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            channel: ValidationChannel.LOCAL_SANDBOX,
            argv: ['.venv/bin/pytest'],
          }),
          expect.objectContaining({
            channel: ValidationChannel.LOCAL_SANDBOX,
            argv: ['ruff', 'check', '.'],
          }),
          expect.objectContaining({
            channel: ValidationChannel.STATIC,
            entryPath: 'tank.html',
          }),
        ]),
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
