import React, { useMemo, useState } from 'react';
import { detectLanguageFromPath, highlightCode } from './lib/highlight.js';
import { MarkdownContent } from './markdown-content.js';
import type { FilePreview } from '../src/workspace-contract.js';
import './file-preview.css';

const markdownExtensions = new Set(['md', 'markdown', 'mdown', 'mkd']);

function CodePreview({
  text,
  language,
}: {
  text: string;
  language?: string | undefined;
}) {
  const highlighted = useMemo(
    () => highlightCode(text, language),
    [text, language],
  );
  const gutter = useMemo(
    () =>
      text
        .split('\n')
        .map((_, index) => index + 1)
        .join('\n'),
    [text],
  );
  return (
    <div
      className="source-preview"
      tabIndex={0}
      role="region"
      aria-label="只读文件预览"
    >
      <pre className="source-preview-gutter" aria-hidden="true">
        {gutter}
      </pre>
      <pre className="source-preview-code">
        {highlighted === null ? (
          <code>{text}</code>
        ) : (
          <code
            className={'hljs language-' + language}
            dangerouslySetInnerHTML={{ __html: highlighted }}
          />
        )}
      </pre>
    </div>
  );
}

export function FilePreviewContent({ preview }: { preview: FilePreview }) {
  const name = preview.path.split('/').at(-1) ?? '';
  const dot = name.lastIndexOf('.');
  const extension = dot === -1 ? '' : name.slice(dot + 1).toLowerCase();
  const isMarkdown = markdownExtensions.has(extension);
  const [raw, setRaw] = useState(false);
  if (preview.binary) {
    return (
      <p className="file-preview-note">二进制文件 · {preview.size} 字节</p>
    );
  }
  return (
    <>
      {preview.truncated && (
        <p className="file-preview-note" role="status">
          仅显示文件开头 256 KiB。
        </p>
      )}
      {isMarkdown && (
        <div className="markdown-modes" aria-label="Markdown 查看方式">
          <button
            type="button"
            aria-pressed={!raw}
            onClick={() => setRaw(false)}
          >
            预览
          </button>
          <button type="button" aria-pressed={raw} onClick={() => setRaw(true)}>
            源码
          </button>
        </div>
      )}
      {isMarkdown && !raw ? (
        <MarkdownContent
          className="markdown-preview"
          label="Markdown 文档预览"
          text={preview.text}
        />
      ) : (
        <CodePreview
          text={preview.text}
          language={detectLanguageFromPath(preview.path)}
        />
      )}
    </>
  );
}
