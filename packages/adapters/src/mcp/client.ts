import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

export interface McpStdioOptions {
  command: string;
  args?: string[];
}

export async function connectMcpStdio(
  options: McpStdioOptions,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const client = new Client({ name: 'ts-code-agent', version: '0.1.0' });
  const transport = new StdioClientTransport({ ...options, stderr: 'inherit' });
  const closeOnAbort = () => {
    void client.close().catch(() => undefined);
  };
  signal?.addEventListener('abort', closeOnAbort, { once: true });
  try {
    await client.connect(transport, signal ? { signal } : undefined);
    signal?.throwIfAborted();
  } catch (error) {
    await client.close().catch(() => undefined);
    throw signal?.aborted ? signal.reason : error;
  } finally {
    signal?.removeEventListener('abort', closeOnAbort);
  }
  return {
    close: () => client.close(),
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
