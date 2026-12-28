import { codeTask } from './commands/code-task.js';
import { createInterface } from 'node:readline/promises';
import { ragQuery, type RagQueryOptions } from './commands/rag-query.js';
import { loadEnv } from './load-env.js';
import {
  hybridSearchDemo,
  type HybridSearchDemoOptions,
} from './commands/hybrid-search.js';
import {
  connectMcpDemo,
  FileCheckpointStore,
  createMcpDemoTool,
  MCP_DEMO_RESOURCE,
  MCP_DEMO_PROMPT,
  MCP_DEMO_TOOL,
  readTrace,
  ETraceReadItemType,
} from '@ts-code-agent/adapters';
import {
  ModelErrorCode,
  ToolExecutor,
  ToolRegistry,
  TaskGraph,
  WorkflowEngine,
  WorkflowTaskStatus,
} from '@ts-code-agent/core';
import { Command, CommanderError } from 'commander';
import { ContextError, ModelError } from '@ts-code-agent/core';
import { ZodError } from 'zod';
import { readConfig, type ConfigOptions } from './config.js';
import { chat } from './commands/chat.js';
import { structuredDemo } from './commands/structured-demo.js';
import { toolsDemo } from './commands/tools-demo.js';
import { agentDemo } from './commands/agent-demo.js';
import { planDemo } from './commands/plan-demo.js';
import { contextDemo } from './commands/context-demo.js';
import { repoDemo } from './commands/repo-demo.js';
import { ingestDemo } from './commands/ingest-demo.js';
import {
  createVectorStore,
  indexDemo,
  vectorSearchDemo,
} from './commands/vector-demo.js';
import { embedDemo } from './commands/embed-demo.js';
import {
  readEmbeddingConfig,
  type EmbeddingConfigOptions,
} from './embedding-config.js';
import { session } from './commands/session.js';

const controller = new AbortController();
const cancel = () => controller.abort();
process.once('SIGINT', cancel);

const program = new Command()
  .name('ts-code-agent')
  .description('本地模型与只读仓库分析 CLI')
  .exitOverride();
const configure = (command: Command) =>
  command
    .option('--base-url <url>', 'Ollama 地址')
    .option('--model <name>', '模型名称')
    .option('--context-length <tokens>', '上下文长度')
    .option('--timeout-ms <ms>', '请求超时')
    .option('--think <boolean>', 'true 或 false');

configure(
  program
    .command('session')
    .description('交互式多轮只读仓库会话')
    .option('--trace', '保存脱敏运行追踪到工作区 .agent/traces', false)
    .option('--memory', '启用当前工作区的跨会话记忆', false)
    .option('--auto-memory', '启用长期记忆并自动保存明确的仓库长期约定', false)
    .option('--workspace <directory>', '只读工具工作区，默认当前目录')
    .option('--mcp-config <path>', '显式启用受信任的只读 MCP 配置（绝对路径）')
    .option('--run-max-tokens <count>', '每轮模型 token 预算（含记忆向量化）')
    .option('--run-max-ms <ms>', '每轮 Agent 运行时间预算')
    .option(
      '--run-max-cost-micros <amount>',
      '每轮 Agent 金额预算，以百万分之一货币单位计',
    )
    .option(
      '--input-price-micros <amount>',
      '每个输入 token 的价格（含向量化），以百万分之一货币单位计',
    )
    .option(
      '--output-price-micros <amount>',
      '每个输出 token 的价格，以百万分之一货币单位计',
    )
    .option('--no-stream', '关闭流式输出，使用完整响应'),
).action(
  async (
    options: ConfigOptions & {
      workspace?: string;
      mcpConfig?: string;
      stream: boolean;
      trace: boolean;
      memory: boolean;
      autoMemory: boolean;
      runMaxTokens?: string;
      runMaxMs?: string;
      runMaxCostMicros?: string;
      inputPriceMicros?: string;
      outputPriceMicros?: string;
    },
  ) => {
    const config = readConfig(options);
    // 会话自己区分“取消本轮”和“退出”；不能同时触发单次命令的取消器。
    process.removeListener('SIGINT', cancel);
    try {
      await session(
        config,
        options.workspace,
        options.stream,
        options.trace,
        options.memory,
        options.autoMemory,
        options,
      );
    } finally {
      process.once('SIGINT', cancel);
    }
  },
);

program
  .command('trace-read')
  .description('流式读取脱敏追踪并报告完整性诊断')
  .argument('<file>', 'JSONL 追踪文件')
  .action(async (file: string) => {
    for await (const item of readTrace(file, controller.signal)) {
      if (item.type === ETraceReadItemType.DIAGNOSTIC) {
        process.stderr.write(`[trace:${item.code}] line=${item.line}\n`);
        process.exitCode = 1;
      } else {
        process.stdout.write(`${JSON.stringify(item.record)}\n`);
      }
    }
  });

configure(
  program
    .command('chat')
    .argument('<prompt>', '提示词')
    .option('--no-stream', '关闭流式输出'),
).action(
  async (prompt: string, options: ConfigOptions & { stream: boolean }) => {
    await chat(prompt, readConfig(options), options.stream, controller.signal);
  },
);
program
  .command('context-demo')
  .description('离线演示计划更新与上下文裁剪（模拟 token 成本）')
  .action(() => contextDemo());

configure(program.command('structured-demo')).action(
  async (options: ConfigOptions) => {
    await structuredDemo(readConfig(options), controller.signal);
  },
);
configure(
  program
    .command('plan-demo')
    .argument('<prompt>', '提示词')
    .action(async (prompt: string, options: ConfigOptions) => {
      await planDemo(prompt, readConfig(options), controller.signal);
    }),
);
configure(program.command('tools-demo').argument('<prompt>', '提示词')).action(
  async (prompt: string, options: ConfigOptions) => {
    await toolsDemo(prompt, readConfig(options), controller.signal);
  },
);
configure(
  program
    .command('agent-demo')
    .argument('<prompt>', '提示词')
    .action(async (prompt: string, options: ConfigOptions) => {
      await agentDemo(prompt, readConfig(options), controller.signal);
    }),
);

configure(
  program
    .command('repo-demo')
    .description('通过四个只读工具分析工作区（不修改代码）')
    .argument('<prompt>', '仓库分析任务')
    .option('--workspace <directory>', '工作区目录', '.')
    .option('--trace-tools', '向 stderr 输出工具名、路径与执行状态', false),
).action(
  async (
    prompt: string,
    options: ConfigOptions & { workspace: string; traceTools: boolean },
  ) => {
    await repoDemo(
      prompt,
      options.workspace,
      readConfig(options),
      controller.signal,
      options.traceTools,
    );
  },
);

program
  .command('ingest-demo')
  .description('离线导入 Markdown 或 TXT 并展示分块摘要')
  .argument('<path>', '文档的工作区相对路径')
  .requiredOption('--corpus-id <id>', '稳定的资料集标识')
  .option('--workspace <directory>', '工作区目录', '.')
  .action(
    async (
      sourcePath: string,
      options: { corpusId: string; workspace: string },
    ) => {
      await ingestDemo({
        rootPath: options.workspace,
        sourcePath,
        corpusId: options.corpusId,
        signal: controller.signal,
      });
    },
  );

program
  .command('embed-demo')
  .description('导入文档并调用 Ollama 生成向量摘要')
  .argument('<path>', '文档的工作区相对路径')
  .requiredOption('--corpus-id <id>', '稳定的资料集标识')
  .option('--workspace <directory>', '工作区目录', '.')
  .option('--base-url <url>', 'Ollama 地址')
  .option('--model <name>', 'Embedding 模型名称')
  .option('--dimensions <number>', '模型实际输出的预期向量维度')
  .option('--timeout-ms <ms>', '单批请求超时')
  .action(
    async (
      sourcePath: string,
      options: EmbeddingConfigOptions & {
        corpusId: string;
        workspace: string;
      },
    ) => {
      await embedDemo(
        {
          rootPath: options.workspace,
          sourcePath,
          corpusId: options.corpusId,
          signal: controller.signal,
        },
        readEmbeddingConfig(options),
      );
    },
  );

const configureVectorCommand = (command: Command) =>
  command
    .option('--base-url <url>', 'Ollama 地址')
    .option('--model <name>', 'Embedding 模型')
    .option('--dimensions <number>', '预期向量维度')
    .option('--timeout-ms <ms>', '模型请求超时');

configureVectorCommand(
  program.command('vector-init').description('显式创建 pgvector 扩展和 RAG 表'),
).action(async (options: EmbeddingConfigOptions) => {
  await createVectorStore(readEmbeddingConfig(options)).initialize(
    controller.signal,
  );
  process.stdout.write('向量数据库初始化完成。\n');
});

configureVectorCommand(
  program
    .command('index-demo')
    .description('向量化文档并事务替换数据库片段')
    .argument('<path>', '工作区相对路径')
    .requiredOption('--corpus-id <id>', '资料集标识')
    .option('--workspace <directory>', '工作区目录', '.'),
).action(
  async (
    sourcePath: string,
    options: EmbeddingConfigOptions & {
      corpusId: string;
      workspace: string;
    },
  ) => {
    await indexDemo(
      {
        rootPath: options.workspace,
        sourcePath,
        corpusId: options.corpusId,
        signal: controller.signal,
      },
      readEmbeddingConfig(options),
    );
  },
);

configureVectorCommand(
  program
    .command('vector-search')
    .description('在指定资料集和模型中查询最接近的五个片段')
    .argument('<query>', '查询文本')
    .requiredOption('--corpus-id <id>', '资料集标识'),
).action(
  async (
    query: string,
    options: EmbeddingConfigOptions & { corpusId: string },
  ) => {
    await vectorSearchDemo(
      query,
      options.corpusId,
      readEmbeddingConfig(options),
      controller.signal,
    );
  },
);

configureVectorCommand(
  program
    .command('hybrid-search')
    .description('关键词与向量召回，使用等权 RRF 融合')
    .argument('<query>', '语义查询文本')
    .requiredOption('--corpus-id <id>', '资料集标识')
    .option('--keywords <terms...>', '显式字面关键词，默认按查询空白拆分')
    .option('--source-path <path>', '精确来源路径过滤')
    .option('--document-id <id>', '精确文档 ID 过滤'),
).action(
  async (
    query: string,
    options: EmbeddingConfigOptions & HybridSearchDemoOptions,
  ) => {
    await hybridSearchDemo(
      query,
      options,
      readEmbeddingConfig(options),
      controller.signal,
    );
  },
);

configure(
  program
    .command('rag-query')
    .description('检索资料，构建预算内证据并生成带引用的回答')
    .argument('<question>', '问题')
    .option('--explain', '在 stderr 展示融合候选、原文预览和重排结果')
    .option('--rewrite-query', '先用模型提炼检索词和短语')
    .option('--json', '在 stdout 输出单行 JSON')
    .requiredOption('--corpus-id <id>', '资料集标识')
    .option('--keywords <terms...>', '显式关键词')
    .option('--source-path <path>', '精确来源路径过滤')
    .option('--document-id <id>', '精确文档 ID 过滤')
    .option('--embedding-model <name>', 'Embedding 模型，独立于回答模型')
    .option('--embedding-dimensions <number>', '预期向量维度'),
).action(
  async (
    question: string,
    options: ConfigOptions &
      RagQueryOptions & {
        embeddingModel?: string;
        embeddingDimensions?: string;
      },
  ) => {
    await ragQuery(
      question,
      options,
      readConfig(options),
      readEmbeddingConfig({
        ...(options.baseUrl ? { baseUrl: options.baseUrl } : {}),
        ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}),
        ...(options.embeddingModel ? { model: options.embeddingModel } : {}),
        ...(options.embeddingDimensions
          ? { dimensions: options.embeddingDimensions }
          : {}),
      }),
      controller.signal,
    );
  },
);

program
  .command('mcp-demo')
  .description('连接本地 MCP 示例并发现工具')
  .action(async () => {
    const signal = AbortSignal.any([
      controller.signal,
      AbortSignal.timeout(5000),
    ]);
    try {
      const client = await connectMcpDemo(signal);
      try {
        const tools = await client.listTools(signal);
        const registry = new ToolRegistry();
        registry.register(createMcpDemoTool(client));
        const result = await new ToolExecutor(registry).execute(
          MCP_DEMO_TOOL,
          { format: 'plain' },
          { signal },
        );
        const resource = await client.readResource(MCP_DEMO_RESOURCE, signal);
        const prompt = await client.getPrompt(MCP_DEMO_PROMPT, signal);
        process.stdout.write(
          `${JSON.stringify({ tools, result, resource, prompt }, null, 2)}\n`,
        );
        if (!result.success) {
          process.exitCode = 1;
        }
      } finally {
        await client.close();
      }
    } catch (cause) {
      throw new ModelError(
        ModelErrorCode.PROTOCOL,
        '本地 MCP 示例连接或工具发现失败。',
        { cause },
      );
    }
  });

program
  .command('workflow-demo')
  .description('演示工作流依赖、分支与失败')
  .option('--checkpoint <path>', '保存或加载单进程检查点')
  .option('--ask-approval', '执行选中分支前请求确认')
  .action(
    async ({
      checkpoint,
      askApproval,
    }: {
      checkpoint?: string;
      askApproval?: boolean;
    }) => {
      const graph = new TaskGraph([
        { id: 'source', execute: async () => true },
        {
          id: 'selected',
          dependsOn: ['source'],
          ...(askApproval && {
            approve: async ({ signal }: { signal: AbortSignal }) => {
              if (!process.stdin.isTTY) {
                return false;
              }
              const input = createInterface({
                input: process.stdin,
                output: process.stderr,
              });
              try {
                return (
                  (
                    await input.question('执行示例分支？输入 yes 确认：', {
                      signal,
                    })
                  ).trim() === 'yes'
                );
              } finally {
                input.close();
              }
            },
          }),
          when: ({ dependencies }) => {
            const source = dependencies.get('source');
            return (
              source?.status === WorkflowTaskStatus.SUCCEEDED &&
              source.output === true
            );
          },
          execute: async () => {
            throw new Error('示例任务失败');
          },
        },
        {
          id: 'other',
          dependsOn: ['source'],
          when: () => false,
          execute: async () => 'unused',
        },
        {
          id: 'dependent',
          dependsOn: ['selected'],
          execute: async () => 'unused',
        },
      ]);
      const recovery =
        checkpoint === undefined
          ? undefined
          : {
              graphKey: askApproval
                ? 'workflow-demo-approval-v1'
                : 'workflow-demo-v1',
              store: new FileCheckpointStore(checkpoint),
            };
      const results = await new WorkflowEngine().run(
        graph,
        controller.signal,
        recovery,
      );
      process.stdout.write(
        `${JSON.stringify(Object.fromEntries(results), null, 2)}\n`,
      );
    },
  );

configure(
  program
    .command('code-task <goal>')
    .description('从本地 Git HEAD 生成待审阅的候选 Diff')
    .option('--workspace <directory>', '工作区 Git 根目录', '.')
    .option('--trace-tools', '输出工具名和调用结果'),
).action(
  async (
    goal: string,
    options: ConfigOptions & { workspace: string; traceTools?: boolean },
  ) => {
    await codeTask(
      goal,
      options.workspace,
      readConfig(options),
      controller.signal,
      ...(options.traceTools === undefined
        ? [{}]
        : [{ traceTools: options.traceTools }]),
    );
  },
);

try {
  loadEnv();
  await program.parseAsync();
  if (controller.signal.aborted) {
    process.exitCode = 130;
  }
} catch (error) {
  if (
    controller.signal.aborted ||
    (error instanceof ModelError && error.code === ModelErrorCode.CANCELLED)
  ) {
    process.stderr.write('请求已取消。\n');
    process.exitCode = 130;
  } else if (error instanceof CommanderError) {
    process.exitCode = error.exitCode;
  } else {
    const message =
      error instanceof ZodError
        ? '配置不合法，请检查模型、地址、数字参数以及 think 的 true/false 值。'
        : error instanceof ModelError || error instanceof ContextError
          ? `[${error.code}] ${error.message}`
          : '发生未预期错误。';
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
  }
} finally {
  process.removeListener('SIGINT', cancel);
}
