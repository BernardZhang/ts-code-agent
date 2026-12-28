import { useQueryClient } from '@tanstack/react-query';
import { ChevronDown, ChevronRight, PanelRight, RefreshCw } from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  ChangeKind,
  WorkspaceEntryKind,
  type Workspace,
  type WorkspaceEntry,
} from '../../../src/workspace-contract.js';
import { queryKeys, type HostClient } from '../../api/index.js';
import {
  CodeBlock,
  FileTree,
  FileTreeItem,
} from '../../components/ai-elements/index.js';
import {
  Button,
  Input,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '../../components/ui/index.js';
import { FilePreviewContent } from '../../file-preview.js';
import {
  countPatchLines,
  formatBreadcrumbPath,
  formatTabLabel,
  type PatchLineStats,
} from './patch-stats.js';
import {
  useCandidateFilesQuery,
  useFilePreviewQuery,
  useWorkspaceFilesQuery,
} from './queries.js';

export enum ExplorerViewMode {
  PREVIEW = 'preview',
  DIFF = 'diff',
}

const CHANGE_BADGE: Record<ChangeKind, string> = {
  [ChangeKind.ADD]: 'A',
  [ChangeKind.MODIFY]: 'M',
  [ChangeKind.DELETE]: 'D',
};

interface TreeNode {
  path: string;
  name: string;
  kind: WorkspaceEntryKind;
  children: TreeNode[];
}

function buildDirectoryTree(entries: readonly WorkspaceEntry[]): TreeNode[] {
  const rootChildren: TreeNode[] = [];
  const nodeByPath = new Map<string, TreeNode>();

  function ensureDirectory(dirPath: string): TreeNode {
    const existing = nodeByPath.get(dirPath);
    if (existing) {
      return existing;
    }
    const parts = dirPath.split('/');
    const name = parts.at(-1) ?? dirPath;
    const node: TreeNode = {
      path: dirPath,
      name,
      kind: WorkspaceEntryKind.DIRECTORY,
      children: [],
    };
    nodeByPath.set(dirPath, node);
    if (parts.length === 1) {
      rootChildren.push(node);
    } else {
      const parent = ensureDirectory(parts.slice(0, -1).join('/'));
      parent.children.push(node);
    }
    return node;
  }

  for (const entry of entries) {
    if (entry.kind === WorkspaceEntryKind.DIRECTORY) {
      ensureDirectory(entry.path);
      continue;
    }
    if (nodeByPath.has(entry.path)) {
      continue;
    }
    const parts = entry.path.split('/');
    const name = parts.at(-1) ?? entry.path;
    const fileNode: TreeNode = {
      path: entry.path,
      name,
      kind: WorkspaceEntryKind.FILE,
      children: [],
    };
    nodeByPath.set(entry.path, fileNode);
    if (parts.length === 1) {
      rootChildren.push(fileNode);
    } else {
      const parent = ensureDirectory(parts.slice(0, -1).join('/'));
      parent.children.push(fileNode);
    }
  }

  function sortNodes(nodes: TreeNode[]): TreeNode[] {
    nodes.sort((a, b) => {
      if (a.kind !== b.kind) {
        return a.kind === WorkspaceEntryKind.DIRECTORY ? -1 : 1;
      }
      return a.name.localeCompare(b.name);
    });
    for (const node of nodes) {
      if (node.children.length > 0) {
        sortNodes(node.children);
      }
    }
    return nodes;
  }

  return sortNodes(rootChildren);
}

interface VisibleTreeRow {
  node: TreeNode;
  depth: number;
  expanded: boolean;
}

function flattenVisibleTree(
  nodes: readonly TreeNode[],
  isExpanded: (path: string) => boolean,
  forceExpandAll: boolean,
  depth = 0,
): VisibleTreeRow[] {
  const rows: VisibleTreeRow[] = [];
  for (const node of nodes) {
    const isDir = node.kind === WorkspaceEntryKind.DIRECTORY;
    const expanded = isDir && (forceExpandAll || isExpanded(node.path));
    rows.push({ node, depth, expanded });
    if (expanded && node.children.length > 0) {
      rows.push(
        ...flattenVisibleTree(
          node.children,
          isExpanded,
          forceExpandAll,
          depth + 1,
        ),
      );
    }
  }
  return rows;
}

enum ExplorerSection {
  CHANGED = '已更改的文件',
  ALL = '所有文件',
}

interface FileChange extends PatchLineStats {
  kind: ChangeKind;
  diffSlice: string;
}

function TreeSection({
  section,
  entries,
  changes,
  query,
  selectedFile,
  openFile,
}: {
  section: ExplorerSection;
  entries: readonly WorkspaceEntry[];
  changes: ReadonlyMap<string, FileChange>;
  query: string;
  selectedFile: string | null;
  openFile: (path: string) => void;
}) {
  const [open, setOpen] = useState(true);
  const [toggledDirs, setToggledDirs] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const changed = section === ExplorerSection.CHANGED;
  const tree = useMemo(
    () =>
      buildDirectoryTree(
        entries.filter((entry) => entry.path.toLowerCase().includes(query)),
      ),
    [entries, query],
  );
  const rows = flattenVisibleTree(
    tree,
    (path) => changed !== toggledDirs.has(path),
    Boolean(query),
  );
  const expanded = open || Boolean(query);
  return (
    <div>
      <Button
        size="sm"
        variant="ghost"
        className="w-full justify-start"
        aria-expanded={expanded}
        onClick={() => setOpen(!open)}
      >
        {expanded ? <ChevronDown /> : <ChevronRight />} {section}
      </Button>
      {expanded && (
        <FileTree aria-label={section}>
          {rows.map(({ node, depth, expanded: dirOpen }) => {
            const directory = node.kind === WorkspaceEntryKind.DIRECTORY;
            const change = changes.get(node.path);
            return (
              <FileTreeItem
                key={node.path}
                name={node.name}
                depth={depth}
                isDirectory={directory}
                expanded={dirOpen}
                selected={node.path === selectedFile}
                {...(!directory ? { dragPath: node.path } : {})}
                {...(change ? { badge: CHANGE_BADGE[change.kind] } : {})}
                {...(changed && change
                  ? { addedLines: change.added, removedLines: change.removed }
                  : {})}
                onSelect={() => {
                  if (!directory) {
                    openFile(node.path);
                    return;
                  }
                  setToggledDirs((prev) => {
                    const next = new Set(prev);
                    if (next.has(node.path)) {
                      next.delete(node.path);
                    } else {
                      next.add(node.path);
                    }
                    return next;
                  });
                }}
              />
            );
          })}
        </FileTree>
      )}
    </div>
  );
}

function Breadcrumb({ path }: { path: string }) {
  const [feedback, setFeedback] = useState('');
  useEffect(() => {
    if (!feedback) {
      return;
    }
    const timer = window.setTimeout(() => setFeedback(''), 1500);
    return () => window.clearTimeout(timer);
  }, [feedback]);
  return (
    <Button
      size="sm"
      variant="secondary"
      title={path}
      aria-label={`复制相对路径 ${path}`}
      className="min-w-0 rounded-full"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(path);
          setFeedback('已复制');
        } catch {
          setFeedback('复制失败');
        }
      }}
    >
      <span aria-live="polite" className="truncate">
        {feedback || formatBreadcrumbPath(path).display}
      </span>
    </Button>
  );
}

export interface ExplorerPanelProps {
  client: HostClient;
  workspace: Workspace | null;
  projectId?: string | null | undefined;
  taskId?: string | null | undefined;
  candidateId?: string | null | undefined;
  selectedFile: string | null;
  onSelectFile: (path: string | null) => void;
  hideTabs?: boolean;
  onOpenFile?: (path: string) => void;
  reviewSlot?: ReactNode;
}

export function ExplorerPanel({
  client,
  workspace,
  projectId,
  taskId,
  candidateId,
  selectedFile,
  onSelectFile,
  hideTabs = false,
  onOpenFile,
  reviewSlot,
}: ExplorerPanelProps) {
  const queryClient = useQueryClient();
  const [search, setSearch] = useState('');
  const [viewMode, setViewMode] = useState<ExplorerViewMode>(
    ExplorerViewMode.PREVIEW,
  );
  const [openTabs, setOpenTabs] = useState<string[]>(() =>
    selectedFile ? [selectedFile] : [],
  );
  const [showTree, setShowTree] = useState(true);
  const [previousFile, setPreviousFile] = useState(selectedFile);
  if (previousFile !== selectedFile) {
    setPreviousFile(selectedFile);
    setViewMode(ExplorerViewMode.PREVIEW);
    if (selectedFile === null) {
      setShowTree(true);
    } else if (!hideTabs && !openTabs.includes(selectedFile)) {
      setOpenTabs([...openTabs, selectedFile]);
    }
  }

  const workspacePath = workspace?.path ?? null;
  const workspaceFilesQuery = useWorkspaceFilesQuery(
    client,
    workspacePath,
    projectId,
  );
  const candidateFilesQuery = useCandidateFilesQuery(
    client,
    taskId,
    candidateId,
  );

  const changeByPath = useMemo(() => {
    const map = new Map<string, FileChange>();
    const data = candidateFilesQuery.data;
    if (!data) {
      return map;
    }
    const patchLines = data.patch.split('\n');
    for (const file of data.files) {
      const diffSlice = patchLines.slice(file.start, file.end).join('\n');
      map.set(file.path, {
        ...countPatchLines(diffSlice),
        kind: file.kind,
        diffSlice,
      });
    }
    return map;
  }, [candidateFilesQuery.data]);

  const selectedChange = selectedFile
    ? changeByPath.get(selectedFile)
    : undefined;
  const isUnappliedNewFile = selectedChange?.kind === ChangeKind.ADD;

  const previewQuery = useFilePreviewQuery(
    client,
    workspacePath,
    projectId,
    selectedFile,
    !candidateFilesQuery.isLoading && !isUnappliedNewFile,
  );

  const queryText = search.trim().toLowerCase();

  const changedEntries = useMemo(
    () =>
      Array.from(changeByPath.keys(), (path) => ({
        path,
        kind: WorkspaceEntryKind.FILE,
      })),
    [changeByPath],
  );

  function openFile(path: string) {
    onOpenFile?.(path);
    onSelectFile(path);
  }

  function closeTab(path: string) {
    const idx = openTabs.indexOf(path);
    const nextTabs = openTabs.filter((item) => item !== path);
    setOpenTabs(nextTabs);
    if (selectedFile === path) {
      const fallback = nextTabs[Math.min(idx, nextTabs.length - 1)] ?? null;
      if (!fallback) {
        setShowTree(true);
      }
      onSelectFile(fallback);
    }
  }

  async function handleRefresh() {
    const tasks: Promise<unknown>[] = [];
    if (workspacePath) {
      tasks.push(
        queryClient.invalidateQueries({
          queryKey: queryKeys.workspaceFiles(
            workspacePath,
            projectId ?? undefined,
          ),
          exact: true,
        }),
      );
    }
    if (taskId && candidateId) {
      tasks.push(
        queryClient.invalidateQueries({
          queryKey: queryKeys.candidateFiles(taskId, candidateId),
          exact: true,
        }),
      );
    }
    if (workspacePath && selectedFile) {
      tasks.push(
        queryClient.invalidateQueries({
          queryKey: queryKeys.preview(
            workspacePath,
            projectId ?? undefined,
            selectedFile,
          ),
          exact: true,
        }),
      );
    }
    await Promise.all(tasks);
  }

  const activeTabInList =
    selectedFile !== null && openTabs.includes(selectedFile);

  const renderViewerBody = () => {
    if (!selectedFile) {
      return (
        <div className="p-4 text-xs text-muted-foreground">
          从右侧文件树选择一个文件以查看源码或候选变更。
        </div>
      );
    }

    if (isUnappliedNewFile && selectedChange) {
      return (
        <div className="flex flex-col gap-3 p-3">
          <p
            role="status"
            className="m-0 rounded-md border border-border bg-surface-subtle px-3 py-2 text-xs text-muted-foreground"
          >
            该文件为候选新增文件，尚未写入工作区目录，以下展示候选差异内容。
          </p>
          <CodeBlock title={`候选新增 · ${selectedFile}`} language="diff">
            {selectedChange.diffSlice || '(空差异)'}
          </CodeBlock>
          {reviewSlot}
        </div>
      );
    }

    if (viewMode === ExplorerViewMode.DIFF && selectedChange) {
      return (
        <div className="flex flex-col gap-3 p-3">
          <CodeBlock title={selectedFile} language="diff">
            {selectedChange.diffSlice || '(空差异)'}
          </CodeBlock>
          {reviewSlot}
        </div>
      );
    }

    if (previewQuery.isLoading) {
      return (
        <div className="p-4 text-xs text-muted-foreground">
          正在加载文件预览...
        </div>
      );
    }

    if (previewQuery.isError) {
      if (selectedChange) {
        return (
          <div className="flex flex-col gap-3 p-3">
            <p
              role="status"
              className="m-0 rounded-md border border-border bg-surface-subtle px-3 py-2 text-xs text-muted-foreground"
            >
              工作区中暂无该文件原文，已切换展示候选差异。
            </p>
            <CodeBlock title={`候选差异 · ${selectedFile}`} language="diff">
              {selectedChange.diffSlice || '(空差异)'}
            </CodeBlock>
            {reviewSlot}
          </div>
        );
      }
      return (
        <div role="alert" className="p-4 text-xs text-destructive">
          无法读取该文件预览，请确认文件位于受授权工作区内。
        </div>
      );
    }

    if (!previewQuery.data) {
      return null;
    }

    return (
      <div className="flex flex-col gap-3 p-3">
        <FilePreviewContent preview={previewQuery.data} />
        {reviewSlot}
      </div>
    );
  };

  const body = (
    <>
      <div className="flex shrink-0 items-center gap-1 border-b border-border px-2 py-1">
        {selectedFile && <Breadcrumb key={selectedFile} path={selectedFile} />}
        <div className="ml-auto flex shrink-0 items-center gap-1">
          {selectedChange && (
            <Button
              size="sm"
              variant="ghost"
              disabled={isUnappliedNewFile}
              aria-pressed={
                isUnappliedNewFile || viewMode === ExplorerViewMode.DIFF
              }
              onClick={() =>
                setViewMode(
                  viewMode === ExplorerViewMode.DIFF
                    ? ExplorerViewMode.PREVIEW
                    : ExplorerViewMode.DIFF,
                )
              }
            >
              显示更改
            </Button>
          )}
          <Button
            size="icon"
            variant="ghost"
            aria-label={showTree ? '收起文件树' : '展开文件树'}
            aria-pressed={showTree}
            onClick={() => setShowTree(!showTree)}
          >
            <PanelRight />
          </Button>
        </div>
      </div>
      <div className="flex min-h-0 min-w-0 flex-1">
        <div
          role="region"
          aria-label="文件预览区"
          className="min-w-0 flex-1 overflow-auto"
        >
          {renderViewerBody()}
        </div>
        <div
          hidden={!showTree}
          className="flex w-64 max-w-[48%] shrink-0 flex-col border-l border-border bg-surface-subtle p-2"
        >
          <div className="flex items-center gap-1">
            <Input
              aria-label="过滤文件"
              placeholder="筛选文件..."
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              className="min-w-0 text-xs"
            />
            <Button
              size="icon"
              variant="ghost"
              aria-label="刷新文件"
              onClick={() => void handleRefresh()}
            >
              <RefreshCw />
            </Button>
          </div>
          <div className="min-h-0 flex-1 overflow-auto">
            {candidateFilesQuery.isError && (
              <p role="alert">变更文件读取失败。</p>
            )}
            {changedEntries.length > 0 && (
              <TreeSection
                section={ExplorerSection.CHANGED}
                entries={changedEntries}
                changes={changeByPath}
                query={queryText}
                selectedFile={selectedFile}
                openFile={openFile}
              />
            )}
            {workspaceFilesQuery.isError ? (
              <p role="alert">目录读取失败。</p>
            ) : (
              <TreeSection
                section={ExplorerSection.ALL}
                entries={workspaceFilesQuery.data?.entries ?? []}
                changes={changeByPath}
                query={queryText}
                selectedFile={selectedFile}
                openFile={openFile}
              />
            )}
          </div>
        </div>
      </div>
    </>
  );
  return (
    <section
      aria-label="文件浏览与差异"
      className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-surface"
    >
      {!hideTabs && activeTabInList && selectedFile ? (
        <Tabs
          value={selectedFile}
          onValueChange={onSelectFile}
          className="min-h-0 flex-1"
        >
          <TabsList aria-label="已打开的文件标签">
            {openTabs.map((path) => (
              <TabsTrigger
                key={path}
                value={path}
                title={path}
                closeLabel={`关闭 ${path}`}
                onClose={() => closeTab(path)}
              >
                {formatTabLabel(path, openTabs)}
              </TabsTrigger>
            ))}
          </TabsList>
          <TabsContent value={selectedFile} className="flex flex-col">
            {body}
          </TabsContent>
        </Tabs>
      ) : (
        body
      )}
    </section>
  );
}
