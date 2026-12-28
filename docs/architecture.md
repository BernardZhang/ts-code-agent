# ts-code-agent 架构设计

状态：Day 1–3 已实现，Day 4 实现及验收边界见 docs/learning/day-04.md；Day 2 验证和限制见 docs/learning/day-02.md；Day 3 记录见 docs/learning/day-03.md。本文同时描述后续演进；验证结果见 README。

工作台改版由 Host 持有会话账本与副作用记录，HTTP/SSE 和桌面 IPC 共享轮次契约。Core 提供通用运行事件，Code Agent 提供候选及工具摘要。实施状态与边界见[工作台技术设计](agent-ui/technical-design.md)。

连续任务的轮次、候选保留与双模式续改见[连续工作会话](agent-ui/continuous-session.md)。

## 1. 设计原则

采用 CLI 优先、少量 workspace 包、包内按能力分模块的结构。将通用 Agent 机制、外部协议接入和代码领域能力分离，以适配六阶段学习与交付节奏（当前排期见 learning-roadmap.md）。

通过构造参数显式注入依赖，暂不引入 DI 容器。只有出现实际使用场景时才增加模块或扩展抽象。

## 2. 技术栈

| 层面           | 选择                                                     |
| -------------- | -------------------------------------------------------- |
| 语言与运行时   | TypeScript strict、机器默认 Node.js、ESM                 |
| 包与版本       | pnpm workspace、lockfile；记录 Node 版本，固定 pnpm 版本 |
| 开发与构建     | tsx、tsc；采用与 Node ESM 一致的模块解析设置             |
| 配置和输入校验 | Zod                                                      |
| CLI            | Commander                                                |
| 模型接入       | 原生 fetch、Ollama 原生 API                              |
| 测试           | Vitest，默认离线                                         |
| 代码检查       | ESLint、Prettier                                         |
| 后续日志       | Pino；与可订阅运行事件分开                               |
| 第 2 周协议    | MCP 官方 TypeScript SDK                                  |
| 第 2 周持久化  | 文件 Checkpoint 适配器                                   |
| 第 3 周检索    | PostgreSQL + pgvector、独立 Embedding 接口               |

依赖版本在初始化时根据实际兼容性固定；本文不预设未经验证的版本组合。Ollama 原生运行在 macOS，数据库可在后续使用容器。

## 3. 包边界与依赖

下图展示目标包依赖；实线箭头表示源码依赖方向，不表示运行时数据流。Code Agent 在 Day 2–6 按需创建，Day 1 创建 CLI、Core 与 Adapters；其余能力按学习进度实现。

```mermaid
flowchart TD
    CLI["apps/cli<br/>配置、装配、终端交互"] --> CORE["packages/core<br/>公共接口与通用运行机制"]
    CLI --> ADAPTERS["packages/adapters<br/>外部系统接入"]
    CLI --> CODE["packages/code-agent<br/>后续：代码任务能力"]
    ADAPTERS --> CORE
    CODE --> CORE
```

- Core 定义模型、工具、存储等接口及通用运行逻辑，不导入具体接入包。
- Adapters 将外部系统映射为 Core 接口。
- Code Agent 提供代码任务规划、仓库探索、编辑和验证，通过接口使用检索等依赖。
- CLI 是装配入口，负责配置、命令、终端输出和审批交互。
- 不创建通用 `utils` 或 `shared` 大杂烩；辅助函数放在所属模块内。
- 不用 TypeScript paths 掩盖包依赖；workspace 包通过明确的公开入口和正确的构建配置连接。

### 当前实现全景（2026-12-02）

以下图描述当前代码的实际分层、会话运行链路与 RAG/记忆数据流；目标演进仍见第 6 节。Mermaid 源文件及渲染后的 SVG/PNG 位于 `docs/diagrams/`。

#### 分层与依赖

实线表示 CLI 装配或包之间的源码依赖，虚线表示运行时 I/O。`packages` 内部的 `code-agent` 与 `adapters` 都只依赖 `core`，三者不互相引用。

```mermaid
%%{init: {"theme": "neutral", "flowchart": {"curve": "basis", "nodeSpacing": 40, "rankSpacing": 60, "wrappingWidth": 260}}}%%
flowchart TB
  subgraph CLI["apps/cli · 装配入口与交互"]
    direction LR
    MAIN["main.ts<br/>Commander · SIGINT · .env"]
    CMD["commands/<br/>chat · tools · agent · repo-demo<br/>session · RAG · trace-read"]
    SESS["session/<br/>AgentSession · ConsoleSession<br/>追踪装饰 · 自动记忆"]
    MAIN --> CMD --> SESS
  end

  subgraph PKG["packages · 三个 workspace 包"]
    direction LR
    subgraph CA["code-agent · 代码领域"]
      direction TB
      WS["workspace<br/>路径与越界防护"]
      TOOLS["只读工具<br/>list_directory · read_file<br/>search_code · git_status"]
      INGEST["工作区文档导入"]
    end
    subgraph AD["adapters · 外部接入"]
      direction TB
      OLL["OllamaProvider<br/>OllamaEmbeddingProvider"]
      PG["PostgresVectorStore<br/>PostgresMemoryStore"]
      TRACE["FileTraceStore / Sink<br/>BatchTraceWriter · reader"]
      DOCS["readTextFile<br/>有界 UTF-8 读取"]
      EST["启发式 token 估算"]
    end
    subgraph CORE["core · 通用机制"]
      direction TB
      MODEL["model<br/>Provider · 消息 · 事件"]
      TOOLC["tools<br/>定义 · 注册表 · 执行器"]
      AGENT["agent<br/>AgentRunner"]
      CTX["context<br/>ContextManager"]
      PLAN["planning<br/>TaskPlanner"]
      RET["retrieval<br/>解析 · 分块 · 混合检索<br/>重排 · 证据 · 引用"]
      MEM["memory<br/>MemoryStore · RetrievalMemory"]
      TRACEC["trace<br/>Collector · 事件类型"]
      EMB["embedding<br/>EmbeddingProvider 契约"]
    end
    CA -->|依赖| CORE
    AD -->|依赖| CORE
  end

  subgraph EXT["外部资源"]
    direction LR
    OLLAMA[("Ollama<br/>127.0.0.1:11434")]
    DB[("PostgreSQL 17<br/>+ pgvector")]
    WORK[("工作区<br/>文件系统 / Git")]
    LOGS[(".agent/traces<br/>*.jsonl")]
  end

  CLI -->|装配| PKG
  AD -. HTTP .-> OLLAMA
  AD -. SQL .-> DB
  AD -. 写入 .-> LOGS
  CA -. 读取 .-> WORK
```

[SVG](diagrams/architecture-overview.svg) · [PNG](diagrams/architecture-overview.png) · [Mermaid 源文件](diagrams/architecture-overview.mmd)

#### MCP 工具接入

[Adapters/mcp](../packages/adapters/src/mcp/tools.ts) 管理 stdio 连接、授权目录及参数和结果转换。CLI 按会话持有连接，按轮次生成 runTools；Agent Host 按任务注入 externalTools。两者默认关闭，使用同一套 ToolRegistry、权限与预算机制。配置和生命周期见 [MCP 指南](learning/mcp-guide.md)。

#### 一次 session 轮次

图中按启用 `--trace` 的路径绘制；未启用时 `AgentSession` 直接调用 `AgentRunner`。追踪失败只提示，不改变任务结果。

```mermaid
%%{init: {"theme": "neutral", "sequence": {"actorMargin": 40, "messageMargin": 28}}}%%
sequenceDiagram
    autonumber
    actor U as 用户
    participant CS as ConsoleSession
    participant AS as AgentSession
    participant TR as 追踪装饰 Runner
    participant AR as AgentRunner
    participant CM as ContextManager
    participant MP as ModelProvider
    participant TE as ToolExecutor
    participant TL as 只读工具
    participant MEM as RetrievalMemory

    U->>CS: 普通任务 / /plan 目标
    CS->>AS: submit() / startPlan()
    opt 启用 --memory
        AS->>MEM: 按工作区 scope 召回
        MEM-->>AS: 记忆文本（失败则提示并继续）
    end
    AS->>TR: run(history + request)
    TR->>AR: run(...)
    loop 无工具调用或达到 maxSteps 前
        AR->>CM: 构建本轮上下文（预算裁剪）
        CM-->>AR: messages
        AR->>MP: chat(stream, tools)
        MP-->>AR: 文本增量 / toolCalls / usage
        AR-->>TR: AgentEvent
        TR-->>AS: 转发事件（同时脱敏入队）
        AS-->>CS: 文本 / 工具状态
        alt 响应包含工具调用
            AR->>TE: execute(toolCalls)
            TE->>TL: 校验参数后执行
            TL-->>TE: ToolResult
            TE-->>AR: 全部结果（保持调用顺序）
            AR-->>TR: TOOL_CALL_* 事件
            TR-->>AS: 转发事件
            AS-->>CS: 工具开始 / 结束
        end
    end
    AR-->>AS: complete 或 max_steps + 完整历史
    AS->>AS: 正常返回才提交整轮历史
    Note over AS: 失败 / 取消丢弃半轮，不撤销副作用
    opt COMPLETE 且启用 --auto-memory
        AS->>MEM: 保存匹配到的仓库长期约定
    end
    AS-->>CS: 本轮结果
    CS-->>U: 流式正文 / 工具状态 / 统计
```

[SVG](diagrams/session-runtime.svg) · [PNG](diagrams/session-runtime.png) · [Mermaid 源文件](diagrams/session-runtime.mmd)

#### RAG 数据流

离线入库与在线问答共用同一资料集、模型标识和维度。没有预算内证据时不调用回答模型；引用编号校验只证明编号与来源映射有效，不证明正文事实被证据支持。

```mermaid
%%{init: {"theme": "neutral", "flowchart": {"curve": "basis", "nodeSpacing": 40, "rankSpacing": 60, "wrappingWidth": 280}}}%%
flowchart TB
  subgraph ING["离线入库"]
    direction LR
    DOC["Markdown / TXT"] --> IG["code-agent<br/>工作区路径校验"]
    IG --> PARSE["core<br/>解析 · 分块 · 文档身份"]
    PARSE --> EMB1["Ollama Embedding"]
    EMB1 --> VDB[("pgvector<br/>document / chunk")]
  end

  subgraph RET["在线召回"]
    direction LR
    Q["问题"] --> EMB2["查询向量"]
    Q --> KW["字面关键词"]
    VDB --> VS["向量召回 Top 50"]
    VDB --> KS["关键词召回 Top 50"]
    EMB2 --> VS
    KW --> KS
    VS --> RRF["RRF 融合<br/>1/(60+rank)"]
    KS --> RRF
  end

  subgraph ANS["证据与回答"]
    direction LR
    RRF --> RR["可解释重排<br/>词项覆盖 · 标题 · 原排名"]
    RR --> EC["预算内证据构建<br/>S1 / S2 引用"]
    EC --> GEN["模型生成<br/>answer + evidenceSufficient"]
    GEN --> VC{"引用编号校验"}
    VC -->|通过| OUT["answered<br/>+ 引用来源"]
    VC -->|失败| BAD["invalid_citations"]
    EC -->|预算内无证据| REFUSE["insufficient_evidence<br/>不调用模型"]
  end
```

[SVG](diagrams/rag-flow.svg) · [PNG](diagrams/rag-flow.png) · [Mermaid 源文件](diagrams/rag-flow.mmd)

#### 长期记忆数据流

作用域来自工作区规范绝对路径的 SHA-256；召回文本只进入当轮临时上下文，不写入对话历史。

```mermaid
%%{init: {"theme": "neutral", "flowchart": {"curve": "basis", "nodeSpacing": 40, "rankSpacing": 55, "wrappingWidth": 300}}}%%
flowchart LR
    W["工作区 realpath"] --> H["sha256"] --> S["scopeId"]
    S --> RM["RetrievalMemory<br/>(Core)"]
    CMD["记忆命令<br/>/remember<br/>/update-memory<br/>/forget"] --> RM
    Q["每轮用户输入"] --> RM
    RM --> EMB["OllamaEmbeddingProvider"]
    RM --> MS["PostgresMemoryStore"]
    MS --> T[("agent_memories")]
    RM -. 召回文本 .-> CTX["当轮临时上下文<br/>不写入历史"]
```

[SVG](diagrams/memory-flow.svg) · [PNG](diagrams/memory-flow.png) · [Mermaid 源文件](diagrams/memory-flow.mmd)

#### 部署形态

当前是单机单进程，没有 Web 或 HTTP API 服务：

```text
┌──────────────── Node.js 26 单进程 ────────────────┐
│ CLI → AgentSession → AgentRunner → Provider/Tools │
└──────┬──────────────┬──────────────┬──────────────┘
       │ HTTP         │ TCP          │ fs / child_process
       ▼              ▼              ▼
   Ollama        PostgreSQL      工作区 / Git
 127.0.0.1:11434  (Docker)       .agent/traces
```

## 4. Day 1 实际目录

```text
ts-code-agent/
├── AGENTS.md
├── apps/cli/
│   ├── src/
│   │   ├── main.ts
│   │   ├── bootstrap.ts
│   │   ├── config.ts
│   │   └── commands/
│   │       ├── chat.ts
│   │       └── structured-demo.ts
│   ├── package.json
│   └── tsconfig.json
├── packages/core/
│   ├── src/
│   │   ├── index.ts
│   │   └── model/
│   │       ├── provider.ts
│   │       ├── messages.ts
│   │       ├── events.ts
│   │       └── errors.ts
│   ├── package.json
│   └── tsconfig.json
├── packages/adapters/
│   ├── src/
│   │   ├── index.ts
│   │   └── ollama/
│   │       ├── provider.ts
│   │       ├── mapper.ts
│   │       ├── stream-parser.ts
│   │       └── stream-parser.test.ts
│   ├── package.json
│   └── tsconfig.json
├── tests/
│   ├── integration/
│   └── fixtures/
├── docs/
│   ├── spec.md
│   ├── architecture.md
│   └── adr/                     # 有实际决策记录时创建
├── .env.example
├── .gitignore
├── package.json
├── pnpm-workspace.yaml
├── pnpm-lock.yaml
├── tsconfig.base.json
├── vitest.config.ts
└── README.md
```

测试按实际行为补充，目录不要求全部预先创建。第一天不创建 Code Agent、Web、API 或 contracts 包。

## 5. 模型接入设计

`ModelProvider` 提供普通生成和流式生成两种入口，使用统一的请求、消息、结果和事件类型。请求接受 AbortSignal、模型参数与可选结构化输出 Schema。

- Core 仅包含当前使用的公共概念；工具字段在 Day 2 需求落地时加入。
- Provider 声明实际支持能力；不承诺所有模型均支持结构化输出或工具调用。
- Ollama 的原始字段、NDJSON、使用量与错误在适配层转换。
- Day 1 流式事件包含文本增量和结束事件；失败抛出统一可区分错误，取消单独处理。
- 流解析使用增量 UTF-8 解码与行缓冲，处理跨分片字符、多行、尾行及服务端错误，不假设网络分片对应 JSON 行。
- 调用方累积结构化文本并做 JSON 解析、Zod 校验。JSON Schema 是生成约束，Zod 是程序边界验证。
- 超时与用户取消组合传递到 fetch；结束或异常时清理读流与监听。
- 使用量可能缺失，表示为可选值；token 估算不能伪装成准确统计。

Day 1 保持非交互式单次命令简单。后续多轮聊天复用同一 Provider 接口。

### Day 1 调用与返回流程

下图展示设计中的运行时调用。`ModelProvider` 是 Core 定义的接口，具体实例由 CLI 装配为 `OllamaProvider`；图中的接口调用不增加 Core 对 Adapters 的源码依赖。

```mermaid
sequenceDiagram
    actor User as 用户
    participant CLI as CLI 命令
    participant Config as 配置校验与依赖装配
    participant Provider as ModelProvider 的 Ollama 实现
    participant Ollama as 本机 Ollama 服务
    User->>CLI: 提示词与命令参数
    CLI->>Config: 读取并校验配置
    Config-->>CLI: Provider 实例与请求参数
    CLI->>Provider: 请求 + AbortSignal
    Provider->>Ollama: HTTP /api/chat
    alt 流式文本
        loop 每个网络分片
            Ollama-->>Provider: NDJSON 字节流
            Note over Provider: 增量解码、行缓冲、响应映射
            Provider-->>CLI: 统一文本增量事件
            CLI-->>User: 逐步显示文本
        end
        Provider-->>CLI: 结束事件与可用使用量
    else 非流式或结构化示例
        Ollama-->>Provider: 完整响应
        Provider-->>CLI: 统一结果
        opt 结构化示例
            Note over CLI: JSON 解析 + Zod 校验
        end
        CLI-->>User: 输出结果或校验错误
    end
    Note over CLI,Ollama: Ctrl+C 或超时中断请求；清理资源并返回约定退出码
```

网络、HTTP 和协议错误由适配层分类，CLI 将错误写入 stderr。取消与超时适用于上图所有请求阶段；上图只展开正常响应分支。

## 6. 后续模块演进

| 阶段 | 模块演进                                                                                                              |
| ---- | --------------------------------------------------------------------------------------------------------------------- |
| A    | 在既有 Core/tools、agent、context 与 Code Agent 只读工具上，增加 CLI 会话、流式运行事件、追踪与预算、通用计划执行集成 |
| B    | Core/workflow、Checkpoint 接口；Adapters/mcp、storage；examples/mcp-server                                            |
| C    | Code Agent/permissions、repository、editing、verification、planning；隔离后命令执行                                   |
| D    | Core/retrieval；Code Agent 工作区导入；Adapters 文档读取、Embedding 与 PostgreSQL                                     |
| E    | evals/cases、runner、scorers；故障注入及全量回归                                                                      |
| F    | experiments/langgraph、multi-agent；模块整理、演示与交付                                                              |

运行事件由 Core 定义，CLI 订阅并显示。后续扩展 `run.started`、`tool.started`、`approval.required` 等事件。日志供诊断，事件用于业务状态与评测，两者不能相互替代。

Checkpoint 保存版本化、可序列化状态；不保存工具函数、网络连接或 AbortController。恢复时重新装配依赖，并明确尚未完成的副作用处理策略。

未来 API 管理任务生命周期，Web 订阅对外事件，新增 contracts 通信 Schema。当前仅保留这一方向，不实现后台任务服务或网络协议。

### 六阶段能力演进

下图表示交付顺序，不表示模块之间的代码依赖。每阶段在前一阶段可运行成果上扩展；框架和多 Agent 实验保留在独立实验目录。

```mermaid
flowchart LR
    A["阶段 A<br/>会话、流式、追踪、计划与预算"] --> B["阶段 B<br/>MCP、Workflow、恢复与审批"]
    B --> C["阶段 C<br/>权限、隔离、编辑与验证闭环"]
    C --> D["阶段 D<br/>检索、记忆与检索评测"]
    D --> E["阶段 E<br/>任务评测与故障回归"]
    E --> F["阶段 F<br/>框架对照、演示与交付"]
```

## 7. 验证策略

- 流解析、映射、配置和结构化校验进行离线测试。
- Fake Provider 用于后续 Runtime 的确定性测试。
- CLI 集成检查输出、退出码、取消和错误；使用模拟服务，不依赖模型随机输出。
- 真实 Ollama 冒烟检查独立执行，记录环境与结果。
- 每阶段以 `docs/spec.md` 和当天 Issue 的验收标准判断完成，不以目录数量或代码行数判断。

## 8. 参考资料

- Ollama Chat API：https://docs.ollama.com/api/chat
- Ollama 配置：https://docs.ollama.com/faq
- TypeScript Project References：https://www.typescriptlang.org/docs/handbook/project-references.html
- Vitest：https://vitest.dev/guide/
- MCP TypeScript SDK：https://github.com/modelcontextprotocol/typescript-sdk
- pgvector：https://github.com/pgvector/pgvector

## 9. Day 2 实际实现

Core/tools 提供通用工具描述、运行时校验接口、结果联合类型、注册表及执行器。注册时通过泛型包装闭包保留 Schema 与 execute 的输入类型关系，对外统一为接收 unknown 的 invoke。Core 不依赖 Zod；CLI 的 add 工具使用 Zod 实现校验并转换 JSON Schema。

ModelMessage 按角色区分普通消息、带 toolCalls 的 assistant 消息及带工具名的 tool 结果。Adapters/ollama 负责 Core 与 Ollama 字段转换及响应边界校验；不执行工具。

CLI tools-demo 装配 Provider、注册表和执行器，按“首次生成、顺序执行工具、回传全部结果、再次生成”运行。该节记录Day2历史基线，当时stream拒绝工具请求；当前Provider已支持Ollama原生流式工具对象，见下文#45/#46状态。Agent Loop在Day3实现。

ToolExecutor 以停止 Promise 与工具 Promise 竞争，向工具转发组合后的取消信号并清理资源。取消为协作式，不提供进程隔离、强制终止或事务回滚。

## 10. Day 3 实际实现

Core 的 agent/runner.ts 定义 AgentRunOptions、AgentResult、EAgentStatus 和 AgentRunner，通过公开入口导出。构造时注入 ModelProvider 和 ToolExecutor，run 接收请求及 maxSteps。Core 运行代码不依赖 Zod；Core 的 devDependency Zod 仅用于工具测试。

每次 run 复制消息数组，并将同一 AbortSignal 传给模型与工具；没有外部信号时创建内部信号。每轮模型响应先写入一条完整 assistant 消息，再判断是否含工具调用；工具结果按顺序以 JSON 字符串写入 tool 消息。普通工具失败继续回传，取消及 Provider 错误向上抛出。

模型请求次数达到上限时，最后一轮工具仍执行，返回 max_steps；无工具调用则返回 complete。返回值包含 steps 和 messages，完成时还包含 ModelResult。Runner 不保留跨 run 的内部对话状态；继续对话需要调用方显式传回历史，新 run 重新计步。

CLI agent-demo 负责计算任务的系统提示、工具注册、固定 10 步上限及终端输出。提示遵循与任务正确性不由通用循环保证；不引入自动恢复或结果验证模块。

### Day 3 并行调度补充

AgentRunOptions.toolExecution 使用 EToolExecution 枚举，可选 SEQUENTIAL（默认）或 PARALLEL。并行分支使用 Promise.all 启动同轮工具，保留原调用顺序并在结果全部就绪后追加 tool 消息。ToolExecutor 将普通工具失败转换成 ToolResult，因此一个失败不会使同轮其他结果丢失。两种模式在执行前检查取消，并将同一任务信号传给执行器；并行工具已经开始后，取消无法使它们从未执行。仅对相互独立的调用启用并行，当前不增加调度队列或并发上限。

## 11. Day 4 实际实现

Core/context 定义 MessageTokenEstimator、ContextManager、ContextError 及错误码；估算函数由外部注入。Core/planning 管理计划、稳定步骤 ID 与状态，不调用模型或依赖 Zod。

Adapters/context 提供 UTF-8 JSON 字节数加固定开销的启发式估算；CLI 装配模型配置容量、工具定义成本和 1024 输出预留。预留仅参与本地预算，未作为 Provider 输出硬上限。

#29 的旧轮次摘录只从结构化工具结果保留短标量；自由文本工具正文不进入系统摘录。摘录仍是不可信的历史提示，真实模型可能忽略失败原因或猜测不存在的状态，不能替代重新调用工具。质量对照与剩余验收见[Issue #29 核对](learning/issue-29-acceptance.md)。

Runner 每轮将裁剪结果传入独立模型请求，后续回答和工具结果追加到完整历史。context-demo 将最新演示计划作为 system 保留；plan-demo 使用 JSON Schema 与 Zod 生成并校验初始计划。当前无计划自动执行、轮内压缩、摘要或持久化逐轮请求快照。细节与验证见 docs/learning/day-04.md。

### 原 Issue #6 的阶段 A 集成安排

Issue #6 第一段将 `/plan <目标>` 接入多轮会话。CLI 复用 plan-demo 的结构化生成与校验，为规划请求单独估算预算；规划和执行共享本轮取消信号。AgentSession 暂存新计划，在 Runner 正常返回后与历史一并提交；后续轮次沿用计划，`/reset` 同时清空两者。Runner 的可选动态系统消息回调在每次模型请求前提供最新计划，参与上下文预算，并且只进入当次请求。

AgentSession 从 Runner 的 TOOL_CALL_FINISHED 事件收集成功的只读仓库调用，记录 runId、toolCallId、toolName。工具结果正文沿用既有 tool 消息；下次模型请求的动态系统消息列出引用。计划与引用同轮提交，异常或取消时丢弃草稿，更换计划时引用重新收集。有计划时，Runner 在本轮请求发布 CLI 注册的 `update_plan` 工具定义，并按顺序执行。模型用原生 `toolCalls` 提交变更，工具校验 Schema、步骤 ID 和模型在当前请求看到的证据引用后更新计划草稿。计划工具定义纳入预算；更新结果进入普通 tool 历史，下一次请求通过动态系统消息读取新状态。纯计算通过 `model_reported` 提交结果摘要，终端区分模型报告与引用工具证据的完成状态。范围见 [Day 6 任务范围](day-06-plan.md)。

### 会话与流式的边界

CLI 会话管理输入和内存历史，单次 Agent run 管理当前任务和步数；各自持有独立取消生命周期。Core 统一事件描述文本增量、工具执行及结束，Adapters 映射具体 Provider 流协议，CLI 消费事件显示并由 TraceCollector 记录。会话失败后的半轮历史需显式提交/回滚策略，不得带入缺少工具结果的历史；历史回滚不撤销副作用。Checkpoint 后续保存版本化可恢复状态，检索式记忆另在阶段 D 实现，三者不混用。流式基本链路已实现；追踪与工具/任务生命周期事件仍由#26补齐。

Issue #45 当前实现：`commands/session.ts` 验证 `--workspace`（默认当前目录），装配 Provider、四个只读仓库工具、预算与 Runner；`session/agent-session.ts` 管理内存历史、状态与每轮 AbortController；`session/console-session.ts` 接收 readline 事件、显示结果和处理退出。正常返回才提交整轮历史（包含 max_steps），失败或取消保留之前历史。忙碌判断发生在按回车提交时，不排队；退出先关闭会话并取消当前任务，等待收尾后拆除监听器。主入口在 session 命令运行期间移交 SIGINT 处理，避免同时触发单次命令取消器。

### 最新倒排容量

学习顺序仍按上述六阶段，但日历改为2026-10-28至12-14共41个学习日，每日最多10h。任务表的369h是目标主线预算，另有41h缓冲；原425h初估尚需实测校准，不能由容量倒推证明一定可完成。#45/#46结束时先校准，再按周更新。此排期调整不改变Core/Adapters/CLI依赖边界，也不省略取消、完整工具历史、权限或独立验证。

### Day 5 文本搜索实现

`packages/code-agent/src/tools/search-code.ts` 复用 Core ToolDefinition 和工作区真实路径检查；程序装配扫描预算，模型仅提供 path/content。目录使用有界条目队列，文件以 64 KiB 块读取，增量 TextDecoder 处理 UTF-8 边界，保留跨块 CR 后归一化 CRLF。KMP 前缀状态支持跨块、多行、重叠匹配；环形行列位置表按搜索词长度分配，不保存完整文件。文件句柄在 finally 中关闭，异步读取前后检查 AbortSignal。

字节预算限制文件读取量，不是精确的进程内存上限：单个目录仍由 readdir 一次读取并排序。路径检查不能保证防御检查后文件或目录被并发替换；不提供文件系统快照或 OS 级隔离。搜索结果针对实际扫描内容，不代表仓库在整个运行期间保持不变。

### Day 5 Git 状态执行与解析

Code Agent 将 Git 状态分成 git-status（ToolDefinition 装配）、git-status-process（固定命令与进程生命周期）、git-status-parser（纯协议解析）。进程使用参数数组、shell:false，移除继承的 GIT\_\* 环境覆盖并设置 GIT_OPTIONAL_LOCKS=0，避免可选 index 刷新写入；不接受模型命令或路径。按字节累计 stdout/stderr，在 close 后检查退出码、严格 UTF-8 解码，再交给纯解析器。解析器使用枚举及集中协议组合定义，NUL 分隔保留特殊文件名，不 trim；复制或重命名额外消费一个原路径。

测试使用本机临时 Git 仓库及模拟子进程，不访问网络或真实模型。目录根部 .git 检查只约束当前支持入口形式，不提供对恶意仓库配置或并发路径替换的操作系统级隔离。

### Day 5 CLI 装配

CLI 通过 @ts-code-agent/code-agent 公开入口引入四个工具工厂，以同一真实工作区路径创建工具，注册到 Core ToolRegistry，由既有 ToolExecutor 和 AgentRunner 调度。独立 repo-demo 命令保留 agent-demo 加法学习示例，复用 bootstrap 和启发式 ContextManager；没有在 Core 增加文件系统依赖。提示要求模型依据工具证据、说明截断和失败；提示约束不等于结果验证或文件内容隔离保证。Day 6 的计划执行集成不在此命令本次实现范围内。

CLI 的 RepoToolExecutor 继承既有 ToolExecutor，仅包装调用前后诊断，不改变 Core 的工具执行语义；可选诊断直接写 stderr，不持久化工具输入输出。

### #45 / #46 当前交付边界（2026-11-03）

session默认流式，--no-stream保留非流式对照；Runner的stream选项选择请求路径，两者共用工具调度、步数和上下文逻辑。Provider累积完整文字/工具调用后通过DONE.result交给Runner，文本增量经AgentSession回调传递给终端。MODEL_FINISHED在一次响应完整消费、检查取消和协议之后发送；并非整个任务完成。工具开始/结束及任务终态、稳定关联标识仍待#26，不能宣称追踪体系已经实现。

核心机制学习与实现完成，真实三轮带工具/耗时证据和组合测试仍待验收；完整状态见[会话验收记录](learning/session-cli.md)。

### Core 运行事件

Runner 接受合法的步数配置后发出 RUN_STARTED。上下文构建成功后发出 MODEL_STARTED，完整消费模型响应后发出 MODEL_FINISHED。流式增量使用同一个 runId 和 step。工具调用就绪、交给执行器、执行器返回结果时分别发出 TOOL_CALL_READY、TOOL_CALL_STARTED、TOOL_CALL_FINISHED。toolCallId 在 run 内按步骤及调用位置分配，工具结果仍按模型原始调用顺序加入历史。事件里的 elapsedMs 是从 run 开始计算的单调耗时，工具事件只记录名称、关联标识和结果状态或错误码。

RUN_FINISHED 对每次已开始的 run 发出一次，原因包括 complete、max_steps、failed、cancelled。工具普通失败、校验失败或超时可作为模型后续处理的工具结果。Runner 终态在本轮执行收尾时发出，Session 随后按既有规则提交历史。CLI 工具状态展示和 TraceCollector 接入仍待后续完成。

## TraceCollector 存储分层设计（2026-11-09）

拟由Core负责脱敏、摘要和事件规则，Adapters负责有界文件批处理及重读，CLI负责装配、状态展示与限时收尾。现有同步onEvent采用非阻塞入队及明确拒绝计数，持久化确认模式需独立调整回调和确认语义。

范围、验收与默认参数见[TraceCollector设计草案](superpowers/specs/2026-11-09-trace-collector-design.md)。设计尚待审阅，功能尚未实施。

### FileTraceSink 单文件实现（2026-11-10）

Adapters 已实现 FileTraceSink：异步 open 使用 wx 排他创建及0600权限，不创建父目录；writeFully 推进输入偏移直到全部字节完成，零进展或非法进度报错；写入失败后禁止再写但允许关闭。close 缓存同一个 Promise，开始关闭后不再写入，关闭失败不自动重试。调用方须串行写入并等待写完后关闭，BatchTraceWriter 满足此约定；不承诺 fsync 持久化。

本次仅完成单文件 Sink 与 Writer 集成。目录锁、配额、清理、恢复读取、CLI --trace 及首次失败通知钩子仍待实现。已确认 CLI 策略为追踪初始化或运行期写入失败时提示一次并继续 Agent；此策略尚未接入 CLI。

### FileTraceStore 目录初始化增量（2026-11-10）

已实现目录初始化与独占锁：新目录0700，已有目录必须为当前用户所有且权限0700，拒绝末级符号链接；.writer.lock 使用 wx/0600 创建，记录PID、随机token与创建时间。close幂等，释放前核对文件设备及inode，发现替换则拒绝删除替代锁并关闭自身句柄。该锁针对遵守协议的本地进程，不承诺防御同用户恶意路径替换。

当前遇到任何已有锁均拒绝接管，包括异常遗留锁；尚未实现PID存活校验和安全回收，不代表锁恢复验收完成。Store暂不创建Writer，配额、保留期、活动文件管理及CLI装配继续待实现。

### Trace全链路当前实现（2026-11-12，替代前述未完成状态）

已接通Core TraceCollector、Adapters BatchTraceWriter/FileTraceSink/FileTraceStore/readTrace和CLI TracedAgentRunner。CLI预先创建runId与文件头，装饰Runner事件回调，脱敏记录同步入队，文本输出沿原ConsoleSession路径；finally限时等待Writer，session退出等待Store释放目录锁。Writer通过reserve回调同步预留磁盘预算，失败通知独立于Agent结果。读取器通过trace-read命令报告完整性。

完整调用图、锁恢复与配额边界、真实模型证据见[Trace学习与验收](learning/trace-collector.md)。本实现为本地诊断追踪，不提供fsync、任务恢复或远程存储。

### Trace关闭失败隔离修正（2026-11-15）

Writer已等待所有在途写入，Sink开始关闭后禁止再写。Store在Sink关闭成功或拒绝后均结算文件实际占用，成功结算才解除活动保护；关闭pending/超时不执行结算。单个CLOSE_FAILED不再阻挡后续run或Store最终释放锁，Writer仍报告资源关闭失败。stat失败保留预留和目录保护。初始化失败路径也结算已创建文件，并保留初始化与关闭异常。此策略隔离目录可用性，不保证失败句柄已释放，也不自动重试关闭。

### RAG Embedding CLI 接入

文档分片在 Core 中跳过纯空白片段（包括 Markdown 围栏内的长空白段），
避免单个无效片段使整批向量化失败。有效片段保留原始文本与 UTF-16 来源坐标，
ordinal 按实际输出连续编号；Embedding Provider 继续拒绝纯空白输入。

Core 定义独立 EmbeddingProvider 契约，Adapters 的 OllamaEmbeddingProvider
使用 /api/embed 批量请求，并校验向量数量、维度及有限数值。
CLI 的 embedding-config 集中读取模型与预期维度，embed-demo 装配导入和
Provider，按 16 个片段顺序请求，共用任务 AbortSignal。
全部请求成功后才输出摘要；此演示阶段在内存中消费向量。
持久化命令 index-demo 和 vector-search 使用下述 pgvector 存储接入。

### pgvector 存储接入

Core/retrieval 定义通用文档类型、解析、分片、索引编排和 VectorStore 契约。
Code Agent 的 ingestWorkspaceDocument 校验工作区路径，调用注入的
TextFileReader 读取正文，再交给 Core 的 ingestDocument 规范化、生成文档身份、解析和分片。
Adapters 的 readTextFile 负责本地普通文件的有界读取、严格 UTF-8 解码。
CLI bootstrap 将 readTextFile 注入 ingestWorkspaceDocument，命令取得 ParsedDocument 后，
交给 Core 的 indexDocument 调用注入的 EmbeddingProvider 与 VectorStore。
CLI 装配 OllamaEmbeddingProvider 与 PostgresVectorStore。跨包通过公开入口导入，Adapters 使用 Core 的存储记录
契约接收正文、向量及来源信息。

数据库由 vector-init 显式创建两张专用表，document 保存资料集、文档版本、
路径、实际模型标识与维度，chunk 保存向量及来源元数据。向量使用 pgvector
vector 类型，CHECK 约束每行维度。入库前验证非零向量、有限 float32 数值及
维度。查询在模型、维度和资料集过滤后做精确余弦排序，当前未创建近似索引。

向量化完成后才开启数据库事务。事务通过 advisory transaction lock 串行替换
同一逻辑文档，删除旧片段与插入新片段原子提交，空文档同样执行删除。
每次操作有专属连接，失败或取消关闭连接，未提交事务自动回滚。
提交交接期间的取消和断线无法证明服务器是否已提交，允许重复导入收敛。
当前重复导入重算向量，尚未实现版本缓存或模型权重摘要追踪。
本地 PostgreSQL 17 + pgvector 的启动配置位于 infra/compose.yaml。

完整导入链路的真实模型验证、分批失败边界与验收命令见
[文档切片、向量化与入库验收](learning/rag-ingestion.md)。

### Issue #15 混合检索

Core/retrieval/hybrid-search 定义关键词召回契约、混合查询编排与纯函数 RRF。
混合存储接口以 Pick<VectorStore, 'search'> 复用向量查询，新增 searchKeywords，
既有 VectorStore 实现无需新增必选方法。RetrievalFilter 提供来源路径和文档 ID
精确过滤；两路均在相同资料集、实际模型、维度及过滤范围内取候选。

PostgresVectorStore 使用参数化 strpos 对片段正文做字面子串匹配，
按命中的不同关键词数排序。向量距离或关键词命中数相同时，按文档与片段 ID
稳定排列。当前为小语料扫描基线，没有新增表结构或全文索引。

混合查询先生成一个问题向量，再使用共享 AbortSignal 并发召回，两路各取 50 条。
Core 按文档与片段身份去重，同一路重复结果只计首次排名，
等权累加 1/(60+rank)，最后按分数降序、稳定 ID 升序取前 5 条。
发现同一文档内容版本冲突时明确失败，防止并发入库造成旧新正文混合。
任一路失败均取消共享请求。CLI hybrid-search 展示两路排名及 RRF 分数。

### CLI 本地环境配置

CLI 在执行命令前通过 Node 原生 process.loadEnvFile 加载当前工作目录的 .env。
已有环境变量优先于文件值，命令参数继续由配置模块优先处理。
文件缺失时继续运行，其他读取失败返回不含文件内容的配置错误。
.env 已由 .gitignore 排除；.env.example 作为可提交的配置参考。

### Issue #16 证据上下文构建

Core/retrieval/evidence-context 提供 buildEvidenceContext，接收已经排好序的候选、
证据预算和注入的文本 token 估算器。调用方负责先扣除系统提示、问题、工具定义
及输出预留。构建器按顺序尝试完整片段，超预算则跳过，重复片段和空白正文不装入。
每次估算完整序列化结果，包含引用标签、来源和分隔符成本。
选中的证据分配连续 S1/S2 编号，结果包含正文、估算用量及带版本与坐标的引用映射。
此模块完成预算内证据选择；重排、模型回答和生成引用校验继续由 #16 后续接入。

Core/retrieval/answer-citations 提供 validateAnswerCitations，接收模型回答与
本轮 EvidenceContext.citations。按首次出现顺序解析 [S数字] 并映射来源，
重复引用仅展示一次。未知编号、缺少引用、空回答及没有本轮证据分别报告具名问题码；
输入来源编号重复或不合法时抛出契约错误。valid 仅表示编号与来源映射有效，
正文是否受证据支持仍需独立判断。无证据场景应在调用模型前停止生成。

### RAG 问答编排

Core 的 generateGroundedAnswer 接收问题、已排序候选、预算、消息估算器及
ModelProvider。首先预留 1024 输出 token（由 CLI 指定），计算系统提示和问题
基础成本，再对完整序列化消息估算证据增量。没有预算内证据时返回明确拒答，
模型未被调用。模型通过结构化 answer/evidenceSufficient 返回结果；
证据不足时拒答，引用校验失败时不返回原始生成正文。
结果用 ERagAnswerStatus 表达 answered、insufficient_evidence 和 invalid_citations。

CLI rag-query 装配混合检索、词项覆盖重排、证据上下文与回答引用校验，分开配置
回答模型与 Embedding 模型。RRF 前 20 个候选经过重排取前 5 个，再按预算选取证据。
检索资料以数据形式交给模型；提示与合法引用校验不构成正文事实支持证明。
模型输出 token 预留当前仅用于预算，未下发为生成硬上限。

### 可解释重排基线

Core/retrieval/rerank 使用 Node 原生 Intl.Segmenter 对问题分词，去除常见问法词，
合并显式关键词并去重。重排按正文词项覆盖率降序、标题匹配词数降序、
原 RRF 排名升序处理。零匹配候选继续保留以承接向量召回的同义表达。
结果保留 originalRank、rank、coverage、matchedTerms 和 headingMatches，
CLI 以路径、行号和标题展示比较信息。词项覆盖率不作为无证据拒答阈值，
该规则的检索质量仍需固定样本评测。

真实模型的有证据回答、首轮漏引拦截、提示调整及资料不足拒答记录见
[RAG 问答验收](learning/rag-answer.md)。

### 阶段 D · 长期记忆存储

Core 的 `MemoryStore` 定义保存、更新、删除和向量搜索。CLI 装配时由可信运行环境提供仓库作用域，由调用方通过 Embedding Provider 生成向量。PostgreSQL 适配器使用独立的 `agent_memories` 表，复用文档检索的 pgvector 扩展及连接处理。首次使用时显式调用 `initialize` 初始化表。

记录以作用域和 ID 为联合主键。相同键的重复保存保留现有记录。显式更新同时替换文本和向量。搜索先匹配作用域、模型和维度，再按最大余弦距离筛选，允许空结果。

`session --memory` 以工作区规范绝对路径的哈希作为作用域，装配 Core 的 `RetrievalMemory`。
保存和更新先调用 Embedding Provider，删除直接调用存储。正常输入在 Runner 启动前召回一次。
召回结果通过 Runner 的临时上下文入口和任务计划说明合并，历史仍只包含实际对话。
召回失败时在终端提示并继续当前轮。取消会贯穿向量化和数据库操作。
默认写入来自终端记忆命令。`--auto-memory` 在正常对话成功后从当轮用户输入匹配单行
仓库长期约定，并通过同一个 `RetrievalMemory` 保存。内容哈希用于去重，写入结果单独报告。
写入失败时保留已经完成的会话历史。

### Issue #29 · 记忆访问预算

CLI 为显式启用预算的每轮会话创建账本，记忆召回、计划生成、Runner 和自动保存共享；手动记忆操作独立创建。Core RetrievalMemory 在向量化前按 UTF-8 字节估算输入，结算 Provider 报告的实际输入 token 及零输出 token，未知或超限拒绝后续存储访问。Adapter 将 Ollama 的 prompt_eval_count 映射为可选 inputTokens。每次向量化消耗一步；同一显式输入单价用于生成和向量化。数据库本身不按 token 计价；会话截止信号覆盖数据库等待。
