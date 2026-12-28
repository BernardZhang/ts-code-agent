# Desktop / Web 工作台客户端重构技术方案

本文保留上一轮客户端分层设计，活动快照与前端回复存储由[会话与轮次设计](technical-design.md)接替。当前实现和既有交付语义见[工作台技术设计](technical-design.md)，任务负责人和验证顺序见[重构实施计划](client-refactor-plan.md)。

## 当前问题及重构原则

| 问题 | 目标 |
|---|---|
| App 包含 32 个 useState、8 个 useEffect，跨越所有业务 | 按功能组织，App 只负责组装 |
| HTTP、IPC、会话鉴权、轮询、SSE 与 UI 混杂 | 统一 HostClient 与活动订阅接口 |
| 任务选择、运行请求、草稿与候选状态重复保存 | Zustand 仅保存客户端状态；Query 缓存 Host 数据；Host 持久化 |
| 活动重连刷新遗漏 canVerify、初始化失败缓存拒绝 Promise | 可恢复连接状态，刷新完整 Host 能力 |
| 非活动刷新路径缺少 revision 核对 | 所有任务数据经过同一个版本合并入口 |
| 审阅及审批条件前后端重复实现 | Host 提供当前候选交付就绪结果，写入时再次校验 |
| UI 原语、文件树和滚动交互自行实现 | 优先复用选定 shadcn 及 AI Elements 组件，保留必要的业务逻辑 |
| 前端独立用例不足，根 typecheck 未覆盖 renderer TSX | 建立前端测试入口并纳入总体验收 |

## 目标目录和依赖方向

```text
apps/agent-host/
├── src/
│   ├── workspace-contract.ts        # 现有 workspace DTO
│   ├── ui-contract.ts               # 新的浏览器安全 HTTP/IPC DTO、schema、状态定义
│   ├── task-host.ts                 # HTTP/IPC 公共 Host 路由，持有交付查询与命令
│   └── ...
└── web/
    ├── main.tsx                     # 挂载根组件、入口样式
    ├── app/
    │   ├── App.tsx
    │   ├── AppProviders.tsx
    │   └── WorkbenchLayout.tsx
    ├── api/
    │   ├── host-client.ts
    │   ├── host-error.ts
    │   ├── query-keys.ts
    │   ├── task-cache.ts
    │   ├── query-client.ts
    │   └── transports/
    │       ├── transport.ts
    │       ├── desktop.ts
    │       └── web.ts
    ├── stores/
    │   ├── navigation-store.ts
    │   ├── conversation-store.ts
    │   └── model-preference-store.ts
    ├── features/
    │   ├── projects/
    │   ├── activity/
    │   ├── tasks/
    │   ├── conversation/
    │   ├── models/
    │   ├── explorer/
    │   └── review/
    ├── components/
    │   ├── ui/                      # shadcn 组件源文件
    │   └── ai-elements/             # 按官方模式封装 Agent 视觉组合；有必要才建立
    ├── styles/
    │   └── globals.css
    └── lib/
        └── utils.ts
```

依赖方向

```mermaid
flowchart TB
    App --> Features
    Features --> UI["UI / AI Elements"]
    Features --> Stores["Zustand stores"]
    Features --> Queries["Query hooks / cache"]
    Features --> Client["HostClient"]
    Queries --> Client
    Client --> DTO["ui-contract / workspace-contract"]
    Client --> Transport
    Transport --> IPC[Desktop IPC]
    Transport --> HTTP[Web HTTP/SSE]
    IPC --> Host
    HTTP --> Host
    Host --> DTO
    Host --> Domain["Code Agent / Core"]
```

业务组件只能通过模块公开入口、Store selector 或 Query hook 获得所需数据。禁止模块从另一个模块内部文件反向导入；必要的跨模块协调放在任务命令或 App 组装层。UI 基础组件不依赖业务 Store 或 HostClient。

禁止生成一个集中了所有 useEffect 和操作的 useWorkbench；模块应可单独挂载并测试。既有组件可迁移并复用，不因目录结构目标而复制代码。

## 共享契约冻结（P2 归属）

以下是实施时需要实际导出的接口。P2 完成后以对应文件的导出为准，变更需要集成负责人批准。其他任务通过公开导出使用，禁止各自定义同一 DTO。

### Host DTO

`src/ui-contract.ts` 导出运行时安全的 schema 及推导类型，复用 `src/workspace-contract.ts` 和 `DeliverySnapshot` 的类型。不得从含 Node.js 运行时依赖的包入口进行值导入。

| 类型 | 核心字段及语义 |
|---|---|
| HostOverview | taskIds、tasks、canStart、canVerify、workspace、workspaceUnavailable；全部能力随重新连接更新 |
| TaskSummary | taskId、projectId?、goal |
| TaskDetail | taskId、projectId?、parent、workspace、goal、inputTokens?、feedback、snapshot、delivery、currentPolicyId、changes?、deliveryReadiness?；P3 后 readiness 必须有值 |
| CandidateCommandResult | 由 HTTP 200 解析为 reply 分支，201 解析为 candidate 分支；禁止根据缺少字段猜测类型 |
| ActivitySnapshot | hostId、seq、active、events；严格校验未知 JSON |
| DeliveryReadiness | 可交付原因、candidateId、revision、检查与审阅计数；Host 写入仍以事务内检查为准 |

`DeliveryReadinessReason` 由公开 enum 或具名常量定义：READY、NO_REVIEW_ITEMS、REVIEW_REQUIRED、VERIFICATION_NOT_CONFIGURED、VERIFICATION_REQUIRED、VERIFICATION_RUNNING、VERIFICATION_POLICY_CHANGED、CONFLICT、DELIVERY_PENDING、DELIVERED、DIRECTORY_WRITE_STARTED。允许同时存在多个理由，Host 根据实际状态返回；纯客户端原因（断线、正在提交）由 review feature 附加。

审批继续使用原 revision 与 requestId。候选验证结果必须绑定 candidateId、tree、policyId、attemptId。历史候选只读，不可在历史面板执行审批。

### 浏览器安全的值与桥接协议

P2 在 `src/ui-contract.ts` 定义 HostErrorCode，覆盖已有路由、鉴权和验证响应的 wire code，迁移返回方、比较方和测试的裸字符串，保留原协议值。解析未知 code 时映射为具名未知错误并保留原值供诊断。IntentStatus、ActivityStatus 和 VERIFY_CHECK 移至同文件，原 delivery-intents.ts、activity-journal.ts、verify-task.ts 从原路径重新导出。浏览器构建测试实际导入这些值。

同文件导出 AgentDesktop。TS preload 实现和 renderer 的 window 声明引用同一类型；对实际打包的 CommonJS preload 运行桥接合同测试。

```ts
interface AgentDesktop {
  selectWorkspace(): Promise<string | null>;
  selectProjectFolder(): Promise<string | null>;
  request(path: string, method: 'GET' | 'POST', body?: string):
    Promise<{ status: number; body: string }>;
}
interface ActivityTransport {
  subscribe(observer: {
    onSnapshot(snapshot: ActivitySnapshot): void;
    onDisconnect(error: unknown): void;
  }, signal: AbortSignal): () => void;
}
```

P2 在 web/api/transports/transport.ts 导出 ActivityTransport，负责 Web SSE、Desktop 单路轮询与数据校验。取消 signal 和返回的幂等清理函数均释放订阅、定时器，屏蔽迟到回调。断线通知后适配器恢复订阅或继续轮询，第一个新快照交给 P5 对账。P5 持有订阅生命周期、代际、缺口检测与 Query 刷新。

### HostClient 方法

```ts
interface HostClient {
  getOverview(signal?: AbortSignal): Promise<HostOverview>;
  listProjects(signal?: AbortSignal): Promise<ProjectSummary[]>;
  createProject(input: CreateProjectInput): Promise<ProjectSummary>;
  selectWorkspace(): Promise<string | null>;
  selectProjectFolder(): Promise<string | null>;
  getTask(taskId: string, signal?: AbortSignal): Promise<TaskDetail>;
  getModels(signal?: AbortSignal): Promise<ModelCatalog>;
  createTask(input: CreateTaskInput): Promise<CandidateCommandResult>;
  reviseTask(taskId: string, input: ReviseTaskInput): Promise<CandidateCommandResult>;
  getActivity(signal?: AbortSignal): Promise<ActivitySnapshot>;
  cancelRun(runId: string): Promise<void>;
  getWorkspaceFiles(projectId?: string, signal?: AbortSignal): Promise<WorkspaceFiles>;
  getCandidateFiles(taskId: string, signal?: AbortSignal): Promise<CandidateFiles>;
  getPreview(input: PreviewInput, signal?: AbortSignal): Promise<FilePreview>;
  getHistory(taskId: string, signal?: AbortSignal): Promise<readonly DeliverySnapshot[]>;
  getHistoricalDiff(taskId: string, candidateId: string, signal?: AbortSignal): Promise<string>;
  review(taskId: string, revision: number, itemId: string): Promise<void>;
  verify(taskId: string, revision: number): Promise<void>;
  approve(taskId: string, revision: number, requestId: string): Promise<DeliveryResult>;
  resumeDelivery(taskId: string, revision: number): Promise<DeliveryResult>;
  withdrawDelivery(taskId: string, revision: number): Promise<DeliveryResult>;
}
```

具体 input、output 与现有路由字段以 src/task-host.ts 为基准（例如 POST /tasks，goal、model?、projectId?、context?、runRequestId；POST /revise，revision、feedback、model?、context?、runRequestId；preview，workspace、path、projectId?）。P2 必须输出 TypeScript 类型与运行时验证，避免后续任务自行反推。

Desktop IPC 目前不能取消已经发送的通用 RPC。读请求在 renderer 中可以丢弃已取消的响应；真实运行取消仍走 cancelRun。Web 的 fetch AbortSignal 只取消请求观察，本身不能承诺停止 Agent。禁止将浏览器卸载、任务切换、取消 Query 等同 Agent 停止。

### Query 和 Store

统一 key 工厂（固定必要参数，不用字符串拼接）：

- overview(), projects(), models(), task(taskId)
- candidateFiles(taskId, candidateId), history(taskId), historicalDiff(taskId, candidateId)
- workspaceFiles(workspacePath, projectId?), preview(workspacePath, projectId?, path)

**任务详情排序。** P2 的 `web/api/task-cache.ts` 是详情缓存的唯一写入入口。读取开始时捕获本地连接代际 epoch、taskId 和该任务递增的 readSeq。连接替换或 Host 重启时递增 epoch，清除旧代际的排序基线并重新获取。所有查询、P5 活动刷新和 P9 命令后的回读共用此入口；命令响应只触发回读。

`mergeTaskDetail(previous, incoming, activeEpoch)` 的前两项为携带上述标记的详情记录（previous 可缺省）。先拒绝非活动 epoch 或 taskId 与请求不符的响应。在同一任务、同一代际内，按 `(snapshot.revision, readSeq)` 字典序取较大者，重复响应保持原值。readSeq 在发起时分配；失败请求不推进已接受记录。activity.seq 仅检测活动事件缺口。例：两个 revision=8 的读取依次发起，第二个先返回 published，第一个晚到的 pending 被忽略。对 conflict 和 withdrawn 使用同一规则。查询库的默认完成回调也须通过该入口，避免二次写回。

客户端导航采用判别联合 `ScopeLocation`，以 workspace/project、draftId 或 taskId 三者关系一次性更新。状态操作通过具名 action：

- `openDraft(projectId?, draftId?)`、`openTask(taskId, projectId?)`、`promoteDraft(draftId, taskId, projectId?)`（仅当选择仍为该草稿时切换）。
- `editInput(scope, text)`、`beginSend(scope, requestId, text, model, at)`、`completeSend(scope, requestId, result)`、`failSend(scope, requestId, error)`、`settleSend(scope, requestId)`。
- 每次运行必须显式传入 scope 与 requestId。非当前 requestId 的迟到事件不能清除新请求或更改其草稿。
- 模型偏好只存选中的模型 ID；模型目录及可用性来自 Query。
- Host activity 的原始快照由 activity 模块维护。流文本选择器按 requestId 读取单个活动项，禁止整页订阅整个快照。
- 草稿、输入、失败原因与本地请求状态由 Zustand 管理；从 Host 获取的任务详情不得拷贝到 Store。Query 的 mutating 状态和 scoped operation 锁通过任务命令集中协调。

查询可针对安全读操作有限自动重试。创建任务、返工、验证、审阅及交付等副作用禁止通用自动重试；需要重试时使用已有服务端协议的幂等键或显式用户操作。


## 典型操作的数据流

**并行生成候选。** 用户在项目 A 发送草稿后切换到项目 B。发送命令捕获 A 的 scope、模型和 requestId。活动订阅按 requestId 读取流式回复。创建成功后更新 A 的任务缓存，只有当前仍选中 A 草稿时才切换到新任务。失败时错误和可编辑输入归属 A。

**审批写回。** 审阅面板读取任务详情中的 deliveryReadiness 和候选版本，显示缺失的审阅项或验证结果。选择确认写入时提交 revision 和 requestId，Host 复核审阅、证据、策略和目标。遇到版本冲突时重新读取任务详情，用户重新核对目标后确认。写入中断后从持久化交付记录恢复并展示续办状态。

## 双端 UI 与迁移

工作台基础控件采用 shadcn/ui。消息、流式滚动与输入区采用官方 AI Elements 组合。现有 Host 提供模型、流事件和任务命令。组件保留中文输入法组合输入、Cmd/Ctrl+Enter 发送、手动上滚暂停追随与失败后编辑重试。P1 在 Vite 生产构建和 Electron 自定义协议下验证 Tailwind CSS 4 产物、焦点恢复和现有 CSP，再确定具体 preset。

迁移期间原工作台继续作为正常入口。各 feature 使用同一份类型化 HostClient 测试，P10 接管入口并清理旧状态。交付就绪信息以新增响应字段引入，由 Host 根据持久化快照推导。P11 以既有任务数据、普通目录写回及 Git 分支交付验证兼容性。

## 生产集成前提

- Electron dev、生产和打包三种入口都须解析到实际发布的 desktop-preload.cjs，并能通过 window.agentDesktop 读取 Host。当前非 dev 路径与打包脚本复制目标不同。
- Docker attach 应持续排空 stdout/stderr，校验 stdout 开头的 ready marker，报告仅保留合计 64 KiB 输出。保持超时、显式取消、容器 inspect 退出码/OOM 校验和资源回收。区分检查非零退出、基础设施故障及取消；开始时已记录 running，终止时只清理仍匹配的 attempt，不发表通过证据，不覆盖后续候选。
- CSP 兼容性以实际触发的 securitypolicyviolation（effectiveDirective、组件和动作）及行为为准。DOM 中出现 style 属性不能直接证明被拦截。P1 分别验证浮层定位、滚动锁定和面板拖动。若各 preset 的相应原语均失败，保留 shadcn 组合，用原生 dialog/select 与外部 CSS grid 的预设宽度切换替代受影响控件，保留键盘和焦点行为。记录拖拽等体验差异。单独放宽 style-src-attr 属于后续策略变更，须另行评审和授权。
