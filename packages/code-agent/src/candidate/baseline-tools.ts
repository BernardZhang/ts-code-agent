import { createHash } from 'node:crypto';
import { z } from 'zod';
import {
  buildPrefixTable,
  ESearchIncompleteReason,
} from '../tools/search-code.js';

const path = z.string().min(1).max(4096);
const positive = z.number().int().positive();
export const readSchema = z.strictObject({
  path,
  startLine: positive.optional(),
  endLine: positive.optional(),
  startColumn: positive.optional(),
});
export const searchSchema = z.strictObject({
  query: z
    .string()
    .min(1)
    .max(16384)
    .refine((value) => !value.includes('\0')),
  prefix: z.string().max(4096).optional(),
  cursor: z.string().max(16384).optional(),
});
export const patchSchema = z.strictObject({
  path,
  expectedBlob: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u),
  replacements: z
    .array(
      z.strictObject({
        oldText: z.string().min(1).max(65536),
        newText: z.string().max(65536),
      }),
    )
    .min(1)
    .max(20),
});
const cursorSchema = z.strictObject({
  hash: z.string(),
  path,
  offset: z.number().int().nonnegative(),
});

export function readLines(
  source: string,
  range: Omit<z.infer<typeof readSchema>, 'path'>,
  limit = 12 * 1024,
) {
  const lines = source.split(/\r?\n/u);
  const startLine = range.startLine ?? 1;
  const endLine = range.endLine ?? startLine + 99;
  if (
    startLine > lines.length ||
    endLine < startLine ||
    endLine - startLine >= 200
  ) {
    throw new RangeError('Invalid line range');
  }
  let text = '';
  let nextLine: number | null = null;
  let nextColumn: number | null = null;
  let bytes = 0;
  for (let line = startLine; line <= Math.min(lines.length, endLine); line++) {
    const content = lines[line - 1]!;
    const offset = line === startLine ? (range.startColumn ?? 1) - 1 : 0;
    if (
      offset > content.length ||
      /^[\uDC00-\uDFFF]/u.test(content.slice(offset))
    ) {
      throw new RangeError('Invalid column');
    }
    const header = (text ? '\n' : '') + line + ' | ';
    if (bytes + Buffer.byteLength(header) + 4 > limit) {
      nextLine = line;
      break;
    }
    text += header;
    bytes += Buffer.byteLength(header);
    let column = offset;
    for (const char of content.slice(offset)) {
      const size = Buffer.byteLength(char);
      if (bytes + size > limit) {
        nextLine = line;
        nextColumn = column + 1;
        break;
      }
      text += char;
      bytes += size;
      column += char.length;
    }
    if (nextLine) {
      break;
    }
    if (line === endLine && line < lines.length) {
      nextLine = line + 1;
    }
  }
  return {
    text,
    startLine,
    endLine: nextLine
      ? nextLine - (nextColumn ? 0 : 1)
      : Math.min(endLine, lines.length),
    nextLine,
    nextColumn,
  };
}

export async function searchBaseline(
  paths: ReadonlyMap<string, string>,
  read: (path: string) => Promise<string>,
  input: z.infer<typeof searchSchema>,
  signal: AbortSignal,
  tree: string,
  limit = 12 * 1024,
) {
  const query = input.query.replace(/\r\n/gu, '\n');
  const prefix = input.prefix ?? '';
  const hash = createHash('sha256')
    .update(JSON.stringify([tree, query, prefix]))
    .digest('hex');
  const cursor = input.cursor
    ? cursorSchema.parse(
        JSON.parse(Buffer.from(input.cursor, 'base64url').toString('utf8')),
      )
    : undefined;
  if (cursor && (cursor.hash !== hash || !paths.has(cursor.path))) {
    throw new Error('Invalid search cursor');
  }
  const table = buildPrefixTable(query);
  const matches: {
    path: string;
    line: number;
    column: number;
    content: string;
  }[] = [];
  const reasons = new Set<ESearchIncompleteReason>();
  let files = 0;
  let bytes = 0;
  let outputBytes = 0;
  const page = (
    path: string,
    offset: number,
    reason: ESearchIncompleteReason,
  ) => ({
    matches,
    truncated: true,
    incompleteReasons: [...reasons, reason],
    nextCursor: Buffer.from(JSON.stringify({ hash, path, offset })).toString(
      'base64url',
    ),
  });
  for (const path of [...paths.keys()].sort()) {
    signal.throwIfAborted();
    if (!path.startsWith(prefix) || (cursor && path < cursor.path)) {
      continue;
    }
    if (files++ >= 200) {
      return page(path, 0, ESearchIncompleteReason.FILE_LIMIT);
    }
    let text: string;
    try {
      text = await read(path);
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof TypeError) {
        reasons.add(ESearchIncompleteReason.INVALID_UTF8);
        continue;
      }
      throw error;
    }
    bytes += Buffer.byteLength(text);
    if (bytes > 16 * 1024 * 1024) {
      return page(path, 0, ESearchIncompleteReason.BYTE_LIMIT);
    }
    text = text.replace(/\r\n/gu, '\n');
    let found = 0;
    let line = 1;
    let lineStart = 0;
    const offset = cursor?.path === path ? cursor.offset : 0;
    if (offset > text.length) {
      throw new Error('Invalid search position');
    }
    for (let i = 0; i < text.length; i++) {
      if (i % 4096 === 0) {
        signal.throwIfAborted();
      }
      while (found && query[found] !== text[i]) {
        found = table[found - 1] ?? 0;
      }
      if (query[found] === text[i]) {
        found++;
      }
      if (found === query.length) {
        const index = i - query.length + 1;
        found = table[found - 1] ?? 0;
        if (index < offset) {
          continue;
        }
        while (lineStart < index) {
          const end = text.indexOf('\n', lineStart);
          if (end < 0 || end >= index) {
            break;
          }
          line++;
          lineStart = end + 1;
        }
        const match = {
          path,
          line,
          column: index - lineStart + 1,
          content: query.slice(0, 240),
        };
        outputBytes += Buffer.byteLength(JSON.stringify(match)) + 1;
        if (outputBytes > limit || matches.length === 50) {
          return page(path, index, ESearchIncompleteReason.MATCH_LIMIT);
        }
        matches.push(match);
      }
    }
  }
  return {
    matches,
    truncated: reasons.size > 0,
    incompleteReasons: [...reasons],
    nextCursor: null,
  };
}

export function replaceBlocks(
  source: string,
  blocks: z.infer<typeof patchSchema>['replacements'],
) {
  const ranges = blocks
    .map(({ oldText, newText }) => {
      const start = source.indexOf(oldText);
      if (start < 0 || source.indexOf(oldText, start + 1) >= 0) {
        throw new Error('Missing or ambiguous replacement');
      }
      return { start, end: start + oldText.length, newText };
    })
    .sort((a, b) => b.start - a.start);
  let previous = source.length;
  let result = source;
  for (const { start, end, newText } of ranges) {
    if (end > previous) {
      throw new Error('Overlapping replacements');
    }
    result = result.slice(0, start) + newText + result.slice(end);
    previous = start;
  }
  return result;
}
