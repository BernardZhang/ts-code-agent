import { useQueryClient } from '@tanstack/react-query';
import { RefreshCw } from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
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
  useCandidateFilesQuery,
  useFilePreviewQuery,
  useWorkspaceFilesQuery,
} from './queries.js';

export enum ExplorerFilter {
  ALL = 'all',
  CHANGES = 'changes',
}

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
  expandedDirs: ReadonlySet<string>,
  forceExpandAll: boolean,
  depth = 0,
): VisibleTreeRow[] {
  const rows: VisibleTreeRow[] = [];
  for (const node of nodes) {
    const isDir = node.kind === WorkspaceEntryKind.DIRECTORY;
    const expanded = isDir && (forceExpandAll || expandedDirs.has(node.path));
    rows.push({ node, depth, expanded });
    if (expanded && node.children.length > 0) {
      rows.push(
        ...flattenVisibleTree(
          node.children,
          expandedDirs,
          forceExpandAll,
          depth + 1,
        ),
      );
    }
  }
  return rows;
}

export interface ExplorerPanelProps {
  client: HostClient;
  workspace: Workspace | null;
  projectId?: string | null | undefined;
  taskId?: string | null | undefined;
  candidateId?: string | null | undefined;
  selectedFile: string | null;
  onSelectFile: (path: string | null) => void;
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
  reviewSlot,
}: ExplorerPanelProps) {
  const queryClient = useQueryClient();
  const [filterMode, setFilterMode] = useState<ExplorerFilter>(
    ExplorerFilter.ALL,
  );
  const [search, setSearch] = useState('');
  const [viewMode, setViewMode] = useState<ExplorerViewMode>(
    ExplorerViewMode.PREVIEW,
  );
  const [openTabs, setOpenTabs] = useState<string[]>(() =>
    selectedFile ? [selectedFile] : [],
  );
  const [expandedDirs, setExpandedDirs] = useState<ReadonlySet<string>>(
    () => new Set(),
  );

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
    const map = new Map<string, { kind: ChangeKind; diffSlice: string }>();
    const data = candidateFilesQuery.data;
    if (!data) {
      return map;
    }
    const patchLines = data.patch.split('\n');
    for (const file of data.files) {
      map.set(file.path, {
        kind: file.kind,
        diffSlice: patchLines.slice(file.start, file.end).join('\n'),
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
    !isUnappliedNewFile,
  );

  const queryText = search.trim().toLowerCase();

  const visibleRows = useMemo(() => {
    const baseEntries: WorkspaceEntry[] =
      filterMode === ExplorerFilter.CHANGES
        ? (candidateFilesQuery.data?.files.map((file) => ({
            path: file.path,
            kind: WorkspaceEntryKind.FILE,
          })) ?? [])
        : (workspaceFilesQuery.data?.entries ?? []);

    const filteredEntries = queryText
      ? baseEntries.filter((entry) =>
          entry.path.toLowerCase().includes(queryText),
        )
      : baseEntries;

    const tree = buildDirectoryTree(filteredEntries);
    return flattenVisibleTree(tree, expandedDirs, Boolean(queryText));
  }, [
    candidateFilesQuery.data?.files,
    expandedDirs,
    filterMode,
    queryText,
    workspaceFilesQuery.data?.entries,
  ]);

  function toggleDir(dirPath: string) {
    setExpandedDirs((prev) => {
      const next = new Set(prev);
      if (next.has(dirPath)) {
        next.delete(dirPath);
      } else {
        next.add(dirPath);
      }
      return next;
    });
  }

  function openFile(path: string) {
    setOpenTabs((prev) => (prev.includes(path) ? prev : [...prev, path]));
    onSelectFile(path);
  }

  function closeTab(path: string) {
    const idx = openTabs.indexOf(path);
    const nextTabs = openTabs.filter((item) => item !== path);
    setOpenTabs(nextTabs);
    if (selectedFile === path) {
      const fallback = nextTabs[Math.min(idx, nextTabs.length - 1)] ?? null;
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
          从左侧文件树选择一个文件以查看源码或候选变更。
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
        {selectedChange ? (
          <CodeBlock title={`候选差异 · ${selectedFile}`} language="diff">
            {selectedChange.diffSlice || '(空差异)'}
          </CodeBlock>
        ) : null}
        {reviewSlot}
      </div>
    );
  };

  return (
    <section
      aria-label="文件浏览与差异"
      className="grid h-full min-h-0 flex-1 grid-cols-[minmax(11rem,14rem)_minmax(0,1fr)] overflow-hidden bg-surface"
    >
      <div className="flex min-h-0 flex-col gap-2 border-r border-border bg-surface-subtle p-2.5">
        <div className="flex items-center justify-between gap-1">
          <div className="flex items-center gap-1">
            <Button
              size="sm"
              variant={filterMode === ExplorerFilter.ALL ? 'default' : 'ghost'}
              onClick={() => setFilterMode(ExplorerFilter.ALL)}
            >
              全部
            </Button>
            <Button
              size="sm"
              variant={
                filterMode === ExplorerFilter.CHANGES ? 'default' : 'ghost'
              }
              onClick={() => setFilterMode(ExplorerFilter.CHANGES)}
              disabled={!candidateId}
            >
              变更 ({candidateFilesQuery.data?.files.length ?? 0})
            </Button>
          </div>
          <Button
            size="icon"
            variant="ghost"
            aria-label="刷新文件"
            onClick={() => void handleRefresh()}
          >
            <RefreshCw aria-hidden="true" className="h-3.5 w-3.5" />
          </Button>
        </div>

        <Input
          aria-label="过滤文件"
          placeholder="过滤路径..."
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          className="h-8 text-xs"
        />

        <div className="min-h-0 flex-1 overflow-y-auto">
          {workspaceFilesQuery.isError ? (
            <p role="alert" className="p-2 text-xs text-destructive">
              目录读取失败。
            </p>
          ) : (
            <FileTree aria-label="工作区文件树">
              {visibleRows.map(({ node, depth, expanded }) => {
                const isDir = node.kind === WorkspaceEntryKind.DIRECTORY;
                const change = changeByPath.get(node.path);
                return (
                  <FileTreeItem
                    key={node.path}
                    name={node.name}
                    depth={depth}
                    isDirectory={isDir}
                    expanded={expanded}
                    selected={selectedFile === node.path}
                    {...(change ? { badge: CHANGE_BADGE[change.kind] } : {})}
                    {...(isDir ? { onToggle: () => toggleDir(node.path) } : {})}
                    onSelect={() => {
                      if (!isDir) {
                        openFile(node.path);
                      }
                    }}
                  />
                );
              })}
            </FileTree>
          )}
        </div>
      </div>

      <div className="flex min-h-0 flex-col overflow-hidden">
        {selectedFile && selectedChange && !isUnappliedNewFile ? (
          <div className="flex items-center justify-end gap-1 border-b border-border bg-surface-subtle px-3 py-1">
            <Button
              size="sm"
              variant={
                viewMode === ExplorerViewMode.PREVIEW ? 'secondary' : 'ghost'
              }
              onClick={() => setViewMode(ExplorerViewMode.PREVIEW)}
            >
              文件预览
            </Button>
            <Button
              size="sm"
              variant={
                viewMode === ExplorerViewMode.DIFF ? 'secondary' : 'ghost'
              }
              onClick={() => setViewMode(ExplorerViewMode.DIFF)}
            >
              仅看差异
            </Button>
          </div>
        ) : null}

        {openTabs.length > 0 && activeTabInList && selectedFile ? (
          <Tabs
            value={selectedFile}
            onValueChange={onSelectFile}
            className="min-h-0 flex-1"
          >
            <TabsList aria-label="已打开的文件标签">
              {openTabs.map((tabPath) => (
                <TabsTrigger
                  key={tabPath}
                  value={tabPath}
                  onClose={() => closeTab(tabPath)}
                >
                  {tabPath}
                </TabsTrigger>
              ))}
            </TabsList>
            <TabsContent
              value={selectedFile}
              className="min-h-0 flex-1 overflow-y-auto"
            >
              {renderViewerBody()}
            </TabsContent>
          </Tabs>
        ) : (
          <div
            role="region"
            aria-label="文件预览区"
            className="min-h-0 flex-1 overflow-y-auto"
          >
            {renderViewerBody()}
          </div>
        )}
      </div>
    </section>
  );
}
