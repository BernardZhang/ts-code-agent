import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';

export interface McpStdioOptions {
  command: string;
  args?: string[];
  cwd?: string;
}

export async function connectMcpStdio(
  options: McpStdioOptions,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const client = new Client({ name: 'ts-code-agent', version: '0.1.0' });
  const transport = new StdioClientTransport({ ...options, stderr: 'inherit' });
  let closed = false;
  let revision = 0;
  client.onclose = () => {
    closed = true;
  };
  client.setNotificationHandler(ToolListChangedNotificationSchema, () => {
    revision++;
  });
  let closing: Promise<void> | undefined;
  const close = () => {
    closed = true;
    return (closing ??= client.close());
  };
  const closeOnAbort = () => {
    void close().catch(() => undefined);
  };
  signal?.addEventListener('abort', closeOnAbort, { once: true });
  try {
    await client.connect(transport, signal ? { signal } : undefined);
    signal?.throwIfAborted();
  } catch (error) {
    await close().catch(() => undefined);
    throw signal?.aborted ? signal.reason : error;
  } finally {
    signal?.removeEventListener('abort', closeOnAbort);
  }
  return {
    close,
    get closed() {
      return closed;
    },
    get revision() {
      return revision;
    },
    callTool: (
      name: string,
      args: Record<string, unknown>,
      signal?: AbortSignal,
    ) =>
      client.callTool(
        { name, arguments: args },
        undefined,
        signal ? { signal } : undefined,
      ),
    readResource: (uri: string, signal?: AbortSignal) =>
      client.readResource({ uri }, signal ? { signal } : undefined),
    getPrompt: (name: string, signal?: AbortSignal) =>
      client.getPrompt({ name }, signal ? { signal } : undefined),
    async listTools(operationSignal?: AbortSignal) {
      const tools = [];
      const cursors = new Set<string>();
      let cursor: string | undefined;
      do {
        operationSignal?.throwIfAborted();
        const page = await client.listTools(
          cursor === undefined ? undefined : { cursor },
          operationSignal ? { signal: operationSignal } : undefined,
        );
        tools.push(...page.tools);
        if (tools.length > 512 || cursors.size >= 64) {
          throw new Error('MCP 工具目录超出限制');
        }
        cursor = page.nextCursor;
        if (cursor !== undefined && cursors.has(cursor)) {
          throw new Error('MCP server repeated a tool pagination cursor');
        }
        if (cursor !== undefined) {
          cursors.add(cursor);
        }
      } while (cursor !== undefined);
      return tools;
    },
  };
}
