import React, { useEffect, useMemo, useState } from 'react';
import {
  ChangeKind,
  WorkspaceEntryKind,
  type WorkspaceEntry,
  type WorkspaceFiles,
} from '../src/workspace-contract.js';
import './workspace-tree.css';

function parentPath(path: string) {
  const index = path.lastIndexOf('/');
  return index < 0 ? '' : path.slice(0, index);
}

export function WorkspaceTree({
  root,
  load,
  selected,
  onSelect,
  changes,
  onRefresh,
}: {
  root: string;
  load: (signal: AbortSignal) => Promise<WorkspaceFiles>;
  selected: string;
  onSelect: (path: string) => void;
  changes: ReadonlyMap<string, ChangeKind>;
  onRefresh: () => void;
}) {
  const [refresh, setRefresh] = useState(0);
  const [files, setFiles] = useState<WorkspaceFiles>();
  const [failed, setFailed] = useState(false);
  const [filter, setFilter] = useState('');
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal).then(
      (result) => {
        if (!controller.signal.aborted) {
          if (result.root === root) {
            setFiles(result);
            setFailed(false);
          } else {
            setFailed(true);
          }
        }
      },
      () => {
        if (!controller.signal.aborted) {
          setFailed(true);
        }
      },
    );
    return () => controller.abort();
  }, [refresh, root, load]);

  const query = filter.trim().normalize('NFC').toLowerCase();
  const children = useMemo(() => {
    const entries = files?.entries ?? [];
    const matches = new Set<string>();
    if (query) {
      for (const entry of entries) {
        if (
          entry.kind === WorkspaceEntryKind.FILE &&
          entry.path.normalize('NFC').toLowerCase().includes(query)
        ) {
          for (let path = entry.path; path; path = parentPath(path)) {
            matches.add(path);
          }
        }
      }
    }
    const grouped = new Map<string, WorkspaceEntry[]>();
    for (const entry of entries) {
      if (!query || matches.has(entry.path)) {
        const parent = parentPath(entry.path);
        const siblings = grouped.get(parent) ?? [];
        siblings.push(entry);
        grouped.set(parent, siblings);
      }
    }
    return grouped;
  }, [files, query]);

  function renderEntries(parent: string): React.ReactNode {
    const entries = children.get(parent);
    return (
      entries && (
        <ul>
          {entries.map(({ path, kind }) => {
            const name = path.slice(path.lastIndexOf('/') + 1);
            const directory = kind === WorkspaceEntryKind.DIRECTORY;
            const show = Boolean(query) || expanded.has(path);
            return (
              <li key={path}>
                {directory ? (
                  <button
                    type="button"
                    className="workspace-tree-entry"
                    aria-expanded={show}
                    title={path}
                    onClick={() => {
                      if (query) {
                        return;
                      }
                      setExpanded((previous) => {
                        const next = new Set(previous);
                        if (show) {
                          next.delete(path);
                        } else {
                          next.add(path);
                        }
                        return next;
                      });
                    }}
                  >
                    <span aria-hidden="true">{show ? '▾' : '▸'}</span>
                    <span>{name}</span>
                  </button>
                ) : (
                  <button
                    className="workspace-tree-entry"
                    type="button"
                    title={path}
                    aria-current={selected === path ? 'true' : undefined}
                    onClick={() => onSelect(path)}
                  >
                    <span aria-hidden="true">·</span>
                    <span>{name}</span>
                    {changes.has(path) && (
                      <small data-change={changes.get(path)}>
                        {changes.get(path) === ChangeKind.ADD
                          ? '新增'
                          : changes.get(path) === ChangeKind.DELETE
                            ? '删除'
                            : '修改'}
                      </small>
                    )}
                  </button>
                )}
                {directory && show && renderEntries(path)}
              </li>
            );
          })}
        </ul>
      )
    );
  }

  return (
    <section className="workspace-tree" aria-label="工作目录文件">
      <div className="workspace-tree-heading">
        <span className="workspace-tree-root" title={root}>
          {root.split('/').filter(Boolean).at(-1) ?? root}
        </span>
        <button
          type="button"
          aria-label="刷新目录树"
          title="刷新目录树"
          onClick={() => {
            setFiles(undefined);
            setFailed(false);
            setRefresh(refresh + 1);
            onRefresh();
          }}
        >
          ↻
        </button>
      </div>
      <input
        type="search"
        aria-label="筛选文件"
        placeholder="筛选文件名、路径或后缀"
        value={filter}
        onChange={(event) => setFilter(event.target.value)}
      />
      <div className="workspace-tree-list">
        {failed ? (
          <p role="alert">无法读取目录。可刷新重试。</p>
        ) : !files ? (
          <p role="status">正在读取目录…</p>
        ) : children.has('') ? (
          renderEntries('')
        ) : (
          <p role="status">{query ? '没有匹配的文件' : '目录为空'}</p>
        )}
        {files?.partial && <p>仅显示已扫描的条目</p>}
      </div>
    </section>
  );
}
