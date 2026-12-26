import { stripVTControlCharacters } from 'node:util';
import { readFile } from 'node:fs/promises';
import { dirname, isAbsolute } from 'node:path';
import { Ajv } from 'ajv';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import {
  ModelError,
  ModelErrorCode,
  type ToolDefinition,
} from '@ts-code-agent/core';
import { connectMcpStdio } from './client.js';

const serverConfig = z.strictObject({
  id: z.string().regex(/^[a-z][a-z0-9_]{0,23}$/),
  command: z.string().min(1).refine(isAbsolute),
  args: z.array(z.string()).optional(),
  readOnlyTools: z.array(z.string().min(1).max(128)).min(1).max(32),
});
const configSchema = z.strictObject({
  servers: z.array(serverConfig).min(1).max(8),
});
type Server = z.infer<typeof serverConfig>;
type Client = Awaited<ReturnType<typeof connectMcpStdio>>;
type Tool = Awaited<ReturnType<Client['listTools']>>[number];
export type McpTool = ToolDefinition<Record<string, unknown>, unknown>;

const MAX_TEXT = 8192;
const MAX_SCHEMA = 16384;
const DISCOVERY_MS = 10000;

function diagnostic(text: string) {
  return stripVTControlCharacters(text.slice(0, 512))
    .replace(/\s+/g, ' ')
    .replace(
      /(bearer\s+|(?:token|password|api[_-]?key)\s*[:=]\s*)\S+/gi,
      '$1[redacted]',
    );
}

function normalize(raw: unknown) {
  const result = CallToolResultSchema.parse(raw);
  const text = result.content
    .flatMap((block) => (block.type === 'text' ? [block.text] : []))
    .join('\n');
  if (result.isError) {
    throw new Error(
      'MCP 工具失败：' + (diagnostic(text) || '服务未提供文本诊断'),
    );
  }
  const structured = result.structuredContent;
  if (
    structured === undefined &&
    result.content.some((block) => block.type !== 'text')
  ) {
    throw new Error('MCP 工具返回了不支持的非文本内容');
  }
  const output = structured === undefined ? text : JSON.stringify(structured);
  if (output.length > MAX_TEXT) {
    return { text: output.slice(0, MAX_TEXT), truncated: true };
  }
  return structured ?? text;
}

function adapt(
  server: Server,
  client: Client,
  tool: Tool,
  revision: number,
): McpTool {
  const name =
    'mcp_' + server.id + '_' + tool.name.replace(/[^a-zA-Z0-9_-]/g, '_');
  const schema = tool.inputSchema;
  if (
    name.length > 64 ||
    tool.annotations?.readOnlyHint === false ||
    JSON.stringify(schema).length > MAX_SCHEMA
  ) {
    throw new ModelError(
      ModelErrorCode.VALIDATION,
      'MCP 工具名称过长、声明可写或参数定义过大：' + name,
    );
  }
  const dialect = schema.$schema;
  const options = {
    strict: true,
    strictRequired: false,
    strictTypes: false,
    ownProperties: true,
  };
  const validator =
    dialect === 'http://json-schema.org/draft-07/schema#'
      ? new Ajv(options)
      : new Ajv2020(options);
  let validate: import('ajv').ValidateFunction<Record<string, unknown>>;
  try {
    validate = addFormats
      .default(validator)
      .compile<Record<string, unknown>>(schema);
  } catch (cause) {
    throw new ModelError(
      ModelErrorCode.VALIDATION,
      '不支持的 MCP 参数定义：' + name,
      { cause },
    );
  }
  return {
    name,
    description: (tool.description ?? tool.name).slice(0, 1024),
    parameters: schema,
    inputSchema: {
      safeParse(value) {
        return validate(value)
          ? { success: true, data: value }
          : {
              success: false,
              error: {
                message: validator.errorsText(validate.errors).slice(0, 512),
              },
            };
      },
    },
    async execute(input, { signal }) {
      signal.throwIfAborted();
      if (client.closed) {
        throw new Error('MCP 连接已断开');
      }
      if (client.revision !== revision) {
        throw new Error('MCP 工具目录已变更，请在下一轮重新调用');
      }
      let result;
      try {
        result = await client.callTool(tool.name, input, signal);
      } catch (cause) {
        signal.throwIfAborted();
        throw new Error(client.closed ? 'MCP 连接已断开' : 'MCP 协议请求失败', {
          cause,
        });
      }
      return normalize(result);
    },
  };
}

async function discover(server: Server, client: Client, signal: AbortSignal) {
  const revision = client.revision;
  const timeout = AbortSignal.timeout(DISCOVERY_MS);
  const tools = await client
    .listTools(AbortSignal.any([signal, timeout]))
    .catch((cause: unknown) => {
      signal.throwIfAborted();
      throw new ModelError(
        timeout.aborted ? ModelErrorCode.TIMEOUT : ModelErrorCode.PROTOCOL,
        'MCP 工具发现失败：' + server.id,
        { cause },
      );
    });
  if (client.closed || revision !== client.revision) {
    throw new ModelError(
      ModelErrorCode.PROTOCOL,
      'MCP 发现期间连接中断或目录变更：' + server.id,
    );
  }
  return server.readOnlyTools.map((name) => {
    const matches = tools.filter((tool) => tool.name === name);
    if (matches.length !== 1) {
      throw new ModelError(
        ModelErrorCode.VALIDATION,
        'MCP 授权工具缺失或重名：' + server.id + '/' + name,
      );
    }
    return adapt(server, client, matches[0]!, revision);
  });
}

/** 配置必须由宿主显式指定。目录变更时只在轮次边界重新发现，旧闭包立即失效。 */
export async function openMcpTools(path: string, signal: AbortSignal) {
  let servers: Server[];
  try {
    if (!isAbsolute(path)) {
      throw new Error('需要绝对路径');
    }
    const config = await readFile(path, { encoding: 'utf8', signal });
    servers = configSchema.parse(JSON.parse(config)).servers;
    if (new Set(servers.map((server) => server.id)).size !== servers.length) {
      throw new Error('重复的 Server ID');
    }
  } catch (cause) {
    signal.throwIfAborted();
    throw new ModelError(
      ModelErrorCode.VALIDATION,
      'MCP 配置无效，请检查绝对路径、Server ID 和只读工具列表',
      { cause },
    );
  }
  const connections: {
    server: Server;
    client: Client;
    revision: number;
    tools: McpTool[];
  }[] = [];
  const close = async () => {
    const results = await Promise.allSettled(
      connections.map(({ client }) => client.close()),
    );
    if (results.some((result) => result.status === 'rejected')) {
      throw new Error('MCP 连接关闭失败');
    }
  };
  async function snapshot(signal: AbortSignal) {
    const tools = new Map<string, McpTool>();
    for (const connection of connections) {
      signal.throwIfAborted();
      const { server, client } = connection;
      if (client.closed) {
        throw new ModelError(
          ModelErrorCode.PROTOCOL,
          'MCP 连接已断开：' + server.id,
        );
      }
      if (client.revision !== connection.revision) {
        connection.tools = await discover(server, client, signal);
        connection.revision = client.revision;
      }
      for (const tool of connection.tools) {
        if (tools.has(tool.name)) {
          throw new ModelError(
            ModelErrorCode.VALIDATION,
            'MCP 工具别名冲突：' + tool.name,
          );
        }
        tools.set(tool.name, tool);
      }
    }
    signal.throwIfAborted();
    if (
      connections.some(
        ({ client, revision }) => client.closed || client.revision !== revision,
      )
    ) {
      throw new ModelError(
        ModelErrorCode.PROTOCOL,
        'MCP 目录在装配期间发生变化，请重新发起任务',
      );
    }
    return [...tools.values()];
  }
  try {
    for (const server of servers) {
      const timeout = AbortSignal.timeout(DISCOVERY_MS);
      const client = await connectMcpStdio(
        {
          command: server.command,
          ...(server.args ? { args: server.args } : {}),
          cwd: dirname(path),
        },
        AbortSignal.any([signal, timeout]),
      ).catch((cause: unknown) => {
        signal.throwIfAborted();
        throw new ModelError(
          timeout.aborted ? ModelErrorCode.TIMEOUT : ModelErrorCode.PROTOCOL,
          'MCP 连接失败：' + server.id,
          { cause },
        );
      });
      connections.push({ server, client, revision: -1, tools: [] });
    }
    const tools = await snapshot(signal);
    return { tools, snapshot, close };
  } catch (cause) {
    await close();
    signal.throwIfAborted();
    throw cause;
  }
}
