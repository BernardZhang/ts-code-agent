import { createHash } from 'node:crypto';
import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import {
  ValidationChannel,
  type DetectedValidationOption,
} from './ui-contract.js';

const PACKAGE_SCRIPT_ORDER = ['test', 'typecheck', 'lint', 'build'] as const;

const PACKAGE_SCRIPT_LABELS: Record<
  (typeof PACKAGE_SCRIPT_ORDER)[number],
  string
> = {
  test: '运行测试',
  typecheck: '类型检查',
  lint: '代码检查',
  build: '构建检查',
};

async function fileExists(path: string): Promise<boolean> {
  try {
    const info = await stat(path);
    return info.isFile();
  } catch {
    return false;
  }
}

async function detectPackageManager(
  rootPath: string,
  pkg: Record<string, unknown>,
): Promise<'pnpm' | 'yarn' | 'npm'> {
  const declared =
    typeof pkg.packageManager === 'string' ? pkg.packageManager : '';
  if (declared.startsWith('pnpm@')) {
    return 'pnpm';
  }
  if (declared.startsWith('yarn@')) {
    return 'yarn';
  }
  if (declared.startsWith('npm@')) {
    return 'npm';
  }
  if (await fileExists(join(rootPath, 'pnpm-lock.yaml'))) {
    return 'pnpm';
  }
  if (await fileExists(join(rootPath, 'yarn.lock'))) {
    return 'yarn';
  }
  return 'npm';
}

export async function detectProjectValidationOptions(
  rootPath: string,
): Promise<DetectedValidationOption[]> {
  const options: DetectedValidationOption[] = [];

  // 1. Node.js / package.json scripts
  const pkgPath = join(rootPath, 'package.json');
  if (await fileExists(pkgPath)) {
    try {
      const raw = await readFile(pkgPath, 'utf8');
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const scripts =
        parsed.scripts && typeof parsed.scripts === 'object'
          ? (parsed.scripts as Record<string, unknown>)
          : {};
      const pm = await detectPackageManager(rootPath, parsed);
      for (const scriptName of PACKAGE_SCRIPT_ORDER) {
        const body = scripts[scriptName];
        if (typeof body === 'string' && body.trim().length > 0) {
          options.push({
            channel: ValidationChannel.LOCAL_SANDBOX,
            label: `${PACKAGE_SCRIPT_LABELS[scriptName]} (${pm} run ${scriptName})`,
            reason: `检测到 package.json scripts.${scriptName}`,
            argv: [pm, 'run', scriptName],
          });
        }
      }
    } catch {
      // Ignore malformed package.json during read-only detection.
    }
  }

  // 2. Python / pyproject.toml
  const pyprojectPath = join(rootPath, 'pyproject.toml');
  if (await fileExists(pyprojectPath)) {
    try {
      const raw = await readFile(pyprojectPath, 'utf8');
      const venvPytest = join(rootPath, '.venv', 'bin', 'pytest');
      const venvRuff = join(rootPath, '.venv', 'bin', 'ruff');
      if (raw.includes('pytest')) {
        const bin = (await fileExists(venvPytest))
          ? '.venv/bin/pytest'
          : 'pytest';
        options.push({
          channel: ValidationChannel.LOCAL_SANDBOX,
          label: `Python 测试 (${bin})`,
          reason: '检测到 pyproject.toml 包含 pytest 配置',
          argv: [bin],
        });
      }
      if (raw.includes('ruff')) {
        const bin = (await fileExists(venvRuff)) ? '.venv/bin/ruff' : 'ruff';
        options.push({
          channel: ValidationChannel.LOCAL_SANDBOX,
          label: `Python 检查 (${bin} check .)`,
          reason: '检测到 pyproject.toml 包含 ruff 配置',
          argv: [bin, 'check', '.'],
        });
      }
    } catch {
      // Ignore unreadable pyproject.toml.
    }
  }

  // 3. Static HTML entry
  try {
    const entries = await readdir(rootPath, { withFileTypes: true });
    const htmlFiles = entries
      .filter((e) => e.isFile() && /\.html?$/iu.test(e.name))
      .map((e) => e.name)
      .sort();
    if (htmlFiles.includes('index.html')) {
      options.push({
        channel: ValidationChannel.STATIC,
        label: '静态页面直出 (index.html)',
        reason: '检测到根目录 index.html',
        entryPath: 'index.html',
      });
    } else if (htmlFiles.length === 1) {
      const single = htmlFiles[0]!;
      options.push({
        channel: ValidationChannel.STATIC,
        label: `静态页面直出 (${single})`,
        reason: `检测到根目录静态文件 ${single}`,
        entryPath: single,
      });
    }
  } catch {
    // Ignore unreadable root directory.
  }

  return options;
}

export async function readScriptPreview(
  rootPath: string,
  argv: string[],
): Promise<string | undefined> {
  if (
    argv.length >= 3 &&
    (argv[0] === 'npm' || argv[0] === 'pnpm' || argv[0] === 'yarn') &&
    argv[1] === 'run'
  ) {
    const scriptName = argv[2]!;
    try {
      const raw = await readFile(join(rootPath, 'package.json'), 'utf8');
      const parsed = JSON.parse(raw) as { scripts?: Record<string, unknown> };
      const body = parsed.scripts?.[scriptName];
      if (typeof body === 'string') {
        return body.slice(0, 4096);
      }
    } catch {
      return undefined;
    }
  }
  return undefined;
}

const FINGERPRINT_FILES = [
  'package.json',
  'pnpm-lock.yaml',
  'package-lock.json',
  'yarn.lock',
  'pyproject.toml',
] as const;

export async function computeDirectPolicyFingerprint(
  rootPath: string,
  channel: ValidationChannel,
  argv: string[],
  image?: string,
): Promise<string> {
  const hash = createHash('sha256');
  hash.update(`channel:${channel}\0`);
  hash.update(`argv:${JSON.stringify(argv)}\0`);
  if (image) {
    hash.update(`image:${image}\0`);
  }
  for (const name of FINGERPRINT_FILES) {
    try {
      const content = await readFile(join(rootPath, name));
      hash.update(`file:${name}:${content.byteLength}\0`);
      hash.update(content);
      hash.update('\0');
    } catch {
      hash.update(`missing:${name}\0`);
    }
  }
  return `direct-${hash.digest('hex').slice(0, 24)}`;
}
