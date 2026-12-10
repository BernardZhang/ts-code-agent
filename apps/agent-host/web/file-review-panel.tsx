import React, { useCallback, useEffect, useId, useMemo, useState } from 'react';
import {
  WorkspaceEntryKind,
  type CandidateFiles,
  type FilePreview,
  type WorkspaceEntry,
  type WorkspaceFiles,
} from '../src/workspace-contract.js';
import { FilePreviewContent } from './file-preview.js';
import { WorkspaceTree } from './workspace-tree.js';
import './file-review.css';

interface Props {
  root: string;
  canBrowse: boolean;
  showContent: boolean;
  candidateId: string | undefined;
  selected: string;
  onSelect: (path: string) => void;
  onClose: () => void;
  loadFiles: (signal: AbortSignal) => Promise<WorkspaceFiles>;
  loadCandidate: (signal: AbortSignal) => Promise<CandidateFiles>;
  loadPreview: (path: string, signal: AbortSignal) => Promise<FilePreview>;
  children: React.ReactNode;
}

function numberedPatch(patch: string, start: number, end?: number) {
  let before = 0;
  let after = 0;
  let inHunk = false;
  return patch
    .split('\n')
    .slice(start, end)
    .map((text, index) => {
      const line = index + start;
      const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/u.exec(text);
      const marker = text[0];
      if (text.startsWith('diff --git ')) {
        inHunk = false;
      }
      if (hunk) {
        before = Number(hunk[1]);
        after = Number(hunk[2]);
        inHunk = true;
      }
      return {
        text,
        line,
        before:
          !hunk && inHunk && (marker === ' ' || marker === '-')
            ? before++
            : null,
        after:
          !hunk && inHunk && (marker === ' ' || marker === '+')
            ? after++
            : null,
        style: hunk
          ? 'hunk'
          : inHunk && marker === '+'
            ? 'add'
            : inHunk && marker === '-'
              ? 'del'
              : undefined,
      };
    });
}

export function FileReviewPanel({
  root,
  canBrowse,
  showContent,
  candidateId,
  selected,
  onSelect,
  onClose,
  loadFiles,
  loadCandidate,
  loadPreview,
  children,
}: Props) {
  const [browse, setBrowse] = useState(!candidateId);
  const [showViewer, setShowViewer] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [tabs, setTabs] = useState<string[]>([]);
  const panelId = useId();
  const [refresh, setRefresh] = useState(0);
  const [candidate, setCandidate] = useState<CandidateFiles>();
  const [candidateFailed, setCandidateFailed] = useState(false);
  const [preview, setPreview] = useState<FilePreview>();
  const [failedPath, setFailedPath] = useState('');

  useEffect(() => {
    if (!candidateId) {
      return;
    }
    const controller = new AbortController();
    void loadCandidate(controller.signal).then(
      (result) => {
        if (!controller.signal.aborted) {
          if (result.candidateId === candidateId) {
            setCandidate(result);
            setCandidateFailed(false);
          } else {
            setCandidateFailed(true);
          }
        }
      },
      () => {
        if (!controller.signal.aborted) {
          setCandidateFailed(true);
        }
      },
    );
    return () => controller.abort();
  }, [candidateId, loadCandidate, refresh]);

  const files = candidate?.files;
  const changeKinds = useMemo(
    () => new Map(files?.map(({ path, kind }) => [path, kind])),
    [files],
  );
  const selectedChange = files?.find(({ path }) => path === selected);
  const previewPath =
    canBrowse && (!candidateId || (candidate && !selectedChange))
      ? selected
      : '';
  useEffect(() => {
    if (!previewPath) {
      return;
    }
    const controller = new AbortController();
    void loadPreview(previewPath, controller.signal).then(
      (result) => {
        if (!controller.signal.aborted) {
          setPreview(result);
          setFailedPath('');
        }
      },
      () => {
        if (!controller.signal.aborted) {
          setFailedPath(previewPath);
        }
      },
    );
    return () => controller.abort();
  }, [previewPath, loadPreview, refresh]);

  const loadChanges = useCallback(async (): Promise<WorkspaceFiles> => {
    if (!files) {
      throw new Error('Candidate files unavailable.');
    }
    const nodes = new Map<string, WorkspaceEntry>();
    for (const { path } of files) {
      const segments = path.split('/');
      for (let index = 1; index <= segments.length; index += 1) {
        const name = segments.slice(0, index).join('/');
        nodes.set(name, {
          path: name,
          kind:
            index === segments.length
              ? WorkspaceEntryKind.FILE
              : WorkspaceEntryKind.DIRECTORY,
        });
      }
    }
    return { root, entries: [...nodes.values()], partial: false };
  }, [files, root]);

  const hasViewer = Boolean(selected || showAll);
  const lines = useMemo(() => {
    if (!hasViewer || !candidate || previewPath || !showContent) {
      return [];
    }
    return numberedPatch(
      candidate.patch,
      selectedChange?.start ?? 0,
      selectedChange?.end,
    );
  }, [candidate, previewPath, selectedChange, showContent, hasViewer]);

  function select(path: string) {
    if (selected !== path) {
      setPreview(undefined);
      setFailedPath('');
    }
    if (path) {
      setTabs((current) =>
        current.includes(path) ? current : [...current, path],
      );
    }
    setShowAll(!path);
    onSelect(path);
    setShowViewer(true);
  }

  function closeTab(path: string) {
    const index = tabs.indexOf(path);
    const remaining = tabs.filter((tab) => tab !== path);
    setTabs(remaining);
    if (selected === path) {
      const next = remaining[Math.min(index, remaining.length - 1)];
      if (next) {
        select(next);
      } else {
        setShowAll(false);
        setShowViewer(false);
        onSelect('');
      }
    }
  }

  function reload() {
    setPreview(undefined);
    setFailedPath('');
    setCandidateFailed(false);
    setRefresh((value) => value + 1);
  }

  return (
    <aside
      className="file-review-panel"
      aria-label="文件与变更"
      data-viewer={hasViewer && showViewer}
    >
      <header className="file-review-header">
        <strong>文件与变更</strong>
        <button type="button" aria-label="关闭文件与变更" onClick={onClose}>
          关闭
        </button>
      </header>
      <div className="file-review-body" data-preview={hasViewer}>
        {hasViewer && (
          <div className="file-review-viewer">
            {tabs.length > 0 && (
              <div
                className="file-preview-tabs"
                role="tablist"
                aria-label="已打开文件"
              >
                {tabs.map((path, index) => (
                  <div
                    className="file-preview-tab"
                    data-selected={path === selected}
                    key={path}
                  >
                    <button
                      type="button"
                      role="tab"
                      id={panelId + '-tab-' + index}
                      title={path}
                      aria-selected={path === selected}
                      aria-controls={panelId}
                      tabIndex={
                        path === selected || (!selected && index === 0) ? 0 : -1
                      }
                      onClick={() => select(path)}
                      onKeyDown={(event) => {
                        const nextIndex =
                          event.key === 'ArrowLeft'
                            ? (index + tabs.length - 1) % tabs.length
                            : event.key === 'ArrowRight'
                              ? (index + 1) % tabs.length
                              : event.key === 'Home'
                                ? 0
                                : event.key === 'End'
                                  ? tabs.length - 1
                                  : -1;
                        const next = tabs[nextIndex];
                        if (next) {
                          event.preventDefault();
                          select(next);
                          document
                            .getElementById(panelId + '-tab-' + nextIndex)
                            ?.focus();
                        }
                      }}
                    >
                      {path.split('/').at(-1) ?? path}
                    </button>
                    <button
                      type="button"
                      className="file-preview-tab-close"
                      aria-label={'关闭 ' + path}
                      onClick={() => closeTab(path)}
                    >
                      ×
                    </button>
                  </div>
                ))}
              </div>
            )}
            <div
              id={panelId}
              className="file-preview-content"
              role={selected ? 'tabpanel' : undefined}
              aria-labelledby={
                selected
                  ? panelId + '-tab-' + tabs.indexOf(selected)
                  : undefined
              }
            >
              <div className="file-review-path">
                <button
                  className="file-review-back"
                  type="button"
                  onClick={() => setShowViewer(false)}
                >
                  返回文件列表
                </button>
                <span title={selected}>
                  {selected
                    ? selected.split('/').join(' / ')
                    : candidateId
                      ? '所有更改'
                      : '文件预览'}
                </span>
              </div>
              {showContent &&
                (previewPath ? (
                  failedPath === previewPath ? (
                    <p role="alert">无法预览此文件。</p>
                  ) : preview?.path !== previewPath ? (
                    <p role="status">正在读取文件…</p>
                  ) : (
                    <FilePreviewContent key={preview.path} preview={preview} />
                  )
                ) : candidateFailed ? (
                  <p role="alert">无法读取候选差异。</p>
                ) : candidateId ? (
                  candidate ? (
                    <pre tabIndex={0} aria-label="Git 统一差异">
                      {lines.map(({ text, line, before, after, style }) => (
                        <span
                          className={'file-review-line ' + (style ?? '')}
                          id={'patch-line-' + line}
                          tabIndex={-1}
                          key={line}
                        >
                          <span aria-hidden="true">{before}</span>
                          <span aria-hidden="true">{after}</span>
                          <code>{text || ' '}</code>
                        </span>
                      ))}
                    </pre>
                  ) : (
                    <p role="status">正在读取候选差异…</p>
                  )
                ) : (
                  <p>选择文件以预览。</p>
                ))}
            </div>
            {children}
          </div>
        )}
        <div className="file-review-navigation">
          <div className="file-review-modes" aria-label="文件范围">
            {candidateId && (
              <button
                type="button"
                aria-pressed={!browse}
                onClick={() => setBrowse(false)}
              >
                候选改动
              </button>
            )}
            {canBrowse && (
              <button
                type="button"
                aria-pressed={browse}
                onClick={() => setBrowse(true)}
              >
                工作目录
              </button>
            )}
          </div>
          {candidateId && (
            <button
              className="file-review-all"
              type="button"
              onClick={() => select('')}
            >
              所有更改
            </button>
          )}
          {browse || files ? (
            <WorkspaceTree
              key={String(browse)}
              root={root}
              load={browse ? loadFiles : loadChanges}
              selected={selected}
              onSelect={select}
              changes={changeKinds}
              onRefresh={reload}
            />
          ) : (
            candidateFailed && (
              <button type="button" onClick={reload}>
                重试
              </button>
            )
          )}
          {!hasViewer && children}
        </div>
      </div>
    </aside>
  );
}
