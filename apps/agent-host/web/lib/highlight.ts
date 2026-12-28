import hljs from 'highlight.js/lib/core';
import bash from 'highlight.js/lib/languages/bash';
import css from 'highlight.js/lib/languages/css';
import java from 'highlight.js/lib/languages/java';
import javascript from 'highlight.js/lib/languages/javascript';
import json from 'highlight.js/lib/languages/json';
import markdown from 'highlight.js/lib/languages/markdown';
import python from 'highlight.js/lib/languages/python';
import sql from 'highlight.js/lib/languages/sql';
import typescript from 'highlight.js/lib/languages/typescript';
import xml from 'highlight.js/lib/languages/xml';
import yaml from 'highlight.js/lib/languages/yaml';

hljs.registerLanguage('javascript', javascript);
hljs.registerLanguage('typescript', typescript);
hljs.registerLanguage('python', python);
hljs.registerLanguage('java', java);
hljs.registerLanguage('xml', xml);
hljs.registerLanguage('json', json);
hljs.registerLanguage('bash', bash);
hljs.registerLanguage('css', css);
hljs.registerLanguage('yaml', yaml);
hljs.registerLanguage('sql', sql);
hljs.registerLanguage('markdown', markdown);

const EXTENSION_TO_LANGUAGE = new Map<string, string>([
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
  ['html', 'xml'],
  ['htm', 'xml'],
  ['xml', 'xml'],
  ['svg', 'xml'],
  ['json', 'json'],
  ['jsonc', 'json'],
  ['sh', 'bash'],
  ['bash', 'bash'],
  ['zsh', 'bash'],
  ['shell', 'bash'],
  ['css', 'css'],
  ['yml', 'yaml'],
  ['yaml', 'yaml'],
  ['sql', 'sql'],
  ['md', 'markdown'],
  ['markdown', 'markdown'],
]);

export function resolveHighlightLanguage(
  hint?: string | null,
): string | undefined {
  if (!hint) {
    return undefined;
  }
  const normalized = hint.trim().toLowerCase();
  if (!normalized) {
    return undefined;
  }
  if (hljs.getLanguage(normalized)) {
    return normalized;
  }
  return EXTENSION_TO_LANGUAGE.get(normalized);
}

export function detectLanguageFromPath(path: string): string | undefined {
  const name = path.split('/').at(-1) ?? '';
  const dot = name.lastIndexOf('.');
  if (dot === -1) {
    return undefined;
  }
  return resolveHighlightLanguage(name.slice(dot + 1));
}

export function highlightCode(
  code: string,
  language?: string | null,
): string | null {
  const resolved = resolveHighlightLanguage(language);
  if (!resolved) {
    return null;
  }
  try {
    return hljs.highlight(code, {
      language: resolved,
      ignoreIllegals: true,
    }).value;
  } catch {
    return null;
  }
}
