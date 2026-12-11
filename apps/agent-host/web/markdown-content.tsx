import React from 'react';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import './markdown-content.css';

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
