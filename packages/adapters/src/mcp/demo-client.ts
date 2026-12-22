import type { ToolDefinition } from '@ts-code-agent/core';
import { z } from 'zod';
import { MCP_DEMO_TOOL, mcpDemoInput } from './demo-contract.js';
import { fileURLToPath } from 'node:url';
import { connectMcpStdio } from './client.js';

export function connectMcpDemo(signal?: AbortSignal) {
  return connectMcpStdio(
    {
      command: process.execPath,
      args: [fileURLToPath(new URL('./demo-server.js', import.meta.url))],
    },
    signal,
  );
}

export function createMcpDemoTool(
  client: Awaited<ReturnType<typeof connectMcpDemo>>,
): ToolDefinition<z.infer<typeof mcpDemoInput>, unknown> {
  return {
    name: MCP_DEMO_TOOL,
    description: 'Return the version of the local MCP demo',
    parameters: z.toJSONSchema(mcpDemoInput),
    inputSchema: mcpDemoInput,
    async execute(input, { signal }) {
      const result = await client.callTool(MCP_DEMO_TOOL, input, signal);
      if (result.isError) {
        throw new Error('MCP demo tool failed');
      }
      return result;
    },
  };
}
