# MCP 技术解读与项目设计评审

## 1. MCP 解决什么问题？

MCP（Model Context Protocol，模型上下文协议）是一套标准化协议，用于让 AI 应用接入外部工具、数据和提示模板。

假设我们的 Code Agent 要读取 GitHub Issue，原本需要自己编写 GitHub API 调用、工具描述和参数处理。接入一个提供 Issue 查询工具的 MCP Server 后，Agent 可以通过统一的协议获取工具定义、传入参数并获得结果。对于其他 MCP Server，例如数据库或文档服务，Agent 可以复用同一套接入逻辑。这种标准化和跨 Host 的复用是 MCP 的主要价值。

| 技术             | 职责                                                     |
| ---------------- | -------------------------------------------------------- |
| Function Calling | 模型根据工具描述生成工具名称与调用参数                   |
| Agent Runtime    | 调用模型，管理历史、预算、权限、工具执行与多轮循环       |
| MCP              | 统一 Host 与外部能力提供方之间的发现、调用和数据访问协议 |
| REST API         | 外部系统的一种接口，MCP Server 可以在内部调用它          |

因此项目现有的 `read_file`、`search_code` 等本地函数可以继续直接在 Core 的工具系统中注册。MCP 特别适用于需要对接外部工具生态或对其他 AI 应用开放能力的场景。

依据：[MCP 架构规范](https://modelcontextprotocol.io/specification/2025-11-25/architecture)、[Tools 规范](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)。

## 2. MCP 由哪些角色和能力组成？

| 角色       | 职责                                   | 本项目对应                                                 |
| ---------- | -------------------------------------- | ---------------------------------------------------------- |
| MCP Host   | 管理 Client、用户权限、上下文和模型    | 整个 CLI 或桌面/Web Agent 应用的服务端编排部分             |
| MCP Client | 维护与一个 Server 的连接，收发协议消息 | `packages/adapters/src/mcp/client.ts`                      |
| MCP Server | 提供具体能力、处理请求并返回结果       | `packages/adapters/src/mcp/demo-server.ts` 或第三方 Server |

一个 Host 可以管理多个 Client，每个 Client 对应一个 Server。Host 可以把多个 Server 的工具和本地工具提供给同一 Agent。

Server 可声明以下能力。

| 能力      | 用途                                   | 协议方法                           | 示例                 |
| --------- | -------------------------------------- | ---------------------------------- | -------------------- |
| Tools     | 模型可选择调用的操作                   | `tools/list`、`tools/call`         | 查询 Issue、创建任务 |
| Resources | Host 按需读取的上下文数据，以 URI 标识 | `resources/list`、`resources/read` | 仓库文档、数据表描述 |
| Prompts   | 应用或用户选取的可参数化消息模板       | `prompts/list`、`prompts/get`      | 代码审查提示模板     |

根据双方声明的能力，Server 还可以向 Client 请求采样（Sampling，由 Host 协调模型调用）、工作空间 Roots 或用户补充信息（Elicitation）。这些是可选能力。Resource/Prompt 的返回内容需要 Host 决定是否及如何放进上下文。

协议消息采用 JSON-RPC 2.0。当前项目使用 `stdio`，Client 启动 Server 子进程，通过其 stdin/stdout 传输换行分隔的 JSON 消息。另一种常见标准传输是 Streamable HTTP，用于连接独立运行的服务，可承载 SSE 响应。项目使用的 SDK 锁定为 `@modelcontextprotocol/sdk@1.32.2`，其代码中最高支持的协议版本为 `2025-11-25`，下文以该版本解释握手。

版本提示：较新的 [2026-07-28 规范](https://modelcontextprotocol.io/specification/2026-07-28/basic/versioning) 改为每次请求携带协议版本，可使用 `server/discover` 发现能力，移除了必须先执行 `initialize` 的握手要求。以下时序专门对应项目当前 v1 SDK 和旧版协议，未来升级 SDK 时再评估这一差异。

依据：[Lifecycle](https://modelcontextprotocol.io/specification/2025-11-25/basic/lifecycle)、[Transports](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)、[Resources](https://modelcontextprotocol.io/specification/2025-11-25/server/resources)、[Prompts](https://modelcontextprotocol.io/specification/2025-11-25/server/prompts)、[TypeScript SDK v1 Client](https://ts.sdk.modelcontextprotocol.io/client)。

## 3. MCP 在 Agent 中如何运行？

以用户询问“这个 MCP Server 的版本是多少？”为例，一套通用的 MCP Agent 流程如下。

```mermaid
sequenceDiagram
    actor U as 用户
    participant H as Host / AgentRunner
    participant L as LLM
    participant E as ToolExecutor / Adapter
    participant C as MCP Client (SDK)
    participant S as MCP Server
    H->>C: connect()
    C->>S: initialize
    S-->>C: 协议版本、能力
    C->>S: notifications/initialized
    C->>S: tools/list
    S-->>C: demo_version、inputSchema
    C-->>H: 工具目录
    H->>E: 筛选并注册 ToolDefinition
    U->>H: 查询版本
    H->>L: 用户消息 + 工具描述
    L-->>H: ToolCall(demo_version, format=plain)
    H->>E: 校验权限、参数并执行
    E->>C: callTool(name, args)
    C->>S: tools/call
    S-->>C: content: 0.1.0
    C-->>E: MCP 调用结果
    E-->>H: ToolResult
    H->>L: 新增 tool 消息
    L-->>H: 最终回答
    H-->>U: 0.1.0
```

LLM 通过模型 Provider 接收工具描述，产生普通 Function Calling 消息。Agent 根据工具名称调用对应执行函数，该函数再通过 MCP Client 发起协议请求。例如实际的 MCP 请求可简化为：

```json
{
  "jsonrpc": "2.0",
  "id": 3,
  "method": "tools/call",
  "params": { "name": "demo_version", "arguments": { "format": "plain" } }
}
```

连接、握手及关闭由 SDK 和 Host 管理，通常可在同一连接中多次调用工具。Agent 控制循环，模型根据返回结果决定继续调用或回答。MCP Server 专注执行它提供的操作。

## 4. 本项目当前实现与实际用途

阶段 B 的 [Issue #7](https://github.com/BernardZhang/ts-code-agent/issues/7) 要求实现一种传输的 Client 适配，覆盖工具发现和连接失败。 [Issue #8](https://github.com/BernardZhang/ts-code-agent/issues/8) 要求本地 Server、Agent 调用及 Tools、Resources、Prompts 示例。两项任务的设计目标是学习最小可运行链路。

| 现有模块                                                               | 做了什么                                                                     |
| ---------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| [`client.ts`](../../packages/adapters/src/mcp/client.ts)               | 封装官方 SDK，stdio 连接、分页发现、工具调用、读取资源、获取提示、取消与关闭 |
| [`tools.ts`](../../packages/adapters/src/mcp/tools.ts)                 | 从受信任配置启动子进程，把授权工具的 JSON Schema 转成可执行的 ToolDefinition |
| [`demo-contract.ts`](../../packages/adapters/src/mcp/demo-contract.ts) | Client 和 Server 共用示例名称以及 Zod 输入校验                               |
| [`demo-server.ts`](../../packages/adapters/src/mcp/demo-server.ts)     | 独立进程，暴露 `demo_version`、`demo://version`、`inspect_version`           |
| [`demo-client.ts`](../../packages/adapters/src/mcp/demo-client.ts)     | 启动固定示例进程，将 `demo_version` 包装成 Core 的 `ToolDefinition`          |
| [`main.ts`](../../apps/cli/src/main.ts)                                | `mcp-demo` 命令，主动发现工具、调用工具、读取资源和提示，结束后关闭 Client   |
| [`client.test.ts`](../../packages/adapters/src/mcp/client.test.ts)     | 真实本地 Server 子进程 + Fake Provider，验证 AgentRunner 调用链及异常场景    |

现有 `ToolDefinition` 最值得理解。它把模型工具元数据 (`name`、`description`、`parameters`) 和实际执行 (`inputSchema`、`execute`) 放在一个接口下。以下是 `demo-client.ts` 的实际执行逻辑的简化形式。

```ts
async execute(input, { signal }) {
  const result = await client.callTool(MCP_DEMO_TOOL, input, signal);
  if (result.isError) throw new Error('MCP demo tool failed');
  return result;
}
```

[`ToolRegistry`](../../packages/core/src/tools/registry.ts) 将工具定义注册为可执行工具，其 `list()` 把描述提供给模型。 [`ToolExecutor`](../../packages/core/src/tools/executor.ts) 负责权限检查（调用方提供时）、参数校验、超时、取消，然后执行 `execute`。 [`AgentRunner`](../../packages/core/src/agent/runner.ts) 负责根据模型 ToolCall 调用执行器，并将结果序列化为 tool 消息。整条链路复用了既有 Runtime。

## 5. 如何在项目中使用 MCP

**普通会话和工作台默认关闭 MCP。** 在仓库根目录运行以下命令，生成指向本地示例 Server 的配置，启动 CLI 会话。

```bash
pnpm build
mkdir -p .agent
node --input-type=module <<'JS'
import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
writeFileSync('.agent/mcp-demo.json', JSON.stringify({
  servers: [{
    id: 'demo',
    command: process.execPath,
    args: [resolve('packages/adapters/dist/mcp/demo-server.js')],
    readOnlyTools: ['demo_version']
  }]
}, null, 2), { flag: 'wx' })
JS
pnpm start session --mcp-config "$PWD/.agent/mcp-demo.json" --trace
```

输入「请调用 mcp_demo_demo_version，使用 plain 格式查询版本」。查看终端的工具开始和结束事件，确认结果来自调用。预期版本是 `0.1.0`。也可用 `pnpm start mcp-demo` 直接查看三类能力，独立演示使用固定合约。

桌面和 Web 后端从启动环境读取 `AGENT_MCP_CONFIG`，例如 `AGENT_MCP_CONFIG="$PWD/.agent/mcp-demo.json" pnpm agent-ui:web`。配置对该进程处理的所有项目生效。每次任务创建独立连接，任务结束关闭。CLI 在会话内复用连接，退出时关闭。

**只加载自己信任的配置和可执行文件。** 配置文件和 command 必须使用绝对路径。Server 在配置目录启动，继承宿主用户的系统权限。readOnlyTools 是操作者确认的只读工具名单，工具声明可写时拒绝加载。白名单限制 Agent 可调用的名称，无法限制进程本身的文件和网络访问。更换服务时填写原始工具名，参数定义来自 Server。

## 6. 设计与运行边界

- **发现和注册**。Adapters 分页获取目录，按名单筛选，用 Ajv 编译 JSON Schema。支持默认的 2020-12 和明确声明的 Draft 7。别名采用 `mcp_<服务 ID>_<工具名>`，不兼容字符替换为下划线。重名、缺失工具或不支持的 Schema 使整个装配失败。
- **调用**。CLI 每轮使用独立的 runTools，计划轮同时注册 update_plan。工作台通过 CandidateTask.externalTools 注入工具。两端都使用同一份目录计算上下文预算和执行权限。Core 的 AgentRunner、ToolExecutor 复用原有流程。
- **失败**。连接和发现各有 10 秒时限。收到目录变更通知时旧定义失效，CLI 下一轮重新发现。断连后重开会话或发起新任务，调用无自动重试。工具错误保留有限文本诊断，协议失败单独提示。
- **结果**。优先使用结构化结果，否则拼接文本。超过 8192 个 UTF-16 代码单元时返回截断文本和 truncated 标记。纯非文本内容明确报错。资源和提示模板由示例显式获取。
- **范围**。当前支持本地 stdio 和显式授权的只读工具。写操作需要独立的审批与副作用处理策略。

## 7. 验证

```bash
pnpm build
pnpm exec vitest run packages/adapters/src/mcp tests/integration/session-cli.test.ts apps/agent-host/src/task-host.test.ts
pnpm start mcp-demo
```

[适配测试](../../packages/adapters/src/mcp/tools.test.ts) 使用真实子进程发布宿主未知的工具，验证同名路由、权限、参数、取消、断连、目录刷新和大输出。CLI 与工作台测试分别使用模拟 Ollama 和固定 Provider，验证模型收到工具描述和执行结果。

真实模型验证使用 Node.js v26.12.1、pnpm 10.34.7、Ollama 0.40.25 和 qwen3:8b（500a1f067a9f）。以 8192 上下文、关闭思考、非流式和追踪模式运行 CLI。终端记录了 `mcp_demo_demo_version` 调用成功，最终回答 `0.1.0`。从启动到退出耗时约 5.8 秒。历史实验见[学习记录](runtime-to-code-workflow.md)。
