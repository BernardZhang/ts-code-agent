import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import fixture from '../tests/fixtures/rag/issue-18-smoke.json' with { type: 'json' };

const CHECK_OPTION = '--check';
const HELP_OPTION = '--help';
const INTERRUPT_SIGNAL = 'SIGINT';
const usage = '用法：pnpm rag:init [--check | --help]';
const root = new URL('../', import.meta.url);
const snapshot = new URL(`tests/fixtures/rag/${fixture.corpusId}/`, root);
const cli = fileURLToPath(new URL('apps/cli/dist/main.js', root));

function runCli(args: readonly string[]): number {
  const result = spawnSync(process.execPath, [cli, ...args], {
    cwd: fileURLToPath(root),
    stdio: 'inherit',
  });
  if (result.error) {
    throw result.error;
  }
  return result.status ?? (result.signal === INTERRUPT_SIGNAL ? 130 : 1);
}

function run(args: readonly string[]): number {
  const [option] = args;
  if (
    args.length > 1 ||
    (option && ![CHECK_OPTION, HELP_OPTION].includes(option))
  ) {
    process.stderr.write(`${usage}\n`);
    return 1;
  }
  if (option === HELP_OPTION) {
    process.stdout.write(`${usage}\n`);
    return 0;
  }

  const documents = Object.entries({
    [fixture.sourcePath]: fixture.sourceSha256,
    ...fixture.linkedDocumentHashes,
  });
  for (const [path, expectedHash] of documents) {
    const contents = readFileSync(new URL(path, snapshot));
    const hash = createHash('sha256').update(contents).digest('hex');
    if (hash !== expectedHash) {
      throw new Error(`快照 SHA-256 不匹配：${path}`);
    }
  }
  process.stdout.write(
    `已校验 ${documents.length} 份快照：${fixture.corpusId}\n`,
  );
  if (option === CHECK_OPTION) {
    return 0;
  }
  if (!existsSync(cli)) {
    throw new Error('请先运行 pnpm build。');
  }

  const initialized = runCli(['vector-init']);
  if (initialized !== 0) {
    return initialized;
  }
  for (const [path] of documents) {
    const status = runCli([
      'index-demo',
      path,
      '--workspace',
      fileURLToPath(snapshot),
      '--corpus-id',
      fixture.corpusId,
    ]);
    if (status !== 0) {
      process.stderr.write(`入库未完成，失败文档：${path}\n`);
      return status;
    }
  }
  return 0;
}

try {
  process.exitCode = run(process.argv.slice(2));
} catch (error) {
  process.stderr.write(
    `无法初始化评测资料集：${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exitCode = 1;
}
