import { extname } from 'node:path';
import type { ToolDefinition, ToolExecutionContext } from '@ts-code-agent/core';
import { z } from 'zod';
import {
  createListDirectoryTool,
  EDirectoryEntryType,
} from './list-directory.js';
import { createReadFileTool } from './read-file.js';

export const EXPLORE_REPOSITORY_TOOL_NAME = 'explore_repository';
const MAX_INDEX_ENTRIES = 200;
const MAX_MATCHES = 15;
const SOURCE_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.mts',
  '.cts',
]);
const declaration =
  /^\s*(?:(?:export|default|declare|abstract|async)\s+)*(?:function\*?|class|interface|type|enum|const|let|var)\s+([$\w]+)(?![$\w])/u;
const inputSchema = z.strictObject({
  path: z.string().min(1).max(512),
  symbol: z
    .string()
    .regex(/^[$A-Z_a-z][$\w]*$/u)
    .max(128)
    .optional(),
});

export class RepositoryExplorer {
  private readonly list;
  private readonly read;

  constructor(rootPath: string) {
    this.list = createListDirectoryTool({
      rootPath,
      maxEntryCount: MAX_INDEX_ENTRIES,
    });
    this.read = createReadFileTool({ rootPath, maxBytes: 32 * 1024 });
  }

  async explore(
    input: z.infer<typeof inputSchema>,
    context: ToolExecutionContext,
  ) {
    const index = await this.list.execute({ path: input.path }, context);
    const files = index.entries.filter(
      (entry) => entry.type === EDirectoryEntryType.FILE,
    );
    if (!input.symbol) {
      // Limit returned names separately from the index scan.
      return {
        files: files.slice(0, 30).map(({ path }) => path),
        partial: index.truncated || files.length > 30,
      };
    }

    const matches: { path: string; line: number }[] = [];
    let partial = index.truncated;
    for (const file of files) {
      context.signal.throwIfAborted();
      if (!SOURCE_EXTENSIONS.has(extname(file.path))) {
        continue;
      }
      let text;
      try {
        text = await this.read.execute({ path: file.path }, context);
      } catch {
        context.signal.throwIfAborted();
        partial = true;
        continue;
      }
      partial ||= text.truncated;
      const lines = text.content.split('\n');
      for (const [index, line] of lines.entries()) {
        if (declaration.exec(line)?.[1] !== input.symbol) {
          continue;
        }
        if (matches.length === MAX_MATCHES) {
          return { matches, partial: true };
        }
        matches.push({ path: text.path, line: index + 1 });
      }
    }
    return { matches, partial };
  }
}

export function createRepositoryExplorerTool(
  rootPath: string,
): ToolDefinition<z.infer<typeof inputSchema>, unknown> {
  const explorer = new RepositoryExplorer(rootPath);
  return {
    name: EXPLORE_REPOSITORY_TOOL_NAME,
    description:
      '索引目录文件或按名称查找 JS/TS 声明候选。partial 为 true 时结果不完整；读取对应文件确认。',
    parameters: z.toJSONSchema(inputSchema),
    inputSchema,
    execute: (input, context) => explorer.explore(input, context),
  };
}
