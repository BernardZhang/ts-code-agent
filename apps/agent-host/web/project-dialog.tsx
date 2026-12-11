import React, { useEffect, useRef, useState } from 'react';
import {
  WorkspaceEntryKind,
  type ProjectSummary,
  type Workspace,
  type WorkspaceFiles,
} from '../src/workspace-contract.js';

export function ProjectDialog({
  workspace,
  pickFolder,
  listFolders,
  create,
  close,
}: {
  workspace: Workspace | null;
  pickFolder?: (() => Promise<string | null>) | undefined;
  listFolders: (signal: AbortSignal) => Promise<WorkspaceFiles>;
  create: (input: {
    name: string;
    workspace: string;
    folder?: string;
  }) => Promise<ProjectSummary>;
  close: (project?: ProjectSummary) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [name, setName] = useState('');
  const [path, setPath] = useState(pickFolder ? '' : (workspace?.path ?? ''));
  const [folder, setFolder] = useState('');
  const [files, setFiles] = useState<WorkspaceFiles>();
  const [folderListFailed, setFolderListFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  useEffect(() => {
    if (pickFolder || !workspace?.path) {
      return;
    }
    const controller = new AbortController();
    void listFolders(controller.signal).then(
      (result) => {
        if (!controller.signal.aborted && result.root === workspace.path) {
          setFiles(result);
        }
      },
      () => {
        if (!controller.signal.aborted) {
          setFolderListFailed(true);
        }
      },
    );
    return () => controller.abort();
  }, [listFolders, pickFolder, workspace?.path]);

  async function chooseFolder() {
    if (!pickFolder) {
      return;
    }
    setBusy(true);
    setError('');
    try {
      const selected = await pickFolder();
      if (selected) {
        setPath(selected);
      }
    } catch {
      setError('无法选择此目录，请重试。');
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    setBusy(true);
    setError('');
    try {
      close(
        await create({ name, workspace: path, ...(folder ? { folder } : {}) }),
      );
    } catch {
      setError('无法创建项目，请检查目录是否可访问。');
    } finally {
      setBusy(false);
    }
  }

  return (
    <dialog
      className="project-dialog"
      ref={dialog}
      aria-labelledby="project-dialog-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) {
          close();
        }
      }}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (!busy && name.trim() && path) {
            void save();
          }
        }}
      >
        <h2 id="project-dialog-title">新建项目</h2>
        <label>
          项目名称
          <input
            required
            maxLength={120}
            value={name}
            autoFocus
            onChange={(event) => setName(event.target.value)}
            disabled={busy}
          />
        </label>
        {pickFolder ? (
          <div className="project-folder-picker">
            <button
              type="button"
              disabled={busy}
              onClick={() => void chooseFolder()}
            >
              选择本地文件夹
            </button>
            {path && <code title={path}>{path}</code>}
          </div>
        ) : (
          <label>
            项目文件夹
            <select
              disabled={busy || !path}
              value={folder}
              onChange={(event) => setFolder(event.target.value)}
            >
              <option value="">{path || '尚未配置 Host 工作目录'}</option>
              {files?.entries
                .filter((entry) => entry.kind === WorkspaceEntryKind.DIRECTORY)
                .map(({ path }) => (
                  <option key={path} value={path}>
                    {path}
                  </option>
                ))}
            </select>
            {folderListFailed && (
              <small>暂时无法列出子目录，仍可使用工作目录根目录。</small>
            )}
            {files?.partial && <small>仅显示已扫描的子目录。</small>}
          </label>
        )}
        {error && <p role="alert">{error}</p>}
        <footer>
          <button type="button" disabled={busy} onClick={() => close()}>
            取消
          </button>
          <button type="submit" disabled={busy || !name.trim() || !path}>
            创建项目
          </button>
        </footer>
      </form>
    </dialog>
  );
}
