import React, { useMemo, useState } from 'react';
import hljs from 'highlight.js/lib/core';
import javascript from 'highlight.js/lib/languages/javascript';
import typescript from 'highlight.js/lib/languages/typescript';
import python from 'highlight.js/lib/languages/python';
import java from 'highlight.js/lib/languages/java';
import xml from 'highlight.js/lib/languages/xml';
import { MarkdownContent } from './markdown-content.js';
import type { FilePreview } from '../src/workspace-contract.js';
import './file-preview.css';

hljs.registerLanguage('javascript', javascript);
hljs.registerLanguage('typescript', typescript);
hljs.registerLanguage('python', python);
hljs.registerLanguage('java', java);
hljs.registerLanguage('xml', xml);

const languages = new Map([
  ['js', 'javascript'],
  ['jsx', 'javascript'],
  ['mjs', 'javascript'],
  ['cjs', 'javascript'],
  ['ts', 'typescript'],
  ['tsx', 'typescript'],
  ['mts', 'typescript'],
  ['cts', 'typescript'],
  ['py', 'python'],
  ['pyw', 'python'],
  ['java', 'java'],
]);

const markdownExtensions = new Set(['md', 'markdown', 'mdown', 'mkd']);

function CodePreview({
  text,
  language,
}: {
  text: string;
  language?: string | undefined;
}) {
  const highlighted = useMemo(
    () =>
      language
        ? hljs.highlight(text, { language, ignoreIllegals: true }).value
        : null,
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
        <CodePreview text={preview.text} language={languages.get(extension)} />
      )}
    </>
  );
}
