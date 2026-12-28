import React, { isValidElement, type ReactNode } from 'react';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { CodeBlock } from './components/ai-elements/code-block.js';
import { highlightCode } from './lib/highlight.js';
import './markdown-content.css';

function extractCodeChild(
  children: ReactNode,
): { code: string; language?: string } | null {
  const list = React.Children.toArray(children);
  if (list.length !== 1) {
    return null;
  }
  const child = list[0];
  if (
    !isValidElement<{ className?: string; children?: ReactNode }>(child) ||
    child.type !== 'code'
  ) {
    return null;
  }
  const rawCode =
    typeof child.props.children === 'string'
      ? child.props.children
      : Array.isArray(child.props.children)
        ? child.props.children
            .filter((part): part is string => typeof part === 'string')
            .join('')
        : '';
  const code = rawCode.replace(/\n$/u, '');
  const langMatch = /language-([\w-]+)/u.exec(child.props.className ?? '');
  const language = langMatch?.[1];
  return language ? { code, language } : { code };
}

const components: Components = {
  img: ({ alt }) => <span>{alt || '图片'}</span>,
  a: ({ children, href }) =>
    href?.startsWith('#') || /^https?:\/\//iu.test(href ?? '') ? (
      <a
        href={href}
        target={href?.startsWith('#') ? undefined : '_blank'}
        rel="noreferrer"
      >
        {children}
      </a>
    ) : (
      <span>{children}</span>
    ),
  pre: ({ children }) => {
    const extracted = extractCodeChild(children);
    if (!extracted) {
      return <pre>{children}</pre>;
    }
    const highlighted = highlightCode(extracted.code, extracted.language);
    return (
      <CodeBlock
        {...(extracted.language ? { language: extracted.language } : {})}
        copyText={extracted.code}
        className="my-2.5"
      >
        {highlighted !== null ? (
          <span
            className="hljs"
            dangerouslySetInnerHTML={{ __html: highlighted }}
          />
        ) : (
          extracted.code
        )}
      </CodeBlock>
    );
  },
};

export function MarkdownContent({
  text,
  className,
  label,
}: {
  text: string;
  className: string;
  label?: string;
}) {
  return (
    <article className={'markdown-content ' + className} aria-label={label}>
      <Markdown skipHtml remarkPlugins={[remarkGfm]} components={components}>
        {text}
      </Markdown>
    </article>
  );
}
