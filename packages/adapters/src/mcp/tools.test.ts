import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import {
  AgentRunner,
  EMessageRole,
  PermissionManager,
  ToolErrorCode,
  ToolExecutor,
  ToolRegistry,
} from '@ts-code-agent/core';
import { openMcpTools } from './tools.js';

// 独立进程只通过协议发布参数定义，宿主无需导入任何工具合约。
const server = `
const input = require('node:readline').createInterface({input: process.stdin});
const send = message => console.log(JSON.stringify({jsonrpc:'2.0', ...message}));
let version = 1;
input.on('line', line => {
  const {id, method, params} = JSON.parse(line);
  if (id === undefined) return;
  if (method === 'initialize') return send({id,result:{
    protocolVersion:params.protocolVersion, capabilities:{tools:{listChanged:true}},
    serverInfo:{name:'fixture',version:'1'}
  }});
  if (method === 'tools/list') return send({id,result:{tools:[
    {name:'get.issue',inputSchema:{type:'object',properties:{id:{type:'integer',minimum:version}},required:['id']}},
    {name:'write',annotations:{readOnlyHint:false},inputSchema:{type:'object'}}
  ]}});
  const number = params.arguments.id;
  if (number === 2) return send({id,result:{isError:true,content:[{type:'text',text:'missing token=secret'}]}});
  if (number === 3) return send({id,result:{content:[{type:'text',text:'x'.repeat(9000)}]}});
  if (number === 4) return process.exit(0);
  if (number === 5) return;
  if (number === 6) {
    version++;
    send({method:'notifications/tools/list_changed'});
  }
  send({id,result:{content:[],structuredContent:{server:process.argv[1],number}}});
});
`;

async function connect(ids: string[], readOnlyTools = ['get.issue']) {
  const dir = await mkdtemp(join(tmpdir(), 'mcp-'));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'config.json');
  await writeFile(
    path,
    JSON.stringify({
      servers: ids.map((id) => ({
        id,
        command: process.execPath,
        args: ['-e', server, id],
        readOnlyTools,
      })),
    }),
  );
  const signal = AbortSignal.timeout(4000);
  const mcp = await openMcpTools(path, signal);
  onTestFinished(() => mcp.close());
  const registry = new ToolRegistry();
  for (const tool of mcp.tools) {
    registry.register(tool);
  }
  return { mcp, registry, signal, executor: new ToolExecutor(registry) };
}

it('discovers only authorized tools and routes identical names to the correct server through AgentRunner', async () => {
  const { registry, executor, signal } = await connect(['first', 'second']);
  const tools = registry.list();
  expect(tools.map((t) => t.name)).toEqual([
    'mcp_first_get_issue',
    'mcp_second_get_issue',
  ]);
  const runner = new AgentRunner(
    {
      capabilities: { structuredOutput: false },
      async generate(request) {
        expect(request.tools).toEqual([tools[1]]);
        const last = request.messages.at(-1);
        if (last?.role === EMessageRole.TOOL) {
          expect(JSON.parse(last.content)).toEqual({
            success: true,
            output: { server: 'second', number: 1 },
          });
          return { text: 'found', usage: {} };
        }
        return {
          text: '',
          usage: {},
          toolCalls: [{ name: tools[1]!.name, arguments: { id: 1 } }],
        };
      },
      stream() {
        throw new Error('unused');
      },
    },
    executor,
  );
  const permissions = new PermissionManager([tools[1]!.name]);
  expect(
    await runner.run({
      request: { model: 'fake', messages: [], tools, signal },
      permissions,
      maxSteps: 2,
    }),
  ).toMatchObject({ steps: 2, result: { text: 'found' } });
  expect(
    await executor.execute(
      tools[0]!.name,
      { id: 1 },
      { signal },
      { permissions },
    ),
  ).toMatchObject({ error: { code: ToolErrorCode.PERMISSION_DENIED } });
});

it('validates inputs, bounds results and keeps a redacted business error', async () => {
  const { executor, signal } = await connect(['demo']);
  const call = (id: unknown) =>
    executor.execute('mcp_demo_get_issue', { id }, { signal });
  expect(await call('1')).toMatchObject({
    error: { code: ToolErrorCode.INVALID_ARGUMENTS },
  });
  expect(await call(2)).toMatchObject({
    error: { message: 'MCP 工具失败：missing token=[redacted]' },
  });
  expect(await call(3)).toMatchObject({
    output: { text: 'x'.repeat(8192), truncated: true },
  });
  expect(await call(4)).toMatchObject({ error: { message: 'MCP 连接已断开' } });
});

it('invalidates stale definitions and refreshes the schema at the next snapshot', async () => {
  const { mcp, executor, signal } = await connect(['demo']);
  const call = (id: number) =>
    executor.execute('mcp_demo_get_issue', { id }, { signal });
  await call(6);
  expect(await call(1)).toMatchObject({ success: false });
  const [updated] = await mcp.snapshot(signal);
  expect(updated!.inputSchema.safeParse({ id: 1 }).success).toBe(false);
});

it('cancels an in-flight call without closing the session', async () => {
  const { executor, signal } = await connect(['demo']);
  const pending = executor.execute(
    'mcp_demo_get_issue',
    { id: 5 },
    { signal: AbortSignal.timeout(50) },
  );
  expect(await pending).toMatchObject({
    error: { code: ToolErrorCode.CANCELLED },
  });
  expect(
    await executor.execute('mcp_demo_get_issue', { id: 1 }, { signal }),
  ).toMatchObject({ success: true });
});

it('rejects ambiguous aliases and explicitly writable tools before publishing a catalog', async () => {
  await expect(connect(['a', 'a_get'], ['get.issue', 'write'])).rejects.toThrow(
    '声明可写',
  );
  await expect(connect(['a', 'a'], ['get.issue'])).rejects.toThrow('Server ID');
  await expect(connect(['a'], ['get.issue', 'get.issue'])).rejects.toThrow(
    '别名冲突',
  );
});
