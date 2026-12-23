import { spawn } from 'node:child_process';
import process from 'node:process';
import { fileURLToPath, URL } from 'node:url';
import electron from 'electron';
import { createServer } from 'vite';

const appDirectory = fileURLToPath(new URL('../', import.meta.url));
const server = await createServer({
  configFile: fileURLToPath(new URL('../vite.config.ts', import.meta.url)),
  root: fileURLToPath(new URL('../web/', import.meta.url)),
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
  },
});

let exitCode = 1;
let child;
try {
  await server.listen();
  server.printUrls();
  const devServerUrl = server.resolvedUrls?.local?.[0];
  if (!devServerUrl) {
    throw new Error('Vite did not provide a local development URL.');
  }

  const electronArgs = ['--enable-source-maps'];
  const inspectSetting = process.env.AGENT_UI_INSPECT?.trim();
  if (inspectSetting) {
    const port =
      inspectSetting === '1' || inspectSetting === 'true'
        ? '9229'
        : inspectSetting;
    electronArgs.push(`--inspect=${port}`);
    process.stdout.write(
      `Electron main process inspector enabled on 127.0.0.1:${port} (open chrome://inspect)\n`,
    );
  }
  electronArgs.push('dist/desktop.js');

  child = spawn(electron, electronArgs, {
    cwd: appDirectory,
    env: { ...process.env, AGENT_UI_DEV_SERVER_URL: devServerUrl },
    stdio: 'inherit',
  });

  const forwardSigint = () => child.kill('SIGINT');
  const forwardSigterm = () => child.kill('SIGTERM');
  process.once('SIGINT', forwardSigint);
  process.once('SIGTERM', forwardSigterm);
  try {
    exitCode = await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', (code) => resolve(code ?? 1));
    });
  } finally {
    process.off('SIGINT', forwardSigint);
    process.off('SIGTERM', forwardSigterm);
  }
} finally {
  await server.close();
}

process.exitCode = exitCode;
