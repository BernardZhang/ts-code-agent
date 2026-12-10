import { log } from 'node:console';
import { execFileSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { arch, platform } from 'node:process';
import { fileURLToPath, URL } from 'node:url';
import electron from 'electron';
import { build } from 'esbuild';

const appName = 'Code Agent';
const bundleId = 'dev.tscodeagent.workbench';

if (platform !== 'darwin' || arch !== 'arm64') {
  throw new Error('This local package requires macOS on Apple Silicon.');
}

const dist = fileURLToPath(new URL('../dist/', import.meta.url));
const packageDirectory = join(dist, 'packages');
await mkdir(packageDirectory, { recursive: true });
const output = await mkdtemp(join(packageDirectory, 'darwin-arm64-'));
const bundle = join(output, appName + '.app');
const runtime = dirname(dirname(dirname(electron)));
execFileSync('/usr/bin/ditto', [runtime, bundle], { stdio: 'inherit' });

const contents = join(bundle, 'Contents');
const app = join(contents, 'Resources', 'app');
await mkdir(app);
await build({
  entryPoints: {
    main: join(dist, 'desktop.js'),
    'desktop-host-process': join(dist, 'desktop-host-process.js'),
  },
  outdir: app,
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'esm',
  external: ['electron'],
  banner: {
    js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);",
  },
});
await cp(join(dist, 'desktop-preload.cjs'), join(app, 'desktop-preload.cjs'));
await cp(join(dist, 'web'), join(app, 'web'), { recursive: true });
await writeFile(
  join(app, 'package.json'),
  JSON.stringify({
    name: 'ts-code-agent-workbench',
    productName: appName,
    version: '0.1.0',
    private: true,
    type: 'module',
    main: 'main.js',
  }),
);
const plist = join(contents, 'Info.plist');
for (const [key, value] of [
  ['CFBundleIdentifier', bundleId],
  ['CFBundleName', appName],
  ['CFBundleDisplayName', appName],
]) {
  execFileSync(
    '/usr/libexec/PlistBuddy',
    ['-c', 'Set :' + key + ' ' + value, plist],
    {
      stdio: 'inherit',
    },
  );
}
execFileSync(
  '/usr/bin/codesign',
  ['--force', '--deep', '--sign', '-', bundle],
  {
    stdio: 'inherit',
  },
);
execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', bundle], {
  stdio: 'inherit',
});
log(bundle);
