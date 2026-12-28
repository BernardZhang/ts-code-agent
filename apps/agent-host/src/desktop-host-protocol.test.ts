import { describe, expect, it, vi } from 'vitest';
import {
  createDesktopHostMessageHandler,
  type DesktopHostPort,
} from './desktop-host-protocol.js';
import { HOST_REQUEST_BODY_LIMIT, HostErrorCode } from './ui-contract.js';

describe('desktop host process protocol', () => {
  it('accepts a 32,768 UTF-8 byte body and explicitly rejects 32,769 UTF-8 bytes without hanging pending requests', async () => {
    const replies: unknown[] = [];
    const port: DesktopHostPort = {
      postMessage(message) {
        replies.push(message);
      },
    };
    const hostRequest = vi.fn(async () => ({
      status: 200,
      contentType: 'application/json; charset=utf-8',
      body: '{"ok":true}',
    }));
    const handle = createDesktopHostMessageHandler({
      port,
      hostRequest,
      selectWorkspace: vi.fn(async () => undefined),
      closeHost: vi.fn(async () => undefined),
      exit: vi.fn(),
    });

    const exactPayload = 'a'.repeat(HOST_REQUEST_BODY_LIMIT);
    await handle({
      id: 1,
      type: 'request',
      method: 'POST',
      path: '/tasks',
      body: exactPayload,
    });
    expect(hostRequest).toHaveBeenCalledTimes(1);
    expect(replies[0]).toEqual({
      type: 'result',
      id: 1,
      status: 200,
      body: '{"ok":true}',
    });

    // 10923 Chinese chars = 32769 UTF-8 bytes > 32768
    const oversizedChinese = '中'.repeat(10923);
    expect(Buffer.byteLength(oversizedChinese, 'utf8')).toBe(
      HOST_REQUEST_BODY_LIMIT + 1,
    );
    await handle({
      id: 2,
      type: 'request',
      method: 'POST',
      path: '/tasks',
      body: oversizedChinese,
    });
    expect(hostRequest).toHaveBeenCalledTimes(1);
    expect(replies[1]).toMatchObject({
      type: 'result',
      id: 2,
      status: 413,
    });
    expect(JSON.parse((replies[1] as { body: string }).body)).toMatchObject({
      code: HostErrorCode.INVALID_TASK,
    });

    // Malformed message with an integer id still gets an explicit 400 error reply
    await handle({
      id: 3,
      type: 'request',
      method: 'DELETE',
      path: '/tasks',
    });
    expect(replies[2]).toMatchObject({
      type: 'result',
      id: 3,
      status: 400,
    });
  });

  it('returns 503 HOST_CLOSING when receiving a request after close begins', async () => {
    const replies: unknown[] = [];
    let releaseClose!: () => void;
    const closePromise = new Promise<void>((resolve) => {
      releaseClose = resolve;
    });
    const exit = vi.fn();
    const handle = createDesktopHostMessageHandler({
      port: { postMessage: (msg) => replies.push(msg) },
      hostRequest: vi.fn(async () => ({
        status: 200,
        contentType: 'application/json',
        body: '{}',
      })),
      selectWorkspace: vi.fn(async () => undefined),
      closeHost: vi.fn(() => closePromise),
      exit,
    });

    const closingTask = handle({ id: 10, type: 'close' });
    await handle({ id: 11, type: 'request', method: 'GET', path: '/tasks' });
    expect(replies).toContainEqual({
      type: 'result',
      id: 11,
      status: 503,
      body: JSON.stringify({ code: HostErrorCode.HOST_CLOSING }),
    });
    releaseClose();
    await closingTask;
    expect(exit).toHaveBeenCalledWith(0);
  });
});
