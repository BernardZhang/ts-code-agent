import {
  DesktopStreamCommandType,
  streamMessageSchema,
} from './conversations/desktop-stream.js';
import { DesktopIpcChannel } from './conversations/contract.js';
import { isConversationRoute } from './conversations/desktop-routes.js';
import {
  isSpeechRoute,
  isSpeechTranscribeRoute,
  SPEECH_MAX_AUDIO_BYTES,
} from './speech/speech-contract.js';
import { resolveWorkspace } from './workspace.js';
import { mkdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  app,
  BrowserWindow,
  desktopCapturer,
  dialog,
  ipcMain,
  protocol,
  session,
} from 'electron';
import {
  loadDesktopWorkspace,
  saveDesktopWorkspace,
} from './desktop-workspace.js';
import {
  DESKTOP_PAGE,
  resolveDesktopPage,
  resolveDesktopPreloadPath,
} from './desktop-dev.js';
import { startDesktopHost } from './desktop-host-client.js';
import { HOST_REQUEST_BODY_LIMIT } from './ui-contract.js';

const SCHEME = 'agent-ui';
const CHANNEL = DesktopIpcChannel.TASK_REQUEST;
const SELECT_WORKSPACE = DesktopIpcChannel.SELECT_WORKSPACE;
const assetPath = /^\/assets\/[a-zA-Z0-9_-]+\.(?:js|css)$/u;
const taskReadPath =
  /^\/tasks\/[a-z0-9][a-z0-9-]{0,79}(?:\/(?:diff|files|validation\/[a-z0-9-]{1,128}|history(?:\/[a-z0-9][a-z0-9-]{0,79}\/diff)?))?$/u;
const taskWritePath =
  /^\/tasks\/[a-z0-9][a-z0-9-]{0,79}\/(?:review|approve|verify|revise|direct|resume-delivery|withdraw-delivery)$/u;
const webRoot = fileURLToPath(new URL('./web/', import.meta.url));

protocol.registerSchemesAsPrivileged([
  { scheme: SCHEME, privileges: { standard: true, secure: true } },
]);

async function serveAsset(request: Request) {
  const url = new URL(request.url);
  if (
    request.method !== 'GET' ||
    url.hostname !== 'workbench' ||
    (url.pathname !== '/' && !assetPath.test(url.pathname))
  ) {
    return new Response(null, { status: 404 });
  }
  const asset = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
  const type = asset.endsWith('.js')
    ? 'text/javascript'
    : asset.endsWith('.css')
      ? 'text/css'
      : 'text/html';
  try {
    const body = await readFile(join(webRoot, asset));
    return new Response(new Uint8Array(body), {
      headers: {
        'Content-Type': type + '; charset=utf-8',
        'Content-Security-Policy':
          "default-src 'none'; script-src 'self'; style-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch {
    return new Response(null, { status: 404 });
  }
}

async function launch() {
  await app.whenReady();
  const page = resolveDesktopPage(process.env.AGENT_UI_DEV_SERVER_URL);
  const isDevelopment = page !== DESKTOP_PAGE;
  const data = resolve(
    process.env.AGENT_UI_STATE_DIR ?? join(app.getPath('userData'), 'state'),
  );
  await mkdir(data, { recursive: true, mode: 0o700 });
  let workspace =
    process.env.AGENT_UI_WORKSPACE ?? (await loadDesktopWorkspace(data));
  let host = await startDesktopHost(join(data, 'host.db'), workspace);
  let shuttingDown = false;
  app.on('before-quit', (event) => {
    if (shuttingDown) {
      event.preventDefault();
      return;
    }
    event.preventDefault();
    shuttingDown = true;
    ipcMain.removeHandler(CHANNEL);
    ipcMain.removeHandler(DesktopIpcChannel.STREAM);
    ipcMain.removeHandler(SELECT_WORKSPACE);
    void host.close().then(
      () => app.exit(0),
      () => app.exit(1),
    );
  });
  try {
    const allowedOrigin = new URL(page).origin;
    session.defaultSession.setPermissionRequestHandler(
      (_contents, permission, decide, details) => {
        const origin = details.requestingUrl
          ? new URL(details.requestingUrl).origin
          : '';
        decide(permission === 'media' && origin === allowedOrigin);
      },
    );
    session.defaultSession.setPermissionCheckHandler(
      (_contents, permission, requestingOrigin) =>
        permission === 'media' && requestingOrigin === allowedOrigin,
    );
    session.defaultSession.setDisplayMediaRequestHandler(
      (request, callback) => {
        const origin = request.securityOrigin;
        if (origin !== allowedOrigin || !request.audioRequested) {
          callback(null);
          return;
        }
        void desktopCapturer
          .getSources({ types: ['screen'] })
          .then((sources) => {
            const primary = sources[0];
            if (!primary) {
              callback(null);
              return;
            }
            callback({ video: primary, audio: 'loopback' });
          })
          .catch(() => callback(null));
      },
    );
    protocol.handle(SCHEME, serveAsset);

    const window = new BrowserWindow({
      title: 'ts-code-agent · 任务工作台',
      width: 1360,
      height: 900,
      minWidth: 720,
      minHeight: 540,
      webPreferences: {
        preload: resolveDesktopPreloadPath(import.meta.url),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webviewTag: false,
      },
    });
    window.webContents.on('will-navigate', (event) => {
      if (event.url !== page) {
        event.preventDefault();
      }
    });
    window.webContents.on('will-frame-navigate', (event) => {
      if (!event.isMainFrame || event.url !== page) {
        event.preventDefault();
      }
    });
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    function validateSender(event: Electron.IpcMainInvokeEvent) {
      if (
        event.sender !== window.webContents ||
        !event.senderFrame ||
        event.senderFrame !== event.sender.mainFrame ||
        event.senderFrame.url !== page
      ) {
        throw new Error('IPC sender rejected.');
      }
    }
    const subscriptions = new Set<string>();
    let restarted = false;
    async function restartHost() {
      if (shuttingDown || restarted) {
        return;
      }
      restarted = true;
      try {
        host = await startDesktopHost(join(data, 'host.db'), workspace);
        if (!window.webContents.isDestroyed()) {
          await window.webContents.reload();
        }
      } catch {
        if (!window.webContents.isDestroyed()) {
          window.webContents.send(DesktopIpcChannel.HOST_OFFLINE);
        }
      }
    }
    void host.exited.then(restartHost);
    const clearSubscriptions = () => {
      for (const subscriptionId of subscriptions) {
        try {
          host.stream({
            type: DesktopStreamCommandType.UNSUBSCRIBE,
            subscriptionId,
          });
        } catch {
          /* Host already exited */
        }
      }
      subscriptions.clear();
    };
    window.webContents.on('did-start-navigation', clearSubscriptions);
    window.webContents.on('destroyed', clearSubscriptions);
    ipcMain.handle(DesktopIpcChannel.STREAM, (event, raw: unknown) => {
      validateSender(event);
      const message = streamMessageSchema.parse(raw);
      const { subscriptionId } = message;
      if (message.type === DesktopStreamCommandType.SUBSCRIBE) {
        if (subscriptions.size >= 8 || subscriptions.has(subscriptionId)) {
          throw new Error('Invalid subscription');
        }
        subscriptions.add(subscriptionId);
        host.stream(message, (frame) => {
          if (
            !subscriptions.has(subscriptionId) ||
            window.webContents.isDestroyed() ||
            window.webContents.getURL() !== page
          ) {
            return;
          }
          if (!frame) {
            subscriptions.delete(subscriptionId);
          }
          window.webContents.send(
            DesktopIpcChannel.STREAM_FRAME,
            subscriptionId,
            frame,
          );
        });
      } else if (subscriptions.has(subscriptionId)) {
        if (message.type === DesktopStreamCommandType.UNSUBSCRIBE) {
          subscriptions.delete(subscriptionId);
        }
        host.stream(message);
      }
    });
    let choosing = false;
    ipcMain.handle(SELECT_WORKSPACE, async (event, forProject: unknown) => {
      validateSender(event);
      if (choosing) {
        return null;
      }
      choosing = true;
      try {
        const selected = await dialog.showOpenDialog(window, {
          title: forProject === true ? '选择项目文件夹' : '选择工作目录',
          buttonLabel: '使用此目录',
          properties: ['openDirectory'],
          ...(workspace ? { defaultPath: workspace } : {}),
        });
        if (selected.canceled || selected.filePaths.length !== 1) {
          return null;
        }
        const path = selected.filePaths[0];
        if (!path) {
          return null;
        }
        const target = await resolveWorkspace(path);
        try {
          await host.selectWorkspace(target.path, forProject === true);
        } catch (cause) {
          throw new Error('桌面 Host 无法切换工作目录。', { cause });
        }
        if (forProject === true) {
          return target.path;
        }
        workspace = target.path;
        try {
          await saveDesktopWorkspace(data, target.path);
        } catch (cause) {
          throw new Error('已切换工作目录，但无法保存供下次启动使用。', {
            cause,
          });
        }
        return workspace;
      } finally {
        choosing = false;
      }
    });

    ipcMain.handle(
      CHANNEL,
      async (event, path: unknown, method: unknown, body: unknown) => {
        validateSender(event);
        const postBodyLimit =
          typeof path === 'string' &&
          method === 'POST' &&
          isSpeechTranscribeRoute(method, path)
            ? SPEECH_MAX_AUDIO_BYTES
            : HOST_REQUEST_BODY_LIMIT;
        if (
          typeof path !== 'string' ||
          (method !== 'GET' && method !== 'POST') ||
          (method === 'GET' &&
            (body !== undefined ||
              (path !== '/tasks' &&
                path !== '/projects' &&
                !/^\/projects\/[0-9a-f-]{36}\/(?:files|execution)$/u.test(
                  path,
                ) &&
                path !== '/activity' &&
                path !== '/models' &&
                path !== '/workspace/files' &&
                !isSpeechRoute(method, path) &&
                !isConversationRoute(method, path) &&
                !taskReadPath.test(path)))) ||
          (method === 'POST' &&
            ((path !== '/tasks' &&
              path !== '/projects' &&
              !/^\/projects\/[0-9a-f-]{36}\/(?:update|delete|execution)$/u.test(
                path,
              ) &&
              path !== '/activity/cancel' &&
              path !== '/workspace/preview' &&
              !isSpeechRoute(method, path) &&
              !isConversationRoute(method, path) &&
              !taskWritePath.test(path)) ||
              typeof body !== 'string' ||
              Buffer.byteLength(body, 'utf8') > postBodyLimit))
        ) {
          throw new Error('IPC request rejected.');
        }
        return host.request(
          path,
          method,
          typeof body === 'string' ? body : undefined,
        );
      },
    );
    window.once('closed', () => app.quit());
    await window.loadURL(page);
    if (isDevelopment) {
      window.webContents.openDevTools({ mode: 'detach' });
    }
  } catch (error) {
    await host.close();
    throw error;
  }
}

void launch().catch((error: unknown) => {
  console.error(error);
  app.exit(1);
});
