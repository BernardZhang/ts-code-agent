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

需要特别区分两条当前路径。

- CLI `mcp-demo` 真的执行 `tools/list`，但发现结果只用于输出。注册的是事先写好的 `createMcpDemoTool(client)`，参数描述来自共享 Zod 定义。工具调用由 CLI 直接触发。
- 测试通过 Fake Provider 产生 ToolCall，使 AgentRunner 自动执行已注册的 MCP 工具。真实 Server 执行工具并将结果反馈给下一轮模型请求。常用 `session`、`repo-demo`、Agent Host 等入口目前尚未装配通用 MCP Client。

## 5. 现有设计是否合理？

**作为 Issue #7/#8 的学习实现，合理。作为通用 Code Agent 的第三方工具扩展机制，还缺少关键的 Host 集成。**

| 设计                             | 判断           | 原因                                                                                             |
| -------------------------------- | -------------- | ------------------------------------------------------------------------------------------------ |
| MCP SDK 放在 Adapters            | 保留           | Core 保持通用，协议随 SDK 演进                                                                   |
| 复用 ToolRegistry / ToolExecutor | 保留           | 本地工具与 MCP 工具共享运行时执行链路                                                            |
| 本地 stdio + 固定 Server         | 保留为学习示例 | 足以验证真实协议、进程和三种 Server 能力                                                         |
| 固定注册 `demo_version`          | 当前主要局限   | 发现与注册脱节，换第三方 Server 仍需手写工具定义                                                 |
| 直接返回 MCP 结果或抛出通用错误  | 需增强         | `isError` 时丢失 Server 提供的具体错误内容，成功响应仍带原始协议结构，可能包含大体积或非文本内容 |
| 连接所有权与关闭                 | Demo 合理      | `finally` 关闭、支持调用取消；长期会话还需要管理连接存活、能力变更和断连恢复                     |
| 权限与信任                       | 通用接入前完善 | Demo 只启动固定进程；第三方 Server 需要独立配置、工具授权和进程信任策略                          |

## 6. 推荐的模块设计

沿用既有包结构。新增通用接入能力主要放在 Adapters，由 Host 统一装配；Core 继续通过已有 `ToolDefinition` 接口消费工具。

```mermaid
flowchart TD
    H["CLI / Agent Host<br/>Server 配置、连接生命周期、授权"] --> A["Adapters/mcp<br/>连接与工具适配"]
    A -->|调用| S1["GitHub MCP Server"]
    A -->|调用| S2["文档 MCP Server"]
    A -->|生成 ToolDefinition| R["Core / ToolRegistry"]
    N["Code Agent / 本地工具"] --> R
    RUN["Core / AgentRunner"] --> E["Core / ToolExecutor"]
    E --> R
    RUN <-->|Function Calling| L["ModelProvider / LLM"]
```

建议按以下顺序落地，均为设计建议。

1. **定义 Server 配置与连接生命周期。** 每个配置有稳定 `id`、受信任的 command/args（stdio）或后续所需 HTTP endpoint。复用当前 Client 封装，由 CLI 或 Agent Host 在会话开始时建立连接，在会话关闭时回收。首次可只实现 stdio。
2. **实现通用工具适配。** `listTools()` 返回 MCP Tool 后，按授权筛选，将它的 `inputSchema` 用作 `parameters`，在 Adapter 内编译 JSON Schema 校验器并适配现有 `ToolInputSchema.safeParse()`。为远程工具生成稳定、满足模型名称限制的本地别名，如 `mcp_github_get_issue`，保留 `serverId + 原始名称` 用于路由。执行闭包负责 `callTool()`。检查别名冲突、不支持的 Schema，以及失败后的工具注册一致性。
3. **规范调用结果与授权。** 映射 MCP 的业务错误和协议失败，保留安全、有限的诊断内容，支持文本和结构化结果，显式处理暂不支持的内容类型。复用 `PermissionManager`、`ToolExecutor`、运行事件与预算，敏感操作需要 Host 的批准策略。Server 进程自身权限与网络访问需要另行控制，工具白名单无法约束已经启动的第三方进程。
4. **接入常用入口。** 把授权后的工具与本地工具放入会话的 Registry，同一份工具目录提供给模型，与执行权限一致。若 Server 通知工具变更，在下一次运行之前更新目录；断开时显式反馈，避免盲目重试可能已发生的写入。Resources、Prompts 后续由 Host 按需显式获取并放入上下文，避免把全部内容或模板自动塞进每轮请求。

第一步有真实意义的功能验收建议是准备一个未事先定义 schema 的只读测试工具，配置 Server 后自动完成发现、注册、模型调用与结果反馈，再覆盖多 Server 重名、非法参数、取消、断连、拒绝授权、大输出与服务退出。做到这些即可证明通用接入能力。

## 7. 本次验证与学习路径

在 Node.js `v26.12.1`、pnpm `10.34.7` 下重新执行：

```bash
pnpm exec vitest run packages/adapters/src/mcp
pnpm exec tsx apps/cli/src/main.ts mcp-demo
```

- MCP 测试 4/4 通过。覆盖连接重建、初始化前进程退出、不合法初始化响应、Agent 调用、非法工具参数、读取 Resource/Prompt 与不存在资源的错误。
- CLI 成功发现 `demo_version`，返回工具文本 `0.1.0`、资源正文和提示消息。使用现有构建产物，运行中出现 Node 的 `module.register()` 弃用提示。
- 本次未重新运行真实 Ollama MCP 调用。项目早期真实模型实验见 [学习记录](runtime-to-code-workflow.md)，其中也记录了模型直接猜答案的失败用例。
- 本次仅评审并形成设计建议，Issue #7/#8 当前仍为 Open。

建议阅读顺序是 `demo-server.ts` → `client.ts` → `demo-client.ts` → `client.test.ts` → `ToolExecutor` → `AgentRunner`。先理解外部能力如何被暴露、发现与调用，再理解通用 Agent Loop 如何消费这些能力。
