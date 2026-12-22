import { expect, it } from 'vitest';
import { connectMcpStdio } from './client.js';
import { fileURLToPath } from 'node:url';

it('discovers tools again after closing and reconnecting', async () => {
  for (let attempt = 0; attempt < 2; attempt++) {
    const signal = AbortSignal.timeout(3000);
    const client = await connectMcpStdio(
      {
        command: process.execPath,
        args: [
          '--import',
          'tsx',
          fileURLToPath(new URL('./demo-server.ts', import.meta.url)),
        ],
      },
      signal,
    );
    try {
      expect(await client.listTools(signal)).toMatchObject([
        { name: 'demo_version' },
      ]);
    } finally {
      await client.close();
    }
  }
});

it('rejects when the server process exits before initialization', async () => {
  await expect(
    connectMcpStdio(
      {
        command: process.execPath,
        args: ['-e', 'process.exit(1)'],
      },
      AbortSignal.timeout(3000),
    ),
  ).rejects.toThrow(/closed/i);
});

it('rejects an invalid initialization result from the server', async () => {
  const script = `
    require('node:readline').createInterface({ input: process.stdin })
      .on('line', line => {
        const { id } = JSON.parse(line);
        if (id !== undefined) process.stdout.write(JSON.stringify({
          jsonrpc: '2.0', id, result: {},
        }) + '\\n');
      });
  `;
  await expect(
    connectMcpStdio(
      {
        command: process.execPath,
        args: ['-e', script],
      },
      AbortSignal.timeout(3000),
    ),
  ).rejects.toThrow(/protocolVersion/);
});

it('lets AgentRunner call the MCP tool and handles invalid input and server errors', async () => {
  const {
    AgentRunner,
    EMessageRole,
    EAgentStatus,
    ToolExecutor,
    ToolRegistry,
  } = await import('@ts-code-agent/core');
  const { createMcpDemoTool } = await import('./demo-client.js');
  const { MCP_DEMO_TOOL, MCP_DEMO_PROMPT, MCP_DEMO_RESOURCE } = await import(
    './demo-contract.js'
  );
  const signal = AbortSignal.timeout(3000);
  const client = await connectMcpStdio(
    {
      command: process.execPath,
      args: [
        '--import',
        'tsx',
        fileURLToPath(new URL('./demo-server.ts', import.meta.url)),
      ],
    },
    signal,
  );
  try {
    const registry = new ToolRegistry();
    registry.register(createMcpDemoTool(client));
    const executor = new ToolExecutor(registry);
    const runner = new AgentRunner(
      {
        capabilities: { structuredOutput: false },
        async generate({ messages }) {
          const result = messages.at(-1);
          if (result?.role === EMessageRole.TOOL) {
            expect(result.content).toContain('0.1.0');
            return { text: '0.1.0', usage: {} };
          }
          return {
            text: '',
            usage: {},
            toolCalls: [
              { name: MCP_DEMO_TOOL, arguments: { format: 'plain' } },
            ],
          };
        },
        stream() {
          throw new Error('Streaming is unused');
        },
      },
      executor,
    );
    expect(
      await runner.run({
        request: {
          model: 'fake',
          messages: [{ role: EMessageRole.USER, content: 'Report version' }],
          tools: registry.list(),
          signal,
        },
        maxSteps: 2,
      }),
    ).toMatchObject({ status: EAgentStatus.COMPLETE, steps: 2 });
    expect(
      await executor.execute(MCP_DEMO_TOOL, { format: false }, { signal }),
    ).toMatchObject({ success: false });
    expect(
      await client.callTool(MCP_DEMO_TOOL, { format: false }, signal),
    ).toMatchObject({ isError: true });
    expect(await client.readResource(MCP_DEMO_RESOURCE, signal)).toMatchObject({
      contents: [{ text: '0.1.0' }],
    });
    expect(await client.getPrompt(MCP_DEMO_PROMPT, signal)).toMatchObject({
      messages: [{ role: 'user' }],
    });
    await expect(
      client.readResource('demo://missing', signal),
    ).rejects.toThrow();
  } finally {
    await client.close();
  }
});
