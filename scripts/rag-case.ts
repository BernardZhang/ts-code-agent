import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import fixture from '../tests/fixtures/rag/issue-18-smoke.json' with { type: 'json' };

const HELP_OPTION = '--help';
const INTERRUPT_SIGNAL = 'SIGINT';
const usage = `用法：pnpm rag:case <样本编号 01–${fixture.samples.length}> [rag-query 参数]`;

function run(args: readonly string[]): number {
  const [input, ...options] = args;
  if (input === HELP_OPTION) {
    process.stdout.write(`${usage}\n`);
    return 0;
  }

  const sample = fixture.samples.find(
    ({ id }) => id === input?.padStart(2, '0'),
  );
  if (!sample) {
    process.stderr.write(`${usage}\n`);
    return 1;
  }

  const cli = fileURLToPath(
    new URL('../apps/cli/dist/main.js', import.meta.url),
  );
  if (!existsSync(cli)) {
    process.stderr.write('请先运行 pnpm build，再执行样本。\n');
    return 1;
  }

  process.stderr.write(`[${sample.id}] ${sample.question}\n`);
  const result = spawnSync(
    process.execPath,
    [
      cli,
      'rag-query',
      sample.question,
      '--corpus-id',
      fixture.corpusId,
      '--explain',
      ...options,
    ],
    {
      cwd: fileURLToPath(new URL('../', import.meta.url)),
      stdio: 'inherit',
    },
  );
  if (result.error) {
    process.stderr.write(`无法启动 rag-query：${result.error.message}\n`);
  }
  return result.status ?? (result.signal === INTERRUPT_SIGNAL ? 130 : 1);
}

process.exitCode = run(process.argv.slice(2));
