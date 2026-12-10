import { configuredModelCatalog } from './model-catalog.js';
import {
  resolveConfiguredWorkspace,
  WorkspaceAccessError,
} from './workspace.js';
import { randomUUID } from 'node:crypto';
import { renameSync, rmSync, writeFileSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { configuredCandidateVerifier } from './isolated-validation.js';
import { configuredTaskRunner } from './run-task.js';
import { startAgentHost } from './local-http.js';

const stateDirectory = resolve(process.env.AGENT_UI_STATE_DIR ?? '.agent/ui');
await mkdir(stateDirectory, { recursive: true, mode: 0o700 });
const workspace = await resolveConfiguredWorkspace(
  process.env.AGENT_UI_WORKSPACE,
);
const loginPath = resolve(stateDirectory, 'open-agent.html');
const host = await startAgentHost(
  resolve(stateDirectory, 'host.db'),
  fileURLToPath(new URL('./web/', import.meta.url)),
  workspace instanceof WorkspaceAccessError
    ? undefined
    : configuredTaskRunner(stateDirectory, process.env, workspace),
  configuredCandidateVerifier(),
  undefined,
  (url) => {
    const temporary = loginPath + '.' + randomUUID();
    try {
      writeFileSync(
        temporary,
        `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="referrer" content="no-referrer"><meta http-equiv="refresh" content="0;url=${url}"><title>打开 Code Agent</title><a href="${url}">进入本机工作台</a></html>`,
        { flag: 'wx', mode: 0o600 },
      );
      renameSync(temporary, loginPath);
    } finally {
      rmSync(temporary, { force: true });
    }
  },
  () => workspace,
  configuredModelCatalog(),
);
console.log('本机浏览器登录入口 · ' + loginPath);
console.log('Agent UI · ' + host.origin + '/#key=' + host.bootstrapToken);

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    void host.close().catch((error: unknown) => {
      console.error(error);
      process.exitCode = 1;
    });
  });
}
