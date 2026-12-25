# Agent 工作台客户端架构重构实施计划

本文记录 P0–P11 客户端重构。会话账本和双端推送按[工作台轮次实施计划](../superpowers/plans/2026-12-24-workbench-turns.md)推进。

> 面向负责实施、审查和集成的 Agent。本计划适用于独立任务分支和 Git worktree 并行开发。按任务 ID 分派，完成验收后交由集成负责人合并。未经用户授权不提交、推送或创建 PR。
>
> 建议执行时使用 `superpowers:executing-plans`；若由统一调度 Agent 管理多个工作 Agent，可使用 `superpowers:subagent-driven-development`。任务清单以复选框记录。

## 一、目标与范围

将 Agent Host 的 Desktop、Web 共用 renderer 从集中式的 2,043 行 `main.tsx` 重构为职责独立的项目、任务、会话、审阅交付、文件浏览、模型和运行活动模块。

技术栈已确认：

- React 19、TypeScript strict、Vite、Electron。
- Zustand 管理客户端本地状态；TanStack Query 管理 Host 查询和缓存。
- shadcn/ui + AI Elements（采用当前 shadcn 官方 AI Elements 模式和 registry）、Tailwind CSS 4。
- 自研 Agent Runtime、Ollama、Host IPC/HTTP、候选封存和审批写回机制继续使用。

既有功能、已持久化任务、原有目录/Git 交付语义纳入回归范围。Host 可增加类型化响应、就绪状态和必要的协议字段。未经独立产品确认，审批仍需完整审阅和必需验证；不允许仅因按钮禁用就绕过验证。

本计划的完成条件是 Desktop 和 Web 使用新架构运行真实任务，旧 App 控制中心及已经替换的重复状态和接口逻辑全部移除。

### 基线及参考资料

- 基线：2026-12-22，main HEAD `1786fc5`，工作区干净。Node 26.12.1、pnpm 10.34.7。
- 基线检查：`pnpm test` 606 项通过、6 项跳过；客户端 `typecheck:web` 通过。
- [AGENTS.md](https://github.com/BernardZhang/ts-code-agent/blob/main/AGENTS.md)、`docs/spec.md`、`docs/architecture.md`、`docs/agent-ui/technical-design.md`（以任务分支实际文件为准）。
- [shadcn Vite 集成](https://ui.shadcn.com/docs/installation/vite)、[shadcn AI Elements](https://ui.shadcn.com/docs/ai-elements)、[Base UI CSP 配置](https://base-ui.com/react/utils/csp-provider)。

P1 优先验证 Base UI preset。若其他官方 variant 也无法在生产 CSP 下实现某一控件，按技术方案使用原生控件与外部 CSS 兜底。

模块边界、HostClient 方法、DTO、Query key 和状态归属见[客户端重构技术方案](client-refactor-design.md)。

## 二、任务依赖与并行开发

重点：先完成公共底座，再并行实现业务模块。每个任务只改自己的文件。业务模块先独立挂载和测试，App/legacy main 由 P10 集成任务负责（P2 可迁出重复的全局类型声明）。这样既可并行，又避免多人修改同一个 2,043 行文件。

```mermaid
flowchart TD
    P0["P0 基线与测试工具"] --> P1["P1 UI/依赖底座"]
    P0 --> P2["P2 HostClient/DTO/Query 底座"]
    P2 --> P3["P3 Host 交付就绪"]
    P2 --> P4["P4 导航与会话 Store"]
    P2 --> P5["P5 Activity/重连"]
    P4 --> P6["P6 项目/任务导航"]
    P1 --> P6
    P4 --> P7["P7 会话/模型"]
    P5 --> P7
    P1 --> P7
    P2 --> P8["P8 文件浏览"]
    P1 --> P8
    P3 --> P9["P9 审阅/交付"]
    P4 --> P9
    P1 --> P9
    P5 --> P9
    P6 --> P10["P10 App 集成"]
    P7 --> P10
    P8 --> P10
    P9 --> P10
    P10 --> P11["P11 双端验收"]
```

### 2.1 分派矩阵

| ID | 任务 | 前置 | 文件所有权 | 估算净工时 |
|---|---|---|---|---:|
| P0 | 后端前置修复、基线与工程检查 | 无 | preload、验证执行与结算、启动日志、根和 app 清单/lockfile、测试配置 | 6–10h |
| P1 | shadcn/Tailwind/AI Elements 集成及 CSP POC | P0 | 前端构建配置、UI 基础组件、依赖清单/lockfile | 4–6h |
| P2 | typed HostClient、DTO、Query 及传输 | P0 | src/ui-contract.ts、web/api/**、错误码迁移、旧导出及桥接类型 | 4–6h |
| P3 | Host 审批就绪结果 | P2 | src/task-host.ts、专属 readiness 模块和 Host 测试 | 3–4h |
| P4 | Zustand 导航、草稿、运行状态 | P2 | web/stores/** | 3–4h |
| P5 | 运行活动、连接/重连、缓存同步 | P2 | web/features/activity/** | 3–5h |
| P6 | 项目/任务导航 | P1、P2、P4 | web/features/projects/**、tasks/** | 3–4h |
| P7 | 会话、模型、流渲染、命令 | P1、P2、P4、P5 | web/features/conversation/**、models/** | 5–7h |
| P8 | 文件树、Diff、预览、多页签 | P1、P2 | web/features/explorer/** | 4–6h |
| P9 | 候选审阅、验证、审批、冲突与恢复 | P1、P2、P3、P4、P5 | web/features/review/** | 4–6h |
| P10 | App 组装、去掉 legacy main、主题/样式集成 | P6–P9 | web/main.tsx、web/app/**、legacy 移除 | 4–6h |
| P11 | 端到端验收、缺陷收敛、文档 | P10 | docs、集成测试；缺陷回归给对应 owner | 4–6h |

总估算更新为 47–70 净工时，其中 P0 由 2–3h 调整为 6–10h。P0 交接时按真实 Docker 与打包验证耗时校准。

### 2.2 各批次与合并顺序

- 批次 A：P0；集成通过。
- 批次 B：P0 合入并冻结共享依赖后，P1、P2 从同一提交并行，分别验收和合入。仅 P1 可追加 UI 依赖和更新 lockfile。
- 批次 C：P3、P4、P5、P8 并行；P8 等 P1/P2 完成。P3 不修改 P2 公共合同；若发现缺字段，先提合同补丁，由 P2 owner 审核。
- 批次 D：满足前置后立即启动 P6、P7、P9；P6 只依赖 P4/P1/P2，无需等 P3/P5；P7 等 P5，P9 等 P3/P5。模块分支均从包含直接前置任务的集成提交创建。
- 批次 E：P10 独占集成文件，将所有模块接入正常入口。P11 在集成点进行全量回归。若 P10 需要修改一个模块的 API，记录理由，优先由原 owner 补充。

如任一任务需新增依赖或修改共享配置，开一个小变更由该文件 owner 先合并，禁止在多个 feature 分支生成不同 lockfile。

### 2.3 任务交付卡

下面的每张卡可直接分配给独立 Agent。每项先编写能证明风险的用例、运行确认基线或失败原因、实现对应公开 API、运行该任务用例及 renderer typecheck。新测试路径使用 `*.test.ts`，组件测试如使用 `*.test.tsx`，由 P0 同步配置 Vitest 与 tsconfig。现有项目规则要求测试与实现相邻。

#### P0 基线及测试设施

- [ ] 保存基线命令与结果（含仓库版本、Node、pnpm）。已有 606 通过 / 6 跳过须在新分支复跑。
- [ ] 修正 desktop.ts 非 dev preload 路径，对照 scripts/package-macos.mjs 验证构建目录及 .app 均含 desktop-preload.cjs。两种生产启动均通过 IPC 读取 /tasks，并回归 dev 入口。此项通过后交给 P1。
- [ ] 在 isolated-validation.ts 将 attach 输出改为持续排空、限量保留，详见技术方案。测 stdout、stderr 各超过 64 KiB、跨块 ready marker、非零退出及取消，检查报告有界且容器已清理。真实 Docker 高输出检查需完成并得到真实退出码。
- [ ] 在 verify-task.ts 区分取消、执行器异常和普通检查失败，向调用方传递取消或可诊断的失败。取消后仅结算仍匹配的 running attempt，不写正常报告或通过记录；覆盖新候选、新 attempt 和同候选并发审阅均不被覆盖。P11 复跑真实 Docker 场景。
- [ ] P0 移除 main.ts 在 stdout 输出含 bootstrapToken 的 URL；测试输出保留登录文件路径，现有受限权限的登录文件仍可完成一次性会话交换。SQLite 外键归后续后端兼容性任务：当前 Node 26.12.1 的 openHostState 新建内存库实测 foreign_keys=1，foreign_key_check 返回空集；在实际打开/迁移的旧库连接检查 PRAGMA foreign_keys 和 foreign_key_check 后再决定是否显式设置。
- [ ] P0 一次性安装并锁定测试依赖、zustand、@tanstack/react-query、eslint-plugin-react-hooks。将 tsconfig.web.json 的 include 扩至 web/**/*.ts 与 web/**/*.tsx，根 pnpm typecheck 串联 typecheck:web；renderer ESLint 启用 rules-of-hooks 与 exhaustive-deps，记录并处理既有违例。用临时未导入的错误 TS 文件和违规 Hook 确认两个根命令能发现问题，删除探针再跑绿。
- [ ] 增加客户端受控测试环境：Vitest Node 为默认；DOM 用例单独启用合适的 DOM/test-library 环境，浏览器端到端用例不混入默认离线测试。先验证 React 19 受控表单、键盘交互和 JS DOM mock 可以执行。
- [ ] 设计可复用 FakeHostClient（在 P2 完成后由 P2 owner 接好类型）：支持控制请求完成顺序、拒绝、Host 重启、活动快照。避免真实模型和网络。
- [ ] 列出旧工作台关键场景并运行基线冒烟：项目创建、任务并行、失败手动重试、逐块审阅、验证失败和返工、目录/Git 分支交付、取消、文件预览。
- [ ] 验收：现有测试不退化；测试发现并执行 TSX；检查 `pnpm --filter @ts-code-agent/agent-host typecheck:web`，记录尚未验证的真实环境。

#### P1 UI 底座及技术验证

**拥有**：app package.json、pnpm-lock.yaml、Vite/tsconfig web aliases、components.json、web/components/ui/**、web/components/ai-elements/**、web/styles/globals.css、web/lib/utils.ts；测试依赖若 P0 已写入须保留。

- [ ] 初始化 shadcn + Tailwind 4（Vite 插件、别名、主题 tokens）；只安装后续明确使用的组件。核对 lockfile、许可证和来源。
- [ ] 只追加 Tailwind 4、shadcn/AI Elements 所需依赖和图标，沿用 P0 冻结的测试与状态管理版本。
- [ ] 生产 CSP POC：Dialog（焦点恢复、Esc、Portal）、Select（键盘选择）、Tabs（方向键和关闭临近项）、Message Scroller（自动跟随及手动暂停）、Trace/Code Block（流式内容）及文件树组合；验证 shadcn preset 与当前 Electron CSP。不能因组件兼容问题禁用现有 CSP 或加入 unsafe-inline/unsafe-eval。若有必要的 CSP 修订，先提供具体机制及测试证据给集成负责人。
- [ ] 在生产 Web 与 Electron 记录实际 CSP 违规和功能结果；三种 variant 的浮层或 Resizable 均不通过时执行原生 dialog/select + 外部 CSS 布局预案，并复测键盘、焦点、面板尺寸切换。
- [ ] 基础组件保留 shadcn 原生公开 props；业务组件封装 Agent-specific 行为。AI Elements 采用 shadcn 当前 registry 与官方 pattern，按功能引入。禁止引入 Next.js，也不因示例使用 AI SDK useChat 就替换现有 Agent Runtime。
- [ ] 验收：生产 build、美观主题样例、键盘交互及两端 CSP 无相关错误。输出组件清单、版本与选定 preset、必要的业务组合 API。

#### P2 公共协议、HostClient、Query

**拥有**：src/ui-contract.ts、web/api/**、现有错误返回点与旧状态定义的兼容导出、TS preload 和 renderer 全局桥接类型声明。P2 对 main.tsx 仅移走重复的 window 类型；P3 后续接手 task-host.ts。

- [ ] 按[技术方案的共享契约](client-refactor-design.md)生成 DTO/schema 与公开 HostClient。测：错误结构、非 JSON、200 无候选回复、201 候选、409、422 输入 token、text/plain 历史 diff、请求体字段和长度上限。
- [ ] 冻结 HostErrorCode、IntentStatus、ActivityStatus、VERIFY_CHECK、AgentDesktop 和 ActivityTransport，按技术方案测试旧路径 re-export、实际 CJS preload 的请求/响应、错误码序列化和两种活动适配器的幂等清理。
- [ ] 将 Web 一次性 session exchange、HTTP 请求与 Desktop IPC 封装到 transport；初始化失败不永久缓存拒绝，能在后续重试恢复。两端 HTTP/IPC 错误转成统一、具名错误类型。
- [ ] Query key 工厂、QueryClient 与 task cache 的版本合并入口；FakeHostClient 与实际类型一致。
- [ ] 所有 task detail 写入使用技术方案规定的 epoch 过滤及 (revision, readSeq) 比较；同 revision 的 published、conflict、withdrawn 各自先到、旧 pending 晚到均不能倒退，并覆盖 Host 重启后较低 revision 可重新建立基线。
- [ ] 测：旧 revision 无法覆盖新 revision；同 revision 请求乱序；不同 taskId 数据不混用；Desktop 已取消读响应不写 cache；读取可重试但 mutation 不自动重试。
- [ ] 验收：公共 API 通过 typecheck，合同测试覆盖两端适配，输出 API 导出清单。P1、P2 合并后作为业务并行开发基线。

#### P3 Host 交付就绪

**拥有**：src/task-host.ts、src/delivery-readiness.ts、对应 Host 测试；复用 packages/code-agent 中原 evaluateDelivery。

- [ ] 实现 `describeDeliveryReadiness(task, verifier, intent): DeliveryReadiness`（具体参数类型从现有 task state / IntentStatus 公开接口推导）。
- [ ] GET /api/tasks/:id 返回与 snapshot 同一请求的 readiness，包含完整审阅计数和与当前候选匹配的必需检查计数。策略变更、冲突、目录部分写入、pending、published 必须可区分。
- [ ] 原审批事务与恢复逻辑继续使用 evaluateDelivery、revision、requestId，写入条件不由前端传参控制。
- [ ] 测：未审阅、未配置验证、旧候选证据、策略变化、验证运行中、已发布、待恢复、冲突、部分写入；正常审批可写入；UI-ready 后候选发生变化时 Host 拒绝。
- [ ] 验收：既有 Host/Docker/Git/目录交付测试及新 readiness 测试通过。

#### P4 客户端状态 Store

**拥有**：web/stores/**。输出[技术方案](client-refactor-design.md)约定的 navigation、conversation、model preference stores，使用 zustand/vanilla 构建工厂让测试可隔离实例，React 侧使用 selector 订阅。

- [ ] 状态中以判别联合维护当前 scope；同项目各个草稿独立；任务选择与项目选择原子切换。
- [ ] 按 scope/requestId 管理发送、失败、完成状态；失败保留输入，重试使用当前编辑内容和当前模型。
- [ ] 测：A/B 并行、A 完成时仍停留 B、非当前 requestId 的失败不擦除新输入、草稿提升为持久任务、取消后允许再次提交、模型列表变化后保持合法偏好。
- [ ] 验收：纯 Store tests，不访问模型/网络；无 Host task detail 副本，不暴露可任意覆盖全局状态的业务通用 setter。

#### P5 Activity 与连接恢复

**拥有**：web/features/activity/**。依赖 HostClient、Query cache、Transport，提供 ActivityProvider/useActivityStatus/useActiveRun(requestId)/ActivityPanel 等模块入口。

- [ ] 使用 P2 冻结的 ActivityTransport.subscribe；活动序号用于发现缺口，P5 和 P9 均通过 P2 task-cache 接纳详情回读。
- [ ] 管理 Desktop 轮询和 Web SSE 订阅生命周期，统一处理 hostId、seq、连接状态、断线、事件缺口、Host 重启。
- [ ] 重连和运行结束时更新 overview、projects（需要时）与相关 task queries；读取完整 canStart/canVerify、workspace 能力；过期代际回调无效。
- [ ] 保留显式停止操作，禁止客户端页面切换或关闭浏览器时自动取消 Host run。
- [ ] 测：SSE 重复/乱序、事件缺失、切换 Host、旧连接迟到、连续断线恢复、轮询停止清理、新旧 requestId 关联；运行中页面可继续读草稿。
- [ ] 验收：activity 模块与 Fake transport 独立挂载；桌面与 Web 同样获得完整连接状态。

#### P6 项目与任务导航

**拥有**：web/features/projects/**、web/features/tasks/**。使用新 Store、HostClient、Query 和 UI primitives。公开 ProjectSidebar（项目、历史任务、独立草稿）、ProjectDialog、项目/任务相关查询 hooks。

- [ ] 迁移当前 ProjectDialog 和导航：Desktop 系统文件夹选择器与 Web 受授权目录浏览、校验、项目创建和查询更新。
- [ ] 保留创建项目和草稿、本地任务列表、项目内执行、未提交草稿进度标记、工作目录不可访问提示。
- [ ] 测：两个项目各创建草稿，切换无串数据；Desktop 取消选择不写项目；Web 受授权目录限制；项目创建失败保留输入；切换到慢请求任务无串数据。
- [ ] 验收：独立 feature harness 渲染，导航调用明确的 Store action，不直接访问 main/App。

#### P7 会话与模型

**拥有**：web/features/conversation/**、web/features/models/**。公开 ConversationPanel、PromptComposer、ModelSelector、useTaskCommands；在 UI 底座基础上使用 AI Elements。

- [ ] 迁移 create/revise 背后的命令封装；使用 P4 scoped request 锁和 P2 DTO；保持 200 纯回复、201 候选的处理差异。候选创建成功只提升对应草稿，返工后更新对应的 task query。
- [ ] 保持请求体限制、上轮回复上下文限长；stream 渲染从 P5 request selector 读取，保留输入 token 与运行活动、停止和编辑后重试。
- [ ] Message/Prompt Input/Message Scroller：保留当前输入快捷键（Cmd/Ctrl+Enter）、IME 组合输入、手动滚动后停止追随、返回底部按钮、对话导航。
- [ ] ConversationMap 分开处理内容变更与纯滚动。内容/布局变化时更新索引；滚动只使用缓存位置，活动项变化时更新指示。连续滚动的长对话测试统计索引构建、innerText 读取和列表渲染次数，断言纯滚动无全量扫描与整表重建；追加流内容后导航仍定位正确。
- [ ] 模型目录使用 Query，合法选中模型由 Store 保存，缺失模型与读取失败明确区分。
- [ ] 测：任意顺序的并行请求、只答复不生成候选、失败重试、更换模型、停止、切换 scope 仍持续收到恰当流内容、候选替换使旧证据失效。
- [ ] 验收：Mock Host 组件流程可独立执行；不得导入 SDK useChat 来持有另一份会话。

#### P8 文件浏览与差异面板

**拥有**：web/features/explorer/**。迁移原 file-review-panel、workspace-tree、file-preview 及相关局部 CSS；旧文件，由 P10 删除。公开 ExplorerPanel，最小输入为 workspace、projectId、taskId、candidateId、selectedFile/onSelect、reviewSlot。

- [ ] 文件浏览与候选变更分别由 Query cache 查询；候选文件缓存 key 必含 candidateId；预览 key 必含根目录与路径。
- [ ] 使用 AI Elements File Tree 组合并保留目录过滤、展开、变更标签与未修改文件预览。可关闭标签需保留现有键盘导航、关闭行为及焦点恢复。
- [ ] WorkspaceTree 单击刷新按 query key 去重；分别在目录/候选、打开预览/未打开预览下记录调用，每个需刷新的资源只请求一次，变更树本地投影不发额外请求。selected 尚未加入 tabs 或已关闭时，面板只引用实际存在的 tab id；无关联 tab 时省略 aria-labelledby 并提供明确名称。测试禁止悬空 ID（含 -1）。
- [ ] 保留现有代码高亮、Markdown 安全与二进制/截断状态、diff 定位到 hunk；不能让 overlay、Tab 切换与滚动影响审阅记录。
- [ ] 测：慢响应、切换项目/候选、同名路径、关闭活动 tab、刷新目录失败、二进制/大文件、未授权路径。
- [ ] 验收：独立 ExplorerPanel fixture 能查看多文件、切换目录/候选无串数据。

#### P9 审阅、验证及交付

**拥有**：web/features/review/**。公开 ReviewPanel（taskId、selectedFile?、onLocateReviewItem），所有动作通过 HostClient/Query。

- [ ] 以 P3 readiness 为准渲染审阅计数+必需检查、禁用原因；客户端仅附加连接、提交中的状态。显示完整 reviewed/required、检查未配置、旧策略变化、冲突路径等。
- [ ] 逐块审阅、历史候选只读 Diff、隔离验证证据、失败输出、两种工作区目标、明确二次确认、恢复/撤回 pending；写入开始后撤回不可用。
- [ ] 所有动作携带最新 taskId/revision；approve requestId 在一次请求及必要的显式幂等重试中保持；mutation 默认 retry: false；错误后重新查询 Host。
- [ ] 演示贯通：可审阅 → 缺审阅/验证禁用且解释清楚 → 全部通过 → 确认 → 写入结果。失败继续使用当前候选，用户可返工。
- [ ] 测：未配置验证、旧证据、版本冲突、Host 拒绝、重复批准、待交付恢复/撤回、部分写入不可撤回、断线恢复、历史候选不能审批。验证失败、验证通过、目录冲突均有明确提示。
- [ ] 验收：Mock Host 组件测试通过；真实 Host readiness 联合测试通过。

#### P10 工作台组装

**拥有**：web/main.tsx、web/app/**、已迁移 legacy 文件清理，以及各模块入口组合。使用 P1 公共主题，在 app/AppProviders.tsx 装配各 Provider，统一连接、导航、WorkBench 布局和各 feature slots。

- [ ] 集成新模块至正常 Desktop/Web renderer 入口。main.tsx 仅挂载 Providers 与 App；App 布局不重新实现 feature 业务；使用 shadcn Sidebar/Resizable 或经 P1 验证的对应组件。
- [ ] 移除旧 main 中重复接口、useState、useEffect、门控判断及已迁移组件和样式；全局样式只包含 tokens、基础样式与工作台布局公共部分。
- [ ] 检查实际导入图、CSS 作用域、生产 bundle，不残留 legacy App、巨型 controller 或重复状态。桌面主进程/Host 不引用 renderer。
- [ ] 验收：正常入口使用新实现，无外部 model/network 的 Mock Host 工作台冒烟，旧计划内全部行为可用。

#### P11 真实端到端验收与文档

**拥有**：tests/integration/** 新的客户端集成用例和 docs/agent-ui/technical-design.md、README 相关段落。

- [ ] Desktop 开发模式、生产构建和本机打包；Web 本地 HTTP/SSE；验证实际生产 CSP、选目录 IPC、session exchange。
- [ ] 在临时普通目录和已有提交的 Git 仓库分别使用真实 Ollama/Docker 跑通生成→逐块审阅→隔离验证失败→返工→验证通过→批准→写回；核对目录文件或任务分支提交。
- [ ] 两个并行任务运行、取消其中一个；切换界面和滚动；重启或断开 Host，恢复任务列表与交付状态。测试已存在的持久状态数据，不引入无必要数据库迁移。
- [ ] 全量检查，记录 Node/pnpm、Ollama/模型、Docker、验证策略、实际耗时与未验证限制。更新真实架构和启动说明。
- [ ] 验收：所有公共标准通过，失败或未执行项明确记录，禁止标记已经完成但未实际验证的功能。

## 三、多 Agent 开发规范

### 3.1 分支与文件所有权

1. 集成负责人管理 `codex/client-architecture-refactor`。所有 Agent 使用各自分支和独立 worktree，以包含直接依赖的集成提交为起点。禁止并行 Agent 共享一个可写工作树。
2. 任务分支建议 `codex/client-refactor-pNN-<topic>`。提交只包括其文件所有权内变更和相应测试；未经授权不提交、推送、开 PR。
3. 修改公共合同必须单独审查并由合同 owner 集成；下游及时更新基线，不在自己的模块兼容多个临时合同。
4. P0 独占根与 app 清单、lockfile 和检查配置；P0 合入后将 UI 依赖及别名配置交给 P1。P2 不改依赖。P10 独占正常入口与旧文件清理。
5. 若发现需要修改超出任务范围的代码，先向集成负责人提供文件、原因、方案及影响。集成负责人分配补充任务或明确文件所有权，避免私自扩大范围。
6. 每个任务交付前先检查 `git diff`、`git status`，确认没有误带其他 Agent 或个人修改。

### 3.2 代码规范

- TypeScript strict、ESM、公开接口导入；所有外部数据边界校验 unknown。
- 命令、事件、错误码、模式及状态以 enum/具名常量定义。禁止裸字符串分布在判断与赋值中。外部协议字符串集中于合同边界。
- 按功能拆分，不机械限制行数，不搬运巨型 App 到一个同等复杂的 Hook。组件负责展示与交互，具体命令、数据读写和生命周期放在所属业务模块。
- 保持可读、低复杂度；避免仅为未来扩展创建抽象。优先复用已存在 domain logic、组件和工具。
- Query data 是 Host 的客户端投影；任何领域事实以 Host 为准。审批决策、文件生成及权限必须在 Host 重新校验。
- React Effect 用于真实外部同步（订阅、定时、DOM 测量），避免通过 effect 复制派生状态。组件使用精确 selector，各个高频流不导致全局布局重渲染。
- 为业务动作显式传 taskId/candidateId/revision/requestId；延迟响应经 scope 与代际过滤。断线/取消/冲突/未配置分别反馈。
- 所有 UI 使用统一 tokens、原语和图标，键盘导航、ARIA label、IME composition、焦点恢复及空/加载/错误/禁用态纳入验收。
- 不将 shadcn registry 的生成大组件未经审查复制到项目；保留使用部分与许可证，并检查运行时依赖及 CSP。项目中的 Markdown 和外部内容按现有信任边界处理。
- 不把 Node-only 代码、环境密钥、Ollama 请求凭据传入 renderer，不弱化 IPC 权限、目录权限或 CSP。

### 3.3 测试与验收规范

单任务最少执行对应测试、客户端类型检查、涉及 Host 时根类型检查。集成门禁全部执行：

```bash
pnpm typecheck
pnpm --filter @ts-code-agent/agent-host typecheck:web
pnpm test
pnpm lint
pnpm format:check
pnpm build
pnpm --filter @ts-code-agent/agent-host build:web
```

UI POC/验收另执行实际 Desktop、Web 对应启动命令以及 macOS 打包（条件允许）。根 Vitest 默认离线，真实模型和 Docker 验证独立运行。失败必须报告实际命令、输出摘要及阻塞原因。

特别审查的故障面：Home/draft 与并行运行的跨 scope 串扰（P4/P7）；断线/Host 重启及旧 revision（P2/P5）；候选替换与旧验证（P3/P9）；不同项目同路径与旧请求（P8）；严格 CSP、焦点及输入方法（P1/P7/P11）；审批中断及目录部分写入（P3/P9/P11）。

### 3.4 Agent 接单和交付模板

每次只分派一项任务，提供本计划路径、任务 ID、基线 commit、当前 task worktree、直接前置任务的集成 commit 与共享合同版本。

```text
任务：Pxx <名称>
基线：<集成 commit / worktree>
依赖：Pxx(Passed at commit...), ...
范围：<任务卡文件所有权>
完成条件：<任务卡验收>
禁止修改：其他 owner 的文件、依赖或冻结合同
```

Agent 交付：

```text
任务 ID / 分支 / 基线 commit：
完成的功能与公开接口：
修改文件：
执行命令、结果、耗时：
实际演示或关键用例：
失败与未验证：
是否涉及共享合同/依赖：
需要集成负责人处理的事项：
```

集成负责人检查提交是否符合任务卡范围，先跑任务用例，合入直接依赖已齐备的集成分支，再跑相关邻接模块用例。任何合同或持久化语义回归必须阻断合并，退回 owner。全部任务合入后由独立的全局评审检查架构、并发和双端流程，再执行 P11。

## 四、完成判定

- [ ] P0–P11 全部验收完成，任务记录及测试证据可追踪。
- [ ] 正常入口 Desktop/Web 都使用新模块；旧 giant App 与重复实现已删除。
- [ ] 公开协议、Query 与 Store 职责明确，任务并行和恢复一致。
- [ ] 审批按钮呈现可理解的阻塞原因且保留 Host 权威交付机制。
- [ ] shadcn/ui + AI Elements 组件体系在严格 CSP 和既有 React 19/Vite 生产构建下通过双端实际验收。
- [ ] 终端/CLI 之前提供的正常功能及现存任务兼容。
- [ ] 更新技术设计，记录实际版本、执行命令、未验证事项及新增依赖理由。

这份计划仅提供开发任务与协作规范。截止编制时，集成任务分支尚未创建，仓库代码未开始修改。
