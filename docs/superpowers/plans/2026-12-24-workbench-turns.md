# 工作台轮次账本与双端交互实施计划

**保护当前工作树。** 基线为 `codex/client-architecture-refactor` 的 `14cc82d` 加本地修改。保留 `apps/agent-host/src/candidate-diagnostics.ts`、`packages/adapters/src/ollama/{mapper,provider,provider.test}.ts` 的协议诊断，以及所有文档改动和未跟踪文件，包括 `docs/learning/mcp-guide.md`。先记录 git status、diff 和未跟踪清单。优先在原工作树切任务分支。若用新 worktree，先核对基线，按路径复制所需修改和新文档并逐文件比对，原目录保留。禁止 reset、clean、覆盖式 checkout、自动 stash 或把用户修改混入提交。

**第一个可用版本**：用户在 Web 提问，刷新后能读到同一答案，再问一句时 Host 能取到上一轮。第一个完整版本再覆盖桌面推送、直写、审阅、恢复。设计与状态定义见[工作台技术设计](../../agent-ui/technical-design.md)。

沿用现有 Host SQLite、Core Runner、Code Agent、Zod、React、TanStack Query 和 Zustand。以下路径除注明外均相对 `apps/agent-host/`。在独立任务分支逐项执行，每项先用固定响应 Provider 或临时数据库写失败用例，再接正常入口跑通；勾选表示通过验收。

| 顺序           | 可独立验收的结果                         | 单人粗估 |
| -------------- | ---------------------------------------- | -------- |
| T0             | 冻结协议，解除请求和修订限制，拆分 Host  | 8–12 h   |
| T1 → T2 → T3   | 旧库迁移、Host 调度、Web 刷新后追问      | 26–38 h  |
| T4 → T4a → T4b | 工具关联、候选树搜索和分段读取、局部修改 | 26–40 h  |
| T5             | 证据、授权、轮级撤销、Diff 审阅数据      | 20–30 h  |
| T6             | 桌面命令和推送，T3 后可并行              | 8–12 h   |
| T7             | 双端三栏、引用、内联审阅和验收           | 18–28 h  |

合计 **106–160 h**，T3 首次演示累计 **34–50 h**。这是学习路线原验收日后的新增估算，包含协议和工具扩展。T5 遇到直写恢复缺口时重新估算。T4a、T4b 在 T4 后依次交付，T5 依赖 T4b，T7 汇合 T5 和 T6。

审查基线为 Node.js 26.12.1、pnpm 10.34.7。已在现有工作树分别运行 Host 请求、活动、文件审阅、直写交付、模式锁定、验证、HostClient 及两个会话 UI 测试文件，共 9 个文件、33 项通过。这是改版前的回归参照。

## 执行记录

当前分支 `codex/workbench-turns`。执行中出现提交 `ec92ed8`，复用其中的协议、测试和输入限制。连续会话的本地实现已有 task_turns，迁移以该表为源，保留原有问答和旧任务输入。账本 schema 放在 `src/conversations/ledger-schema.ts`，由 Host 获得所有权后在 TaskStateStore 连接上执行。旧任务入口继续走 task-service，新会话也调用该服务。新 Web 会话通过 `/?conversation=new` 打开，首版使用默认工作区和审阅隔离。

- T0–T1 已接入协议、任务服务、迁移、游标、回放和中断恢复。迁移测试覆盖回滚重试与重复升级。待补全旧库样本和草稿迁移验证。
- T2–T3 已接入问答、候选关联、修订、取消和 SSE。Chrome 生产构建使用固定响应 Runner 验证 A → 刷新 → B，实收历史为「回答 A」，引用为 README.md。待补并发取消、配置变化、慢消费者与多页历史浏览。
- T4–T4b 已接入工具标识、流式记录、候选树搜索、分段读、局部替换和引用。真实 Git 夹具覆盖第 90 个文件、55 KiB、两处替换、CRLF、权限和未提交编辑。待补预算、截断和异常分支验收。
- T5–T7 已接入桌面会话读写路由白名单。证据卡、操作协议、直写轮级撤销、桌面推送、主界面切换及三栏审阅仍待实施。
- 本轮验证 Node 26.12.1、pnpm 10.34.7，typecheck、生产 Web 构建、全量测试 697 通过 / 6 跳过。未完成的检查项保留复选框。

### T0 · 冻结契约，清理现有入口限制

- [ ] 按[协议 v1](../../agent-ui/conversation-contract.md) 在 `src/conversations/contract.ts` 定义严格 schema、枚举与类型，`src/ui-contract.ts` 统一导出。新增 `src/conversations/contract.test.ts`，逐项验证所有请求、响应、事件和非法组合。冻结相同的回放夹具供 Host、Web 和 IPC 使用。协议变更先修文档与夹具再改消费者。
- [ ] `src/workspace-contract.ts` 定义 HOST_REQUEST_BODY_LIMIT = 32 \* 1024。Web HostClient、local-http、Host parseBody、desktop.ts 和 desktop-host-process.ts 共用。子进程用 UTF-8 字节校验，非法请求显式返回错误，避免 pending 永久等待。统一 goal、feedback、turn.text 和 task-state.ts 的 taskInput 校验，覆盖旧库回读及长诊断。同步处理 generate-task-candidate.ts 的 goal.length > 4096 判断。Code Agent 公开导出候选目标的 UTF-8 字节限额，Host 在装配时复用；HTTP/IPC 的整包限额仍由 workspace-contract.ts 提供。把超过 4,096 字符的中文输入送到真实 configuredTaskRunner 路径，用固定 Provider 核对收到的原文，另测上下文不足时的预算错误。保留 argv 和路径独立上限。
- [ ] 删除 task-host.ts 的 MAX_REVISIONS_PER_TASK 和基于 feedback.length 的判断。保留 revision 并发保护，修复次数按轮持久计数。旧错误码仅兼容读取。避免每次修订扫描全部历史，列表分页，旧详情保留兼容语义。
- [ ] 把生成、修订、验证、直写和审批处理移至 `src/task-service.ts`，共享原有锁、活动对象及 shutdown。task-host.ts 只装配依赖、匹配路由、转发并映射 HTTP 响应。T0 固定路由表，T2 新增 `src/conversations/conversation-routes.ts` 负责协议解析并调用 service。先保持原路由回归通过。
- [ ] 扩展 task-host、task-state、host-client 和 IPC 边界测试。验证 32,768 字节整包通过、32,769 拒绝，中文与转义字符按编码后校验。超过 2,048 字符的输入重启后可读。连续 5 次用户修订成功，旧 revision 返回 409，自动修复最多 3 次。运行 `pnpm exec vitest run contract task-host task-state host-client desktop direct-mode-ui`。

### T1 · 用真实旧库迁移并验证可重放的读模型

- [ ] 复用 T0 契约，在 `src/host-state-db.ts` 建协议中的五张主表和请求回执表、外键、唯一索引与版本标记。新增 `src/conversations/conversation-ledger.ts`，提供 `append(tx, event)`、`snapshot(id, beforeTurn?)`、`readAfter(id, seq, limit)`，分别完成更新投影、同事务分页快照和顺序查询。同会话的 seq 分配与插入共用事务。
- [ ] 老库迁移用稳定键 taskId/revision，串行创建会话、任务关联和只读历史轮。保留缺输入、无项目、旧候选、多次修订、pending intent、checkpoint 的任务；历史查看与对原任务的新操作分开。迁移只在 Host 获取数据库所有权后执行一次，失败回滚；已有 `openHostState` 多连接初始化不得重复回填。
- [ ] 新增 `src/conversations/conversation-ledger.test.ts`。旧库升级两次记录数一致；人为中断再开库可完成；两会话交错写入各自 seq 连续；事务抛错后投影和事件都不变；重放所得状态等于直接读快照。运行 `pnpm exec vitest run apps/agent-host/src/conversations/conversation-ledger.test.ts`。

### T2 · 提交即有 turnId；Host 从历史组织输入

- [ ] 在 `src/conversations/conversation-service.ts` 调用 task-service，新增会话查询、建会话、提交和停止入口（`POST /conversations/:id/turns/:turnId/cancel`）；运行 Promise 加入 Host 的 inFlight/shutdown 管理。接收时事务写入用户项、轮及请求摘要，再回 202。重复网络提交返回同一轮，真正的再次提问新建请求键。按首发模式和配置版本冻结会话，旧入口沿用项目默认。相同会话并发返回 409 和活动轮 ID，不同会话可并行。
- [ ] 在 `src/run-task.ts`、`packages/code-agent/src/candidate/generate-task-candidate.ts` 传入有界历史；旧 `context` 输入留给兼容入口。将纯问答的 `CandidateProposalMissing.reply` 和候选成功映射为明确的轮结果。存在 groundedReply 时保留生成器选定的文本；保留两次 Runner 的标识。当前回复经过 8,192 码元裁切，改为统一可见文本限额并标记截断。正常结束、错误、取消最后各产生一次终态。
- [ ] 老 `POST /tasks` 与 revise 保留 200/201/错误响应及调用参数，内部委托同一轮次服务并等待结果；用 task→conversation 映射处理旧客户端后续写入。旧项目设置、任务详情、审批和直接命令继续从领域 store 读取。项目被换根时拒绝旧会话写入。同事务完成任务注册、执行模式冻结、幂等绑定和账本关联，替换现有先 register 再检查项目配置的窗口。
- [ ] 扩展 `src/task-host.test.ts`。纯问答重启读取、第三轮模型收到前两轮、超预算整轮裁剪、重复发送/载荷冲突、取消先于 runId 暴露、切项目与并发、注册时配置变化回滚均有独立断言。运行 `pnpm exec vitest run apps/agent-host/src/task-host.test.ts apps/agent-host/src/direct-mode-m1.test.ts`。

### T3 · 用一个 Web 页面走通刷新、续传、追问

- [ ] `src/conversations/conversation-stream.ts` 实现 subscribe(conversationId, cursor, listener) 与列表通知，`src/local-http.ts` 接入会话流和轻量列表通知。定义 `GET /api/conversations/:id/events?afterSeq=N&streamId=S`，校验所属会话与游标；高水位来自快照同一读事务。先注册唤醒回调再读库，按页排空。首版每次至多 100 个事件、每个快照页至多 20 轮；已完成轮的文本增量可在投影完整后按会话统一水位裁剪，仍支持从投影分页读取全文至展示限额。原 SSE 的连接数、cookie、心跳、慢读者上限继续生效。裁剪/重置返回显式 resync 消息。
- [ ] 在 `web/api/{host-client,query-keys}.ts`、`web/api/transports/{transport,web}.ts` 暴露 list/get/start/subscribe/cancel。给会话查询缓存增加纯 reducer，按 streamId/seq 去重；事件应用与更新游标同一步。历史按 turnId 分页，迟到快照不得覆盖更新的投影。Zustand 只持有草稿、阅读位置和选中项。新 Web 会话先接 `ConversationPanel` 和 composer，旧页面在切换前可用。
- [ ] 新增 `src/conversations/conversation-stream.test.ts` 与 reducer 用例，覆盖快照读完到订阅之间刚好提交、重复事件、断线漏尾段、慢读者、提交后通知前进程退出。跑 `pnpm exec vitest run conversation-stream host-client conversation.test`。在浏览器输入 A，刷新，再输入引用 A 的 B；核对显示、Fake Provider 实收消息和数据库三者一致。

### T4 · 呈现真正发生的工具与模型步骤

- [ ] 在 Core 的 `packages/core/src/agent/runner.ts` 和 `packages/core/src/tools/definition.ts` 向工具执行上下文传可选的 runId/toolCallId。修改 `packages/core/src/tools/executor.ts`，调用 tool.invoke 时传 { ...context, signal: controller.signal }。executor.test.ts 验证 ID 保留且超时和取消仍由内部信号控制，runner 测试覆盖并行同名工具。Code Agent 在经校验的 list、read、readBatch、propose 入口仅提取相对路径和数量；由 Host 的 `src/run-task.ts` 按相同调用 ID 合并 Core 开始/结束、耗时与错误。未知工具仍可按名称显示，拒绝参数的调用可无路径。
- [ ] 同一模型段以 runId/step 标识。TEXT_DELTA 按 80 ms 或 4 KiB 合批，换步、异常、取消及关闭前刷尾；流式与非流式以最终公开文本校准，同一回答只显示一次。每次模型返回的 usage 单独结算，缺失标未知。会话事件无法持久化时停止后续副作用并进入恢复；磁盘中只保证已提交段。
- [ ] 在 `packages/code-agent/src/candidate/` 的生成测试和 Host 轮次测试安排相同工具连续/批量读取、失败后重试、两次 Runner、有/无文本增量、超过文本上限。比较同次执行在线与重放的 itemId、文本、顺序、终态；检查不含读取的文件正文、提案内容或内部提示。运行 `pnpm exec vitest run generate-task-candidate conversation-ledger task-host`。

### T4a · 从候选树定位代码

- [ ] 在 `packages/code-agent/src/tools/search-code.ts` 提取共用 KMP 匹配器，保留原工作区工具。新增 `packages/code-agent/src/candidate/baseline-tools.ts`，按设计实现 search_baseline_code 和分段 read_baseline_file，注册到 CandidateTool、权限列表及模型指令。使用 sourceTree 的 blob 清单，按查询、树和偏移校验游标，按剩余预算限制返回值。传递取消信号和 T4 的调用标识。
- [ ] 新增 baseline-tools.test.ts。构造 100 个文件、目标排第 90、目标文件 55 KiB、工作区与候选有不同内容。搜索只命中候选，按行定位并续读。覆盖中文、CRLF、长单行、二进制、超限、取消及游标跨树失效。运行 `pnpm exec vitest run search-code baseline-tools generate-task-candidate`。

### T4b · 让模型只提交局部修改

- [ ] 在 `packages/code-agent/src/candidate/` 新增 patch-baseline-file.ts。按设计校验 expectedBlob 和唯一匹配，先验证全部区间，再倒序替换。接入 generate-task-candidate.ts 的统一提案集合、权限、失败处理和 sealCandidate。模型输出 length 时停止封存。保留原提案和批读。
- [ ] 在 `src/run-task.ts` 和候选生成器传递 references。Host 解析实际 sourceTree 后验证路径和预算，已选文件优先于历史。接入协议的路径建议查询，过期引用返回明确错误。
- [ ] 扩展生成与 Host 测试。用 Fake Provider 搜索、读取、替换 55 KiB 文件中的两处，断言其余字节及权限一致。重复匹配、重叠、同路径混用、过期 blob、越界引用、截断输出均拒绝产生错误候选。运行 `pnpm exec vitest run patch-baseline-file generate-task-candidate seal-candidate task-host`。

### T5 · 将直写、审阅及后续动作绑定到当时的证据

- [ ] 修改 `src/{task-state,task-service,direct-delivery,direct-verify,approve-task-delivery,file-review}.ts`。业务更新与证据摘要走同一连接事务；跨库连接或文件系统边界使用持久 operationId 对账补记一次。直写按 checkpoint 前后树展示本轮，审阅标明本轮增量和用于批准的完整候选 Diff；按绑定版本查询历史工件。验证按 attempt 保有历史结果，避免下一次保存覆盖旧卡。新开、追问、修订、Undo 后新任务均由 Host 裁定。
- [ ] 在 `src/conversations/conversation-actions.ts` 实现命令入口 `POST /conversations/:id/turns/:turnId/actions` 接收操作 ID、源条目、期望版本和所需证据 ID。授权续原轮，核对 challenge/策略并原子消费；重启前已消费的授权不能再次执行。Undo/重验/批准在新操作轮记录结果。原直接命令、审批和恢复入口也调用相同校验，保留已有 hunk、revision、verification 和 deliveryReadiness 规则。
- [ ] 将首次落盘与同轮自动修复组成一个 Undo 单元。根锁内按涉及路径复核栈顶，保留首次前像与最后实写版本；外部编辑冲突返回路径，部分写入可对账。启动时先处理现有 intent 与检查点；当前 `reconcilePendingDirectCheckpoints` 主要读取 applied 标记，补充对文件、备份和前后像的核对后才向新时间线报告已写入。历史无证据的状态明确标为未知。
- [ ] 扩展 `src/{direct-delivery,direct-verify,delivery-service}.test.ts` 及历史 Diff 用例。生成→失败→自动修复→一次 Undo 应还原初始文件；另一会话先写、手工编辑、授权重复、拒绝及过期、写后记账前崩溃、旧卡指向新候选等情形分别核对文件、执行次数、卡片状态。运行 `pnpm exec vitest run direct-delivery direct-verify delivery-service file-review`。

- [ ] 扩展 file-review.ts 和 ui-contract.ts 的候选文件响应，返回 patchDigest 和 reviewDetails 的 id、path、line、header。沿用 review-items.ts 的零基行号，校验完整补丁摘要。审阅更新会增加 revision，按 candidateId 保留定位，每次操作读取当前 revision；禁止按路径前缀猜测 ID。现有 review 路由按 item 和 revision 翻转状态。每次勾选禁用该项直到返回；若响应丢失，先重读候选和已审集合，目标状态已达成即结束，避免重试把它再翻回去。旧文件级记录按原 ID 放在文件头。历史 Diff 按 candidateId 查询，超过 20 个版本也能从卡片直达。

### T6 · 用桌面推送替换工作台活动轮询

- [ ] 在 desktop.ts 的 ipcMain.handle 白名单逐项加入协议表中的 GET 列表、详情、分页和 POST 路径建议、建会话、turns、actions、cancel。严格校验 UUID、查询参数、方法与请求体，禁止通配路径。测试错误方法、额外段、编码绕过、非法参数、子 frame 及超限。推送只走专用通道。
- [ ] 在 `src/{desktop-host-process,desktop-host-client,desktop}.ts` 增加订阅、事件批次、退订和断开消息，与已有按 id 返回的命令结果分派。主进程生成订阅 ID 并绑定 webContents、frame 与页面；拒绝错误来源或已销毁窗口。新增窄接口 `observeConversation(conversationId, cursor, listener)` 和列表通知，同时更新 `src/preload/index.ts` 与实际打包的 `src/desktop-preload.cjs`。
- [ ] 在 `web/api/transports/desktop.ts` 接入与 Web 相同的 reducer。进程退出显示离线，主进程等原子进程退出并释放数据库所有权后尝试重启一次，失败则给出手动重连。恢复 Host 后重新握手、读列表并从最后确认游标继续；旧订阅迟到包丢弃。IPC 批次设有界窗口，用已应用游标确认，超过容量时断开慢消费者。去除新工作台的定时 /activity 请求；调试输出只包含订阅、数量和耗时。
- [ ] 双端喂同一组回放夹具，比较最终投影。用真实打包 preload 验证主 frame 订阅、重载无重复监听、关窗退订、后台会话完成、空闲零轮询和子进程中断后的恢复。运行 `pnpm exec vitest run host-client desktop-dev activity.test` 及新增 IPC 协议测试，再执行 T7 的打包检查。

### T7 · 交付用户真正使用的两个入口

- [ ] 组装 `web/app/{App,WorkbenchLayout}.tsx`、`web/features/projects/ProjectSidebar.tsx` 与 `web/features/{conversation,review,explorer}/`。项目 → 会话、单一详情面板、变更定位、流式跟随、键盘、停止、确认焦点均走同一时间线。保留后台多会话状态和草稿，切走不取消。首次加载、等待授权、失败、过期卡、断线、空项目各有明确动作。
- [ ] 新增 `web/features/inspector/Inspector.tsx`，复用 ExplorerPanel、ReviewPanel 的文件、Diff 与验证视图，统一三页签。按设计断点测试 1440、1024、760 px，最多三栏。ConversationMap 从 w-44 改为 16 px 悬浮轨，保留键盘和定位。Diff 头部按全局行号渲染勾选，验证同文件两块独立勾选、无 hunk 文件、旧卡只读、另一窗口修订冲突及焦点返回。
- [ ] PromptComposer 首发选择模式，@ 输入弹出路径列表，方向键选择、Enter 确认、Esc 关闭，中文输入法组合期间禁止误提交。引用独立于文本保存，支持删除、去重、切换会话和失败重试。测试两会话不同模式、默认工作区拒绝直写、切换项目后引用失效。
- [ ] 功能验收后调整 `web/styles/globals.css` 和消息组件，采用中性背景、深色正文、清晰边界，状态色用于异常与执行反馈。正文对比度至少 4.5:1，键盘焦点可见。生产环境验证 style-src 'self'、无内联 style 和 CSP 违规。
- [ ] 把旧的候选占位回复、客户端 context 拼装及全量活动观察从两个默认入口移除。兼容期保留旧任务路由、数据库表及历史 Diff；新库需备份后升级，遇失败回退 UI 入口，已写入的新会话数据保留。重启后按 Host 权限恢复按钮。
- [ ] 两端实际走三条脚本：① 只读问答 → 刷新 → 追问；② 单文件游戏 → 定位 Diff → 看到静态检查的范围 → Undo → 同会话换任务；③ 审阅候选 → 验证失败 → 修订 → 新证据 → 批准交付。每条在执行中断连一次，核对重连结果；检查旧候选只读、Docker 与本机验证来源、窄窗及键盘返回。默认离线回归使用 Fake Provider，真实 Ollama、Docker、Seatbelt 与打包 Electron 分项记录版本及结果。
- [ ] 在同一候选运行 `pnpm typecheck`、`pnpm test`、`pnpm lint`、`pnpm format:check`、`pnpm build` 和 `pnpm agent-ui:package:macos`；从应用包启动复验。功能验收以 Host 证据、工作区实际内容、重连后时间线三者一致为准。
