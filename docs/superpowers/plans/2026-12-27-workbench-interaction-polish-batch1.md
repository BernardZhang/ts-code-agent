# Workbench 交互润色（第一批）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在 `apps/agent-host/web` 落地第一批三项交互升级：基础友好层（CSS Grid `0fr → 1fr` 平滑折叠与 `prefers-reduced-motion` 降级）、顶部态势呼吸灯带、以及对话区与右侧 Inspector 的跨栏证据追光与激活呼应。

**Architecture:** 全部动效通过 Tailwind 类、`globals.css` 纯 CSS 关键帧与 `data-*` 属性驱动，严格保持零内联 `style` 属性的 CSP 基线。折叠区域统一抽象为 `Collapsible` UI 原语并用 `inert` + `aria-hidden` 隔离不可见焦点；全局态势状态与追光触发均使用具名 TypeScript 枚举与纯函数派生，确保单测可直接覆盖边界条件。

**Tech Stack:** React 19, TypeScript (strict, ESM), Tailwind CSS v4, Vitest, `@testing-library/react`, `@testing-library/user-event`

**Spec:** `docs/superpowers/specs/2026-12-27-workbench-interaction-polish-design.md`

## Global Constraints

- 范围仅限 `apps/agent-host/web`（不改动后端协议、CLI 或 `packages/*`）。
- 严格零内联样式：所有新增 DOM 不得出现 `style="..."`，测试中校验 `container.querySelectorAll('[style]').length === 0`。
- 禁止散落硬编码字符串作为状态、模式或语义；所有状态使用具名 TypeScript `enum` 并在实现与测试间复用。
- 全局遵守 `@media (prefers-reduced-motion: reduce)`；折叠保留 DOM 时必须同步设置 `aria-hidden` 与 `inert`。
- 完成后需实际执行并通过 `pnpm typecheck`、`pnpm test`、`pnpm lint`、`pnpm format:check`。

## Review Focus

- **jsdom 对 `inert` 属性的兼容**：React 19 在 jsdom 中渲染 `inert={!open}` 时，确认 DOM 实际呈现 `inert` 属性且打开态移除该属性（Task 1 覆盖）。
- **重复点击同一证据文件再次触发追光**：同一 `path` 连续两次点击时，由于 `spotlightToken` 变化必须重新激活追光并重置 1200ms 清除计时器，不得卡在静态态或泄漏旧 timer（Task 3 覆盖）。
- **切会话或返回空会话时灯带状态复位**：从运行中会话切换到新建页或另一空闲会话时，Header 灯带必须立刻回到 `WorkbenchAmbientState.IDLE`，不能残留上一个会话的 `RUNNING` / `WAITING_AUTH`（Task 2 覆盖）。
- **历史候选或关闭 Inspector 后对话区呼应态清空**：右侧 Inspector 关闭（`selection === null`）或切换到无关文件后，对话区 `data-evidence-active` 必须立即消失（Task 3 覆盖）。
- **连接错误与重连优先于轮次状态**：即使会话内曾处于 `RUNNING`，一旦出现 `overview.isError || list.isError` 或 SSE 断线重连，灯带必须优先展示 `ERROR` / `RECONNECTING`（Task 2 覆盖）。

---

### Task 1: 基础友好层（`Collapsible` 原语、全局动效收敛与三处折叠接入）

**Files:**

- Create: `apps/agent-host/web/components/ui/collapsible.tsx`
- Modify: `apps/agent-host/web/components/ui/index.ts`
- Modify: `apps/agent-host/web/components/ui/button.tsx`
- Modify: `apps/agent-host/web/styles/globals.css`
- Modify: `apps/agent-host/web/features/conversation/ToolTimeline.tsx`
- Modify: `apps/agent-host/web/features/inspector/DiffViewer.tsx`
- Modify: `apps/agent-host/web/app/ConversationWorkbench.tsx`
- Test: `apps/agent-host/web/components/ui-primitives.test.tsx`
- Test: `apps/agent-host/web/features/conversation/tool-timeline.test.tsx`
- Test: `apps/agent-host/web/features/inspector/diff-viewer.test.tsx`

**Interfaces:**

- Produces: `Collapsible` in `apps/agent-host/web/components/ui/collapsible.tsx` (re-exported from `components/ui/index.ts`):
  ```ts
  export interface CollapsibleProps {
    open: boolean;
    children: ReactNode;
    className?: string;
    contentClassName?: string;
  }
  export function Collapsible(props: CollapsibleProps): JSX.Element;
  ```
- Produces: CSS classes `.collapsible-panel`, `.collapsible-panel-inner` and `@media (prefers-reduced-motion: reduce)` rules in `apps/agent-host/web/styles/globals.css`.

- [ ] **Step 1: 为 `Collapsible` 编写失败单测**

在 `apps/agent-host/web/components/ui-primitives.test.tsx` 中新增用例，验证：

- `open={false}` 时容器具有 `data-open="false"`、`aria-hidden="true"`、`inert` 属性，且零内联样式；
- `open={true}` 时容器具有 `data-open="true"`、`aria-hidden="false"`、且无 `inert` 属性。

- [ ] **Step 2: 运行单测确认失败**

Run: `pnpm --filter @ts-code-agent/agent-host test -- web/components/ui-primitives.test.tsx` (或根命令 `pnpm vitest run apps/agent-host/web/components/ui-primitives.test.tsx`)
Expected: FAIL（`Collapsible` 尚未导出）

- [ ] **Step 3: 实现 `Collapsible`、`Button` 微按压反馈与 `globals.css` 规则**

1. 新建 `apps/agent-host/web/components/ui/collapsible.tsx`：
   - 外层 `div` 使用 `.collapsible-panel`、`data-open={open ? 'true' : 'false'}`、`aria-hidden={!open}`、`inert={!open}`。
   - 内层 `div` 使用 `.collapsible-panel-inner`。
2. 在 `apps/agent-host/web/components/ui/index.ts` 导出 `Collapsible` 与 `CollapsibleProps`。
3. 在 `apps/agent-host/web/components/ui/button.tsx` 的 `buttonVariants` 基础类增加 `transition-[color,background-color,border-color,transform] active:scale-[0.98] motion-reduce:active:scale-100`。
4. 在 `apps/agent-host/web/styles/globals.css` 新增：
   - `.collapsible-panel`（`display: grid; grid-template-rows: 0fr; opacity: 0; transition: grid-template-rows 180ms cubic-bezier(0.22, 1, 0.36, 1), opacity 150ms ease;`）
   - `.collapsible-panel[data-open='true']`（`grid-template-rows: 1fr; opacity: 1;`）
   - `.collapsible-panel-inner`（`min-height: 0; overflow: hidden;`）
   - `@media (prefers-reduced-motion: reduce)` 关闭 `.collapsible-panel`、`.map-bar-tick`、`.voice-wave-bar` 及后续灯带/追光动画的过渡与关键帧。

- [ ] **Step 4: 将 `ToolTimeline`、`DiffViewer` 与 `ConversationWorkbench` 左侧分组接入 `Collapsible`**

1. `ToolTimeline.tsx`：`SingleToolRow` 详情区与 `ToolGroupRow` 子步骤列表改用 `<Collapsible open={open}>`，保留 `aria-expanded`。
2. `DiffViewer.tsx`：`DiffFileSection` 文件主体改用 `<Collapsible open={!collapsed}>`，给触发按钮补齐 `aria-expanded={!collapsed}`。
3. `ConversationWorkbench.tsx`：`renderGroup` 中的会话列表容器改用 `<Collapsible open={!collapsed}>`。

- [ ] **Step 5: 更新受保留 DOM 影响的既有单测断言并运行验证**

1. `tool-timeline.test.tsx`：将默认折叠态断言从 `expect(screen.queryByText('src/a.ts')).toBeNull()` 更新为验证对应折叠面板具有 `data-open="false"`、`aria-hidden="true"` 且含 `inert`；展开后为 `data-open="true"`、`aria-hidden="false"` 且无 `inert`。
2. `diff-viewer.test.tsx`：将 `src/b.ts` 折叠后的断言更新为验证其触发按钮 `aria-expanded="false"` 且文件体容器具有 `data-open="false"` 与 `inert`；点击快速跳转标签后恢复 `aria-expanded="true"` 与 `data-open="true"`。
3. Run: `pnpm vitest run apps/agent-host/web/components/ui-primitives.test.tsx apps/agent-host/web/features/conversation/tool-timeline.test.tsx apps/agent-host/web/features/inspector/diff-viewer.test.tsx apps/agent-host/web/app/ConversationWorkbench.test.tsx`
   Expected: PASS

---

### Task 2: 态势呼吸灯带（`WorkbenchAmbientState` 与 Header 灯带）

**Files:**

- Create: `apps/agent-host/web/app/workbench-ambient.ts`
- Create: `apps/agent-host/web/app/workbench-ambient.test.ts`
- Modify: `apps/agent-host/web/features/conversation/WebConversationPage.tsx`
- Modify: `apps/agent-host/web/app/ConversationWorkbench.tsx`
- Modify: `apps/agent-host/web/styles/globals.css`
- Test: `apps/agent-host/web/app/ConversationWorkbench.test.tsx`

**Interfaces:**

- Produces in `apps/agent-host/web/app/workbench-ambient.ts`:

  ```ts
  export enum WorkbenchAmbientState {
    IDLE = 'idle',
    RUNNING = 'running',
    WAITING_AUTH = 'waiting_auth',
    RECONNECTING = 'reconnecting',
    ERROR = 'error',
  }

  export interface AmbientStateInput {
    hasConnectionError: boolean;
    hasActiveConversation: boolean;
    streamConnected: boolean;
    activeTurnStatus: TurnStatus | null;
  }

  export function deriveWorkbenchAmbientState(
    input: AmbientStateInput,
  ): WorkbenchAmbientState;
  ```

- Consumes / Extends: `WebConversationPageProps` 新增 `onActiveTurnStatusChange?: (status: TurnStatus | null) => void`。

- [ ] **Step 1: 为 `deriveWorkbenchAmbientState` 编写失败单测**

新建 `apps/agent-host/web/app/workbench-ambient.test.ts`，覆盖：

- `hasConnectionError: true` 时即使 `activeTurnStatus === TurnStatus.RUNNING` 也返回 `WorkbenchAmbientState.ERROR`；
- `hasActiveConversation: true, streamConnected: false` 返回 `WorkbenchAmbientState.RECONNECTING`；
- `activeTurnStatus === TurnStatus.WAITING_AUTHORIZATION` 返回 `WorkbenchAmbientState.WAITING_AUTH`；
- `activeTurnStatus === TurnStatus.RUNNING` 返回 `WorkbenchAmbientState.RUNNING`；
- 无活跃轮次或空会话返回 `WorkbenchAmbientState.IDLE`。

- [ ] **Step 2: 运行单测确认失败**

Run: `pnpm vitest run apps/agent-host/web/app/workbench-ambient.test.ts`
Expected: FAIL（模块不存在）

- [ ] **Step 3: 实现 `workbench-ambient.ts` 并接入 `WebConversationPage`、`ConversationWorkbench` 与 `globals.css`**

1. 新建 `apps/agent-host/web/app/workbench-ambient.ts`，按优先级实现 `deriveWorkbenchAmbientState`。
2. `WebConversationPage.tsx`：新增 `onActiveTurnStatusChange`，在 `useEffect` 中将 `snapshot?.conversation.active?.status ?? null` 同步给父组件，并在卸载/切换 `id` 时清理为 `null`。
3. `ConversationWorkbench.tsx`：
   - 维护 `activeTurnStatus` state，在 `navigate()` 切换会话或 `!id` 时归零为 `null`。
   - 计算 `ambientState = deriveWorkbenchAmbientState(...)`。
   - `<header>` 添加 `relative`，并在底部渲染 `<div aria-hidden="true" data-ambient-state={ambientState} className="workbench-ambient-ribbon" />`。
4. `globals.css`：新增 `.workbench-ambient-ribbon` 及 5 个 `[data-ambient-state='...']` 样式与 `@keyframes ambient-ribbon-flow` / `ambient-ribbon-pulse`（零内联样式，受 `prefers-reduced-motion: reduce` 控制）。

- [ ] **Step 4: 在 `ConversationWorkbench.test.tsx` 补充灯带集成断言并运行测试**

在 `ConversationWorkbench.test.tsx` 中验证：

- 空闲会话时 Header 内存在 `[data-ambient-state="idle"]` 且无内联样式；
- 运行中 / 待授权会话切换到新建空会话时灯带恢复 `idle`。

Run: `pnpm vitest run apps/agent-host/web/app/workbench-ambient.test.ts apps/agent-host/web/app/ConversationWorkbench.test.tsx`
Expected: PASS

---

### Task 3: 跨栏证据追光（Inspector 追光脉冲与对话区双向呼应）

**Files:**

- Modify: `apps/agent-host/web/features/inspector/Inspector.tsx`
- Modify: `apps/agent-host/web/features/inspector/DiffViewer.tsx`
- Modify: `apps/agent-host/web/features/conversation/TurnEvidence.tsx`
- Modify: `apps/agent-host/web/features/conversation/WebConversationPage.tsx`
- Modify: `apps/agent-host/web/styles/globals.css`
- Test: `apps/agent-host/web/features/inspector/diff-viewer.test.tsx`
- Test: `apps/agent-host/web/features/conversation/conversation.test.tsx`
- Test: `apps/agent-host/web/app/ConversationWorkbench.test.tsx`

**Interfaces:**

- Produces in `Inspector.tsx`:
  - `export enum SpotlightState { ACTIVE = 'active' }`
  - `Selection` 扩展可选字段 `spotlightToken?: string`
- Produces in `DiffViewer.tsx`:
  - `DiffViewerProps` 新增可选字段 `spotlightPath?: string | null`、`spotlightToken?: string | null`
- Produces in `TurnEvidence.tsx`:
  - `TurnEvidenceProps` 新增可选字段 `activeSelection?: Selection | null`

- [ ] **Step 1: 为追光脉冲与对话区激活呼应编写失败单测**

1. 在 `diff-viewer.test.tsx` 新增用例：传入 `spotlightPath="src/b.ts"` 与 `spotlightToken="tok-1"` 时，对应文件卡片呈现 `data-spotlight="active"`，且即使原本折叠也会自动展开并触发追光；无内联样式。
2. 在 `ConversationWorkbench.test.tsx` 中点击 `@README.md` 打开右侧文件预览时，断言：
   - 对话区该 `@README.md` 按钮呈现 `data-evidence-active="true"`；
   - 右侧预览容器呈现 `data-spotlight="active"`；
   - 关闭右侧面板后，`data-evidence-active` 消失。

- [ ] **Step 2: 运行单测确认失败**

Run: `pnpm vitest run apps/agent-host/web/features/inspector/diff-viewer.test.tsx apps/agent-host/web/app/ConversationWorkbench.test.tsx`
Expected: FAIL

- [ ] **Step 3: 实现跨栏追光与对话区双向呼应**

1. `Inspector.tsx`：
   - 导出 `SpotlightState` 枚举，在 `Selection` 新增 `spotlightToken?: string`。
   - 监听 `selection.spotlightToken` + `selection.path` + `tab`：触发 `spotlightActive` 状态并在 1200ms 后自动清除（清理前一个 timeout，确保重复点击同一文件可重新触发）。
   - `tab === InspectorTab.DIFF` 时将 `spotlightPath` / `spotlightToken` 传给 `DiffViewer`；`tab === InspectorTab.FILES` 且 `selectedFile` 存在时给文件预览容器添加 `data-spotlight={spotlightActive ? SpotlightState.ACTIVE : undefined}`。
2. `DiffViewer.tsx`：
   - 当 `spotlightPath` 匹配某个文件且 `spotlightToken` 变化时，自动展开该文件（若处于折叠态）并在文件卡片根节点设置 `data-spotlight={SpotlightState.ACTIVE}`（依赖 `key` 或 `spotlightToken` 刷新动画，零内联样式）。
3. `WebConversationPage.tsx` 与 `TurnEvidence.tsx`：
   - `openInspector` 封装自动附带 `spotlightToken: crypto.randomUUID()`。
   - `WebConversationPage.tsx` 将 `inspectorSelection` 传给 `TurnEvidence`，并为 `@refPath` 按钮计算是否与当前 `inspectorSelection`（`tab === InspectorTab.FILES && path === refPath`）匹配，匹配时设置 `data-evidence-active="true"`。
   - `TurnEvidence.tsx` 为 `CHANGE` 卡片及其文件行计算是否与 `activeSelection`（`tab === InspectorTab.DIFF` 且匹配 `itemId` / `path`）呼应，匹配时设置 `data-evidence-active="true"`。
4. `globals.css`：新增 `[data-spotlight='active']` 的 `@keyframes evidence-spotlight-flash` 与 `[data-evidence-active='true']` 的柔和激活边框/底色样式（浅色与暗色均清晰可读，零内联样式）。

- [ ] **Step 4: 运行全量检查验证第一批交付**

Run:

- `pnpm vitest run apps/agent-host/web/`
- `pnpm typecheck`
- `pnpm test`
- `pnpm lint`
- `pnpm format:check`

Expected: 全部命令退出码 0，零报错与零格式问题。
