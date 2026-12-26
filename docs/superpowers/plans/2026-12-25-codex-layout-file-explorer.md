# Codex 风格工作台与文件浏览布局 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Refactor the workbench header toggles, unified right-panel tab bar, and file explorer layout to match the Codex desktop layout (left sidebar toggle, right panel toggle, unified tabs, code on left, collapsible dual-section file tree on right).

**Architecture:** Extract pure patch-stats and breadcrumb helpers for changed-file line counts (`+N` / `-M`), extend `FileTreeItem` to display diff stats, refactor `ExplorerPanel` into a two-pane layout (code viewer on left, collapsible `已更改的文件` + `所有文件` tree on right with breadcrumb + `显示更改` toolbar), lift file tab management into `Inspector`'s unified top tab bar, and simplify `ConversationWorkbench`'s header to top-left `PanelLeft` and top-right `PanelRight` toggles.

**Tech Stack:** React 19, TypeScript (strict), Tailwind CSS v4, TanStack Query, Lucide React, Vitest + Testing Library.

**Spec:** `docs/superpowers/specs/2026-12-25-codex-layout-file-explorer-design.md`

## Global Constraints

- Zero inline `style` attributes in rendered DOM (CSP-strict, verified by `container.querySelectorAll('[style]').length === 0`).
- No bare hardcoded strings for modes, tabs, or statuses; use TypeScript enums or named constants.
- Do not modify backend HTTP/IPC contracts or add new npm dependencies.
- Preserve existing review approval flow, validation output view, unapplied newly added file diff fallback, and keyboard accessibility.

## Review Focus

- Patch line counting must ignore `+++ b/...`, `--- a/...`, `diff --git`, and hunk headers `@@ ... @@` so `+N` / `-M` counts match actual added/removed code lines.
- Closing the last open file tab must not leave a dangling `aria-labelledby` or trap the user with a hidden file tree (auto-reveal tree or show clear empty state).
- Clicking `@file` references in chat or changed-file links in `TurnEvidence` while the right panel is already open on another tab must switch to or open that file tab cleanly.
- Switching between conversations or projects must reset or isolate open file tabs so stale paths from a previous project do not linger.
- Narrow viewports (`< 1120px` / `< 800px`) must not break layout overflow when the right panel or inner file tree is expanded.

---

### Task 1: Patch diff line stats helper & `FileTreeItem` diff stats

**Files:**
- Create: `apps/agent-host/web/features/explorer/patch-stats.ts`
- Create: `apps/agent-host/web/features/explorer/patch-stats.test.ts`
- Modify: `apps/agent-host/web/components/ai-elements/file-tree.tsx`

**Interfaces:**
- Produces `countPatchLines(diffSlice: string): { added: number; removed: number }`
- Produces `formatBreadcrumbPath(path: string, maxSegments?: number): { display: string; full: string }`
- Extends `FileTreeItemProps` with optional `addedLines?: number` and `removedLines?: number`

- [ ] **Step 1: Write unit tests for `countPatchLines` and `formatBreadcrumbPath`** in `apps/agent-host/web/features/explorer/patch-stats.test.ts` covering headers (`+++`/`---`), added/removed lines, empty slices, and long path ellipsis.
- [ ] **Step 2: Run test to verify failure** (`pnpm vitest run apps/agent-host/web/features/explorer/patch-stats.test.ts`).
- [ ] **Step 3: Implement `patch-stats.ts` and extend `FileTreeItem`** in `file-tree.tsx` to render `+N` (`text-success`) and `-M` (`text-destructive`) when provided.
- [ ] **Step 4: Run tests to verify pass.**

---

### Task 2: Refactor `ExplorerPanel` to Codex layout (left code, right collapsible dual-section tree)

**Files:**
- Modify: `apps/agent-host/web/features/explorer/ExplorerPanel.tsx`
- Modify: `apps/agent-host/web/features/explorer/explorer.test.tsx`

**Interfaces:**
- Consumes `countPatchLines`, `formatBreadcrumbPath`, extended `FileTreeItem`.
- Produces `ExplorerPanelProps` with optional `hideTabs?: boolean` (defaults to `false` for standalone usage; `true` when `Inspector` owns the unified tab bar) and `onOpenFile?: (path: string) => void`.

- [ ] **Step 1: Update `ExplorerPanel.tsx`**:
  - Top toolbar: breadcrumb path pill (click copies relative path with brief copied feedback) on left; `显示更改` toggle button (toggles `ExplorerViewMode.PREVIEW` / `ExplorerViewMode.DIFF` when `selectedChange` exists and is not unapplied add) and right-side file tree toggle button (`PanelRight`, `aria-label={showTree ? '收起文件树' : '展开文件树'}`, `aria-pressed={showTree}`) on right.
  - Main split: code/diff viewer on LEFT (`min-w-0 flex-1 overflow-y-auto`), collapsible file tree drawer on RIGHT (`w-64 shrink-0 border-l border-border bg-surface-subtle` when `showTree` is true; hidden when false so code spans 100%).
  - Right drawer header: search input (`aria-label="过滤文件"`, placeholder `筛选文件...`) + refresh icon button (`aria-label="刷新文件"`).
  - Right drawer scrollable body: two collapsible sections using an `ExplorerSection` enum (`CHANGED`, `ALL`):
    - `已更改的文件` (rendered when changed files exist, showing directory tree with `+N` / `-M` stats & change badge).
    - `所有文件` (showing full workspace directory tree, directories collapsed by default, auto-expanded while searching).
  - When `!hideTabs` and `openTabs.length > 0`, render `TabsList` above the file toolbar so standalone usage keeps full tab support.
- [ ] **Step 2: Update & expand `explorer.test.tsx`** to cover dual-section tree, `+N`/`-M` stats, toggling the right-side file tree, breadcrumb display, `显示更改` mode switch, and unapplied newly added files.
- [ ] **Step 3: Run `pnpm vitest run apps/agent-host/web/features/explorer/`** and verify all tests pass.

---

### Task 3: Unify `Inspector` top tab bar (fixed views + closable file tabs)

**Files:**
- Modify: `apps/agent-host/web/features/inspector/Inspector.tsx`

**Interfaces:**
- Consumes `ExplorerPanel` with `hideTabs={true}`.
- Preserves `InspectorTab` enum and `Selection` interface for `WebConversationPage` and `TurnEvidence`.

- [ ] **Step 1: Refactor `Inspector.tsx`**:
  - Manage `openTabs: string[]` and `selectedFile: string | null` inside `Inspector`, syncing whenever `selection.path` changes on `InspectorTab.FILES` and resetting when `conversation.conversationId` changes.
  - Query candidate file count (reusing `useCandidateFilesQuery`) so the pinned `变更` tab shows a count badge when changes exist.
  - Render a single unified top tab bar containing:
    - Pinned `变更` tab (`InspectorTab.DIFF`)
    - Conditional `验证` tab (`InspectorTab.VALIDATION`, shown when active or validation report/output exists)
    - `文件` tab when `openTabs.length === 0` (so file browser is always directly reachable), plus closable tabs for each path in `openTabs` (`formatTabLabel` deduplication + `×` close button)
    - Right controls: width-mode toggle (`切换宽屏检查器` / `最大化检查器` / `恢复标准宽度检查器`) and close button (`关闭检查器`).
  - Render `<ExplorerPanel hideTabs ... />` when `tab === InspectorTab.FILES`.
- [ ] **Step 2: Verify TypeScript compilation (`pnpm typecheck`).**

---

### Task 4: Reorganize `ConversationWorkbench` header to Codex left/right toggles & full verification

**Files:**
- Modify: `apps/agent-host/web/app/ConversationWorkbench.tsx`
- Modify: `apps/agent-host/web/app/ConversationWorkbench.test.tsx`

- [ ] **Step 1: Update `ConversationWorkbench.tsx`**:
  - Move left-sidebar toggle (`PanelLeft` icon button, `aria-label={showSidebar ? '收起项目栏' : '展开项目栏'}`, `aria-pressed={showSidebar}`) to the far left of `<header>`.
  - Replace the old `项目栏 / 文件 / 变更与审阅` button group on the right with a single `PanelRight` icon button (`aria-label={inspectorSelection ? '收起右侧面板' : '展开右侧面板'}`, `aria-pressed={Boolean(inspectorSelection)}`, `disabled={!id}`) at the far right of `<header>`, remembering the last inspector selection when toggling closed/open.
- [ ] **Step 2: Update `ConversationWorkbench.test.tsx`** to test the top-left `PanelLeft` toggle, top-right `PanelRight` toggle, unified tabs (`变更` + file tab from `@README.md`), inner file-tree collapse toggle, width mode toggle, and zero inline styles (`[style]` count === 0).
- [ ] **Step 3: Run full verification suite**:
  - `pnpm typecheck`
  - `pnpm test`
  - `pnpm lint`
  - `pnpm format:check`
  - `pnpm build`
