# Workbench 交互润色与跨栏协作设计（两批渐进交付）

- 日期：2026-12-27
- 范围：`apps/agent-host/web`
- 分支：`codex/workbench-turns`

## 1. 背景与目标

`apps/agent-host/web` 已具备三栏工作台骨架（左侧项目与会话栏、中间对话流与工具时间线、右侧 Inspector 变更/文件/验证面板），以及严格的零内联样式 CSP 基线（通过离散宽度类与 `data-*` 属性驱动样式与动效）。

当前主要体验短板集中在两方面：

1. **状态感知与视觉连续性偏弱**：折叠区域采用条件卸载导致高度瞬变；模型运行、等待授权、断线重连等全局态势分散在局部徽章中；从对话区点击文件/变更跳转到右侧 Inspector 时缺少瞬时视觉锚点与双向呼应。
2. **高频审阅与引用效率有提升空间**（第二批）：Diff 尚按文件平铺渲染而非按 hunk 审阅；对话刻度地图尚未区分轮次语义；文件 `@引用` 仅支持键盘触发而无法拖拽投递。

### 目标

- 在不破坏既有零内联样式 CSP 基线、暗色主题变量与类型/枚举规范的前提下，分两批渐进提升工作台交互质感与跨栏协作效率。
- 第一批聚焦低风险、见效快的视觉与交互基座：**基础友好层**、**态势呼吸灯带**、**跨栏证据追光**。
- 第二批在第一批验证通过后承接：**Hunk 审阅流与充能槽**、**对话刻度地图 2.0**、**拖拽 `@引用` 磁吸仓**。

### 非目标与约束

- 不改动后端 HTTP / SSE 协议、CLI 或 `packages/*`。
- 不引入第三方动画库，全部过渡与动效由 Tailwind CSS 与 `globals.css` 纯 CSS + `data-*` 属性实现，零内联 `style` 属性。
- 不使用散落裸字符串表示状态、模式或语义；所有新增状态统一定义具名 TypeScript `enum`。
- 全局遵守 `@media (prefers-reduced-motion: reduce)`；折叠保留 DOM 时必须同步设置 `aria-hidden` 与 `inert`，防止焦点误入不可见区域。

## 2. 方案对比与决策

| 方案                 | 范围与节奏                                   | 权衡                                               |
| -------------------- | -------------------------------------------- | -------------------------------------------------- |
| **方案 A（已选定）** | 按两批渐进交付，仅覆盖 `apps/agent-host/web` | 每批可独立完成单测、类型检查与视觉验收，回归面可控 |
| 方案 B               | 一次性实现全部 6 项功能                      | 跨十余个组件并发修改，单测修复与视觉回归定位成本高 |

## 3. 第一批详细设计

### 3.1 基础友好层（平滑折叠与微交互）

1. **统一平滑折叠原语 `Collapsible`**
   - 位置：`apps/agent-host/web/components/ui/collapsible.tsx`（并通过 `components/ui/index.ts` 导出）。
   - 结构：
     - 外层容器：`grid` 布局，通过 `data-open="true" | "false"` 驱动 `grid-template-rows: 1fr` ↔ `0fr` 与 `opacity: 1` ↔ `0` 的 CSS 过渡（在 `globals.css` 定义 `.collapsible-panel` / `.collapsible-panel-inner`）。
     - 折叠态：外层容器设置 `aria-hidden={!open}`，并在 `open === false` 时通过 DOM 属性设置 `inert`（React 19 支持 `inert={!open}`，或兼容属性处理），确保 Tab 焦点不会进入折叠区域。
     - 内层容器：`min-h-0 overflow-hidden`。
   - 接入点：
     - `apps/agent-host/web/features/conversation/ToolTimeline.tsx`：单条工具详情（`SingleToolRow`）与折叠工具组列表（`ToolGroupRow`）。
     - `apps/agent-host/web/app/ConversationWorkbench.tsx`：左侧项目分组会话列表（`renderGroup`）。
     - `apps/agent-host/web/features/inspector/DiffViewer.tsx`：单文件 Diff 折叠区（`DiffFileSection`）。
   - 既有单测兼容性：
     - 改为保留 DOM 后，既有单测中依赖 `queryByText(...) === null` 断言“已折叠”的用例需更新为校验 `aria-expanded="false"` 与折叠容器的 `data-open="false"` / `aria-hidden="true"` / `inert`。

2. **全局动效降级与轻微交互**
   - 在 `apps/agent-host/web/styles/globals.css` 中：
     - 新增 `.collapsible-panel` 平滑展开/收起规则。
     - 新增 `@media (prefers-reduced-motion: reduce)` 规则，关闭折叠过渡、呼吸灯带、追光脉冲与音浪动画。
     - 在 `components/ui/button.tsx` 增加克制的按压反馈（`active:scale-[0.98]`，`motion-reduce:active:scale-100`）。

### 3.2 态势呼吸灯带（Ambient Status Ribbon）

1. **状态枚举定义**
   - 在 `apps/agent-host/web/app/workbench-ambient.ts`（或工作台共享模块）定义：
     ```ts
     export enum WorkbenchAmbientState {
       IDLE = 'idle',
       RUNNING = 'running',
       WAITING_AUTH = 'waiting_auth',
       RECONNECTING = 'reconnecting',
       ERROR = 'error',
     }
     ```
   - 提供纯函数 `deriveWorkbenchAmbientState(input)`，按明确优先级计算态势：
     1. `hasConnectionError`（`overview.isError || list.isError`）→ `ERROR`
     2. `hasActiveConversation && !streamConnected` → `RECONNECTING`
     3. `activeTurnStatus === TurnStatus.WAITING_AUTHORIZATION` → `WAITING_AUTH`
     4. `activeTurnStatus === TurnStatus.RUNNING` → `RUNNING`
     5. 其余 → `IDLE`

2. **组件与数据桥接**
   - `WebConversationPage.tsx` 新增可选回调 `onActiveTurnStatusChange?: (status: TurnStatus | null) => void`，当 `snapshot?.conversation.active?.status` 变化时通知 `ConversationWorkbench`（切换或关闭会话时复位为 `null`）。
   - `ConversationWorkbench.tsx` 在顶部 `<header>` 底部（设为 `relative`）渲染一条 `aria-hidden="true"`、`h-[2px]` 的灯带元素，通过 `data-ambient-state={ambientState}` 绑定样式。
   - `globals.css` 为 5 种状态定义零内联样式的纯 CSS 视觉效果：
     - `idle`：`opacity: 0`
     - `running`：`--color-accent` 水平流光扫描（`ambient-ribbon-flow`）
     - `waiting_auth`：`--color-warning` 慢速呼吸脉冲（`ambient-ribbon-pulse`）
     - `reconnecting`：`--color-warning` 低频闪烁
     - `error`：`--color-destructive` 静态常亮

### 3.3 跨栏证据追光（Cross-Pane Evidence Spotlight）

1. **Selection 扩展**
   - 在 `apps/agent-host/web/features/inspector/Inspector.tsx` 的 `Selection` 接口中新增可选字段 `spotlightToken?: string`。
   - 从 `TurnEvidence.tsx`（点击「查看变更」或单个文件行）或 `WebConversationPage.tsx`（点击用户消息的 `@path` 引用标签）触发 `openInspector` 时，自动附带新的 `spotlightToken`（如 `crypto.randomUUID()`）。

2. **右侧追光脉冲**
   - `Inspector.tsx` 监听 `selection.spotlightToken`：
     - 当 `tab === InspectorTab.DIFF` 且存在 `selection.path` 时，滚入对应文件锚点（`[data-diff-file-path]` 或 `[data-line]`），并记录 `spotlightPath`；在 `DiffViewer.tsx` 中给匹配文件头/区块附加 `data-spotlight="active"`。
     - 当 `tab === InspectorTab.FILES` 且存在 `selection.path` 时，给文件预览容器附加 `data-spotlight="active"`。
     - 1200ms 后自动清除追光状态（组件卸载或新 token 到来时清理前一个定时器），重复点击同一文件因 token 变化可再次触发。
   - `globals.css` 定义 `[data-spotlight='active']` 的柔和外发光 + 背景渐隐关键帧动画（`evidence-spotlight-flash`），同时兼容浅色与暗色主题。

3. **对话区双向呼应**
   - `WebConversationPage.tsx` 将当前 `inspectorSelection` 透传给 `TurnEvidence.tsx`（及用户消息 `@path` 标签）。
   - 当右侧 Inspector 正在检视某条证据（匹配 `itemId` / `path`）时，对话区对应卡片或文件行设置 `data-evidence-active="true"`，呈现柔和的左边框高亮与浅底色，帮助用户对照左右两栏。

## 4. 第二批承接边界（后续展开）

第二批将在第一批验收完成后单独制定实施计划，核心设计约束在此预留：

- **Hunk 审阅流与充能槽**：`DiffViewer.tsx` 将平铺行按 hunk 分组，已审阅 hunk 视觉柔化，支持 `J`/`K`/`Space` 键盘审阅；充能槽使用等宽分段 `flex-1` 元素实现，零内联 `width`。
- **对话刻度地图 2.0**：`WebConversationPage.tsx` 为轮次节点补充具名枚举 `data-turn-semantic`，`ConversationMap.tsx` 升级为语义光谱刻度。
- **拖拽 `@引用` 磁吸仓**：`ExplorerPanel.tsx` / `TurnEvidence.tsx` 支持拖拽文件路径到 Composer 磁吸投放区，释放即写入 `references`（沿用 8 文件上限与去重逻辑）。

## 5. 验证策略（第一批）

- 单元测试：覆盖 `deriveWorkbenchAmbientState`、`Collapsible` 的 `aria-hidden` / `inert` 行为、更新后的 `ToolTimeline` / `DiffViewer` / `ConversationWorkbench` 折叠断言、以及跨栏追光与激活态呼应。
- 全量校验：`pnpm typecheck`、`pnpm test`、`pnpm lint`、`pnpm format:check`。
