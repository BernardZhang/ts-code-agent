import { ChevronDown, ChevronRight, FileCode2 } from 'lucide-react';
import {
  useEffect,
  useMemo,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { ChangeKind } from '../../../src/workspace-contract.js';
import { Badge, Collapsible } from '../../components/ui/index.js';
import { detectLanguageFromPath, highlightCode } from '../../lib/highlight.js';
import { cn } from '../../lib/utils.js';

export enum SpotlightState {
  ACTIVE = 'active',
}

export enum ReviewSegmentState {
  REVIEWED = 'reviewed',
  PENDING = 'pending',
}

export interface DiffFileEntry {
  path: string;
  kind: ChangeKind;
  start: number;
  end: number;
}

export interface DiffReviewDetail {
  id: string;
  path: string;
  line: number;
  header: string | null;
}

enum DiffLineKind {
  META = 'meta',
  HUNK = 'hunk',
  ADD = 'add',
  REMOVE = 'remove',
  CONTEXT = 'context',
}

interface ParsedDiffLine {
  globalIndex: number;
  kind: DiffLineKind;
  oldNumber: number | null;
  newNumber: number | null;
  prefix: string;
  content: string;
  raw: string;
}

interface ParsedDiffFile {
  path: string;
  kind: ChangeKind | null;
  start: number;
  added: number;
  removed: number;
  lines: readonly ParsedDiffLine[];
}

interface ParsedDiffHunkGroup {
  id: string;
  filePath: string;
  line: number;
  header: ParsedDiffLine | null;
  body: readonly ParsedDiffLine[];
  reviewId: string | null;
  reviewLabel: string | null;
}

function groupSectionHunks(
  section: ParsedDiffFile,
  reviewDetailByLine: ReadonlyMap<number, DiffReviewDetail>,
  legacyReviewByLine: ReadonlyMap<number, string>,
): readonly ParsedDiffHunkGroup[] {
  const visibleLines = section.lines.filter(
    (line) =>
      line.kind !== DiffLineKind.META ||
      Boolean(reviewDetailByLine.get(line.globalIndex)) ||
      Boolean(legacyReviewByLine.get(line.globalIndex)),
  );
  const groups: ParsedDiffHunkGroup[] = [];
  let current: {
    id: string;
    filePath: string;
    line: number;
    header: ParsedDiffLine | null;
    body: ParsedDiffLine[];
    reviewId: string | null;
    reviewLabel: string | null;
  } | null = null;

  for (const line of visibleLines) {
    if (line.kind === DiffLineKind.HUNK || line.kind === DiffLineKind.META) {
      const detail = reviewDetailByLine.get(line.globalIndex);
      const legacyPath = legacyReviewByLine.get(line.globalIndex);
      const reviewId = detail?.id ?? legacyPath ?? null;
      current = {
        id: `${section.path}:${line.globalIndex}`,
        filePath: section.path,
        line: line.globalIndex,
        header: line,
        body: [],
        reviewId,
        reviewLabel: reviewId
          ? `审阅 ${detail?.path ?? legacyPath ?? section.path} ${detail?.header ?? '文件'}`
          : null,
      };
      groups.push(current);
      continue;
    }

    if (!current) {
      current = {
        id: `${section.path}:${line.globalIndex}`,
        filePath: section.path,
        line: line.globalIndex,
        header: null,
        body: [],
        reviewId: null,
        reviewLabel: null,
      };
      groups.push(current);
    }
    current.body.push(line);
  }

  return groups;
}

const HUNK_HEADER_RE = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/u;
const GIT_DIFF_HEADER_RE = /^diff --git a\/(.+?) b\/(.+)$/u;

const CHANGE_BADGE_LABEL: Record<ChangeKind, string> = {
  [ChangeKind.ADD]: '新增',
  [ChangeKind.MODIFY]: '修改',
  [ChangeKind.DELETE]: '删除',
};

const CHANGE_BADGE_VARIANT: Record<
  ChangeKind,
  'success' | 'secondary' | 'destructive'
> = {
  [ChangeKind.ADD]: 'success',
  [ChangeKind.MODIFY]: 'secondary',
  [ChangeKind.DELETE]: 'destructive',
};

function parseSectionLines(
  allLines: readonly string[],
  start: number,
  end: number,
): { lines: ParsedDiffLine[]; added: number; removed: number } {
  const parsed: ParsedDiffLine[] = [];
  let oldLine = 0;
  let newLine = 0;
  let inHunk = false;
  let added = 0;
  let removed = 0;

  for (let i = start; i < end; i += 1) {
    const raw = allLines[i] ?? '';
    const hunkMatch = HUNK_HEADER_RE.exec(raw);
    if (hunkMatch) {
      oldLine = Number(hunkMatch[1]);
      newLine = Number(hunkMatch[2]);
      inHunk = true;
      parsed.push({
        globalIndex: i,
        kind: DiffLineKind.HUNK,
        oldNumber: null,
        newNumber: null,
        prefix: '',
        content: raw,
        raw,
      });
      continue;
    }

    if (
      !inHunk ||
      raw.startsWith('diff --git ') ||
      raw.startsWith('index ') ||
      raw.startsWith('--- ') ||
      raw.startsWith('+++ ') ||
      raw.startsWith('new file mode ') ||
      raw.startsWith('deleted file mode ') ||
      raw.startsWith('rename ') ||
      raw.startsWith('Binary files ')
    ) {
      parsed.push({
        globalIndex: i,
        kind: DiffLineKind.META,
        oldNumber: null,
        newNumber: null,
        prefix: '',
        content: raw,
        raw,
      });
      continue;
    }

    if (raw.startsWith('+')) {
      added += 1;
      parsed.push({
        globalIndex: i,
        kind: DiffLineKind.ADD,
        oldNumber: null,
        newNumber: newLine,
        prefix: '+',
        content: raw.slice(1),
        raw,
      });
      newLine += 1;
      continue;
    }

    if (raw.startsWith('-')) {
      removed += 1;
      parsed.push({
        globalIndex: i,
        kind: DiffLineKind.REMOVE,
        oldNumber: oldLine,
        newNumber: null,
        prefix: '−',
        content: raw.slice(1),
        raw,
      });
      oldLine += 1;
      continue;
    }

    if (raw.startsWith('\\')) {
      parsed.push({
        globalIndex: i,
        kind: DiffLineKind.META,
        oldNumber: null,
        newNumber: null,
        prefix: '',
        content: raw,
        raw,
      });
      continue;
    }

    parsed.push({
      globalIndex: i,
      kind: DiffLineKind.CONTEXT,
      oldNumber: oldLine,
      newNumber: newLine,
      prefix: ' ',
      content: raw.startsWith(' ') ? raw.slice(1) : raw,
      raw,
    });
    oldLine += 1;
    newLine += 1;
  }

  return { lines: parsed, added, removed };
}

function parsePatchSections(
  patch: string,
  files: readonly DiffFileEntry[],
): readonly ParsedDiffFile[] {
  const allLines = patch.split('\n');
  if (files.length > 0) {
    return files.map((file) => {
      const { lines, added, removed } = parseSectionLines(
        allLines,
        file.start,
        file.end,
      );
      return {
        path: file.path,
        kind: file.kind,
        start: file.start,
        added,
        removed,
        lines,
      };
    });
  }

  const starts: { start: number; path: string }[] = [];
  for (let i = 0; i < allLines.length; i += 1) {
    const match = GIT_DIFF_HEADER_RE.exec(allLines[i] ?? '');
    if (match) {
      starts.push({ start: i, path: match[2] ?? match[1] ?? `file-${i}` });
    }
  }

  if (starts.length === 0) {
    const { lines, added, removed } = parseSectionLines(
      allLines,
      0,
      allLines.length,
    );
    return [
      {
        path: '变更补丁',
        kind: null,
        start: 0,
        added,
        removed,
        lines,
      },
    ];
  }

  return starts.map((entry, idx) => {
    const end = starts[idx + 1]?.start ?? allLines.length;
    const { lines, added, removed } = parseSectionLines(
      allLines,
      entry.start,
      end,
    );
    return {
      path: entry.path,
      kind: null,
      start: entry.start,
      added,
      removed,
      lines,
    };
  });
}

export interface DiffViewerProps {
  patch: string;
  files: readonly DiffFileEntry[];
  reviewDetails?: readonly DiffReviewDetail[] | undefined;
  reviewable: boolean;
  reviewItemIds?: readonly string[] | undefined;
  reviewedItemIds?: readonly string[] | undefined;
  pendingReviewId: string | null;
  spotlightPath?: string | null;
  spotlightToken?: string | null;
  onToggleReview: (reviewId: string) => void;
  onJumpToLine?: (line: number) => void;
}

export function DiffViewer({
  patch,
  files,
  reviewDetails,
  reviewable,
  reviewItemIds,
  reviewedItemIds,
  pendingReviewId,
  spotlightPath,
  spotlightToken,
  onToggleReview,
  onJumpToLine,
}: DiffViewerProps) {
  const sections = useMemo(
    () => parsePatchSections(patch, files),
    [patch, files],
  );
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [activeHunkIndex, setActiveHunkIndex] = useState<number | null>(null);

  useEffect(() => {
    if (!spotlightPath || !spotlightToken) {
      return;
    }
    setCollapsed((prev) => {
      if (!prev.has(spotlightPath)) {
        return prev;
      }
      const next = new Set(prev);
      next.delete(spotlightPath);
      return next;
    });
  }, [spotlightPath, spotlightToken]);

  const reviewDetailByLine = useMemo(() => {
    const map = new Map<number, DiffReviewDetail>();
    if (reviewDetails) {
      for (const detail of reviewDetails) {
        map.set(detail.line, detail);
      }
    }
    return map;
  }, [reviewDetails]);

  const legacyReviewByLine = useMemo(() => {
    const map = new Map<number, string>();
    if (!reviewDetails && reviewItemIds) {
      for (const file of files) {
        if (reviewItemIds.includes(file.path)) {
          map.set(file.start, file.path);
        }
      }
    }
    return map;
  }, [files, reviewDetails, reviewItemIds]);

  const sectionHunks = useMemo(
    () =>
      sections.map((section) => ({
        section,
        hunks: groupSectionHunks(
          section,
          reviewDetailByLine,
          legacyReviewByLine,
        ),
      })),
    [sections, reviewDetailByLine, legacyReviewByLine],
  );

  const flatHunks = useMemo(
    () => sectionHunks.flatMap((entry) => entry.hunks),
    [sectionHunks],
  );

  function toggleFile(path: string) {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(path)) {
        next.delete(path);
      } else {
        next.add(path);
      }
      return next;
    });
  }

  function isItemReviewed(reviewId: string): boolean {
    const currentlyReviewed = reviewedItemIds?.includes(reviewId) ?? false;
    return pendingReviewId === reviewId
      ? !currentlyReviewed
      : currentlyReviewed;
  }

  const orderedReviewIds = useMemo(() => {
    if (reviewItemIds && reviewItemIds.length > 0) {
      return reviewItemIds;
    }
    return flatHunks
      .map((hunk) => hunk.reviewId)
      .filter((id): id is string => Boolean(id));
  }, [flatHunks, reviewItemIds]);

  const reviewedCount = orderedReviewIds.filter((id) =>
    isItemReviewed(id),
  ).length;

  const focusHunk = (nextIndex: number) => {
    const target = flatHunks[nextIndex];
    if (!target) {
      return;
    }
    setActiveHunkIndex(nextIndex);
    setCollapsed((prev) => {
      if (!prev.has(target.filePath)) {
        return prev;
      }
      const next = new Set(prev);
      next.delete(target.filePath);
      return next;
    });
    onJumpToLine?.(target.line);
  };

  const handleViewerKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.tagName === 'BUTTON' ||
        target.isContentEditable)
    ) {
      return;
    }
    if (flatHunks.length === 0) {
      return;
    }
    const key = event.key.toLowerCase();
    if (key === 'j') {
      event.preventDefault();
      const nextIndex =
        activeHunkIndex === null
          ? 0
          : Math.min(activeHunkIndex + 1, flatHunks.length - 1);
      focusHunk(nextIndex);
    } else if (key === 'k') {
      event.preventDefault();
      const nextIndex =
        activeHunkIndex === null
          ? flatHunks.length - 1
          : Math.max(activeHunkIndex - 1, 0);
      focusHunk(nextIndex);
    } else if (event.key === ' ') {
      const currentHunk =
        activeHunkIndex !== null ? flatHunks[activeHunkIndex] : null;
      if (reviewable && currentHunk?.reviewId && !pendingReviewId) {
        event.preventDefault();
        onToggleReview(currentHunk.reviewId);
      }
    }
  };

  const totalAdded = sections.reduce((sum, s) => sum + s.added, 0);
  const totalRemoved = sections.reduce((sum, s) => sum + s.removed, 0);
  const activeHunkId =
    activeHunkIndex !== null ? (flatHunks[activeHunkIndex]?.id ?? null) : null;

  return (
    <div
      role="region"
      aria-label="代码差异审阅区"
      tabIndex={0}
      onKeyDown={handleViewerKeyDown}
      className="space-y-3 outline-none focus-visible:ring-1 focus-visible:ring-ring"
    >
      {reviewable && orderedReviewIds.length > 0 ? (
        <div className="space-y-1.5 rounded-lg border border-border bg-surface-subtle px-2.5 py-2 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="font-medium text-foreground tabular-nums">
              已审阅 {reviewedCount} / {orderedReviewIds.length}
            </span>
            <span className="text-[11px] text-muted-foreground">
              J / K 切换块 · Space 审阅
            </span>
          </div>
          <div
            aria-hidden="true"
            className="flex h-1.5 w-full items-center gap-1"
          >
            {orderedReviewIds.map((reviewId) => {
              const reviewed = isItemReviewed(reviewId);
              return (
                <span
                  key={reviewId}
                  data-segment-state={
                    reviewed
                      ? ReviewSegmentState.REVIEWED
                      : ReviewSegmentState.PENDING
                  }
                  className="review-energy-segment h-full flex-1 rounded-full"
                />
              );
            })}
          </div>
        </div>
      ) : null}
      {sections.length > 1 ? (
        <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-border bg-surface-subtle px-2.5 py-2 text-xs">
          <span className="mr-1 font-medium text-muted-foreground tabular-nums">
            {sections.length} 个文件
          </span>
          <span className="font-mono text-success tabular-nums">
            +{totalAdded}
          </span>
          <span className="mr-1 font-mono text-destructive tabular-nums">
            −{totalRemoved}
          </span>
          <div className="flex flex-wrap gap-1">
            {sections.map((section) => {
              const baseName = section.path.split('/').at(-1) ?? section.path;
              return (
                <button
                  key={section.path}
                  type="button"
                  title={section.path}
                  onClick={() => {
                    setCollapsed((prev) => {
                      if (!prev.has(section.path)) {
                        return prev;
                      }
                      const next = new Set(prev);
                      next.delete(section.path);
                      return next;
                    });
                    onJumpToLine?.(section.start);
                  }}
                  className="inline-flex items-center gap-1 rounded border border-border bg-surface px-2 py-0.5 font-mono text-[11px] text-foreground transition-colors hover:bg-surface-muted"
                >
                  <span className="max-w-36 truncate">{baseName}</span>
                  <span className="text-success tabular-nums">
                    +{section.added}
                  </span>
                  <span className="text-destructive tabular-nums">
                    −{section.removed}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      ) : null}

      {sectionHunks.map(({ section, hunks }) => {
        const isCollapsed = collapsed.has(section.path);
        const language = detectLanguageFromPath(section.path);

        return (
          <section
            key={section.path}
            data-line={section.start}
            data-diff-file-path={section.path}
            data-spotlight={
              spotlightPath === section.path && spotlightToken
                ? SpotlightState.ACTIVE
                : undefined
            }
            className="overflow-hidden rounded-lg border border-border bg-surface"
          >
            <div className="flex items-center justify-between gap-2 border-b border-border bg-surface-subtle px-2.5 py-1.5 text-xs">
              <button
                type="button"
                aria-expanded={!isCollapsed}
                onClick={() => toggleFile(section.path)}
                className="flex min-w-0 flex-1 items-center gap-1.5 text-left font-mono font-medium text-foreground"
              >
                {isCollapsed ? (
                  <ChevronRight
                    aria-hidden="true"
                    className="h-3.5 w-3.5 shrink-0 text-muted-foreground"
                  />
                ) : (
                  <ChevronDown
                    aria-hidden="true"
                    className="h-3.5 w-3.5 shrink-0 text-muted-foreground"
                  />
                )}
                <FileCode2
                  aria-hidden="true"
                  className="h-3.5 w-3.5 shrink-0 text-accent"
                />
                <span className="truncate">{section.path}</span>
              </button>
              <div className="flex shrink-0 items-center gap-1.5 font-mono text-[11px] tabular-nums">
                {section.kind ? (
                  <Badge variant={CHANGE_BADGE_VARIANT[section.kind]}>
                    {CHANGE_BADGE_LABEL[section.kind]}
                  </Badge>
                ) : null}
                <span className="text-success">+{section.added}</span>
                <span className="text-destructive">−{section.removed}</span>
              </div>
            </div>

            <Collapsible open={!isCollapsed}>
              <div className="overflow-x-auto font-mono text-xs leading-5">
                {hunks.map((hunk) => {
                  const reviewed = hunk.reviewId
                    ? isItemReviewed(hunk.reviewId)
                    : false;
                  const isActiveHunk = activeHunkId === hunk.id;
                  return (
                    <div
                      key={hunk.id}
                      data-hunk-id={hunk.id}
                      data-hunk-reviewed={reviewed ? 'true' : 'false'}
                      data-hunk-active={isActiveHunk ? 'true' : undefined}
                      className="diff-hunk-group"
                    >
                      {hunk.header ? (
                        <div
                          data-line={hunk.header.globalIndex}
                          className={cn(
                            'flex items-center justify-between gap-2 border-y border-border/60 px-2.5 py-1 text-[11px]',
                            hunk.header.kind === DiffLineKind.HUNK
                              ? 'bg-surface-muted/70 font-medium text-accent'
                              : 'bg-surface-subtle text-muted-foreground',
                          )}
                        >
                          <span className="truncate whitespace-pre">
                            {hunk.header.content}
                          </span>
                          {reviewable && hunk.reviewId ? (
                            <label className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded border border-border bg-surface px-2 py-0.5 text-[11px] font-sans font-medium text-foreground">
                              <input
                                type="checkbox"
                                className="accent-primary"
                                aria-label={
                                  hunk.reviewLabel ?? `审阅 ${section.path}`
                                }
                                disabled={Boolean(pendingReviewId)}
                                checked={reviewed}
                                onChange={() => onToggleReview(hunk.reviewId!)}
                              />
                              <span>{reviewed ? '已审阅' : '审阅'}</span>
                            </label>
                          ) : null}
                        </div>
                      ) : null}

                      {hunk.body.map((line) => {
                        const highlightedHtml =
                          language && line.content
                            ? highlightCode(line.content, language)
                            : null;

                        return (
                          <div
                            key={line.globalIndex}
                            data-line={line.globalIndex}
                            className={cn(
                              'grid grid-cols-[2.75rem_2.75rem_1.25rem_minmax(0,1fr)] items-start whitespace-pre',
                              line.kind === DiffLineKind.ADD
                                ? 'bg-success-surface/75 text-foreground'
                                : line.kind === DiffLineKind.REMOVE
                                  ? 'bg-destructive-surface/75 text-foreground'
                                  : 'text-foreground',
                            )}
                          >
                            <span
                              aria-hidden="true"
                              className="select-none border-r border-border/50 px-1.5 py-0.5 text-right text-[11px] text-muted-foreground tabular-nums"
                            >
                              {line.oldNumber ?? ''}
                            </span>
                            <span
                              aria-hidden="true"
                              className="select-none border-r border-border/50 px-1.5 py-0.5 text-right text-[11px] text-muted-foreground tabular-nums"
                            >
                              {line.newNumber ?? ''}
                            </span>
                            <span
                              aria-hidden="true"
                              className={cn(
                                'select-none py-0.5 text-center font-semibold',
                                line.kind === DiffLineKind.ADD
                                  ? 'text-success'
                                  : line.kind === DiffLineKind.REMOVE
                                    ? 'text-destructive'
                                    : 'text-muted-foreground',
                              )}
                            >
                              {line.prefix}
                            </span>
                            {highlightedHtml !== null ? (
                              <span
                                className="hljs px-1.5 py-0.5"
                                dangerouslySetInnerHTML={{
                                  __html: highlightedHtml,
                                }}
                              />
                            ) : (
                              <span className="px-1.5 py-0.5">
                                {line.content || ' '}
                              </span>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  );
                })}
              </div>
            </Collapsible>
          </section>
        );
      })}
    </div>
  );
}
