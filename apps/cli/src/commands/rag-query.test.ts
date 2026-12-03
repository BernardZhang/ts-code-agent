import {
  ERagAnswerStatus,
  rerankCandidates,
  type GroundedAnswer,
  type HybridSearchHit,
} from '@ts-code-agent/core';
import { expect, it } from 'vitest';
import { formatRagAnswer, formatRagRetrieval } from './rag-query-output.js';

const hit: HybridSearchHit = {
  documentId: 'readme',
  sourcePath: 'README.md',
  contentHash: 'v1',
  chunk: {
    chunkId: 'reset',
    ordinal: 0,
    text: '/reset 清空会话历史。\n长期记忆可用 /forget 删除。',
    startOffset: 0,
    endOffset: 32,
    startLine: 10,
    endLine: 11,
    headingPath: ['会话命令'],
  },
  score: 0.031,
  vectorRank: 2,
};

it('展示两阶段排名、各路命中和可核对的原文预览', () => {
  const candidates = [
    hit,
    {
      ...hit,
      chunk: {
        ...hit.chunk,
        chunkId: 'other',
        text: '工具调用',
        startLine: 20,
        endLine: 20,
      },
      keywordRank: 1,
    },
  ].reverse();
  const reranked = rerankCandidates('forget', candidates);
  const output = formatRagRetrieval(candidates, reranked);
  expect(output).toContain('融合候选（2）');
  expect(output).toContain('重排结果（2）');
  expect(output).toContain('README.md:10-11');
  expect(output).toContain('#1  ↑1  README.md:10-11');
  expect(output).toMatch(/Vector +Keyword +Rerank +Score +Source/);
  expect(output).toMatch(/2 +2 +— +1 +0\.031000 +README\.md:10-11/);
  expect(output.indexOf('重排结果')).toBeLessThan(output.indexOf('融合候选'));
  expect(output.match(/\/forget 删除/gu)).toHaveLength(1);
  expect(output).toContain('/forget 删除');
});

it('可读回答展示实际引用位置，空召回有清楚的结果', () => {
  const result: GroundedAnswer = {
    status: ERagAnswerStatus.ANSWERED,
    answer: '使用 /forget 删除。[S1]',
    estimatedInputTokens: 120,
    issues: [],
    citations: [
      {
        id: 'S1',
        documentId: hit.documentId,
        sourcePath: hit.sourcePath,
        contentHash: hit.contentHash,
        chunkId: hit.chunk.chunkId,
        startOffset: hit.chunk.startOffset,
        endOffset: hit.chunk.endOffset,
        startLine: hit.chunk.startLine,
        endLine: hit.chunk.endLine,
        headingPath: hit.chunk.headingPath,
      },
    ],
  };
  expect(formatRagAnswer(result)).toContain('使用 /forget 删除。[S1]');
  expect(formatRagAnswer(result)).toContain('[S1] README.md:10-11');
  expect(formatRagRetrieval([], [])).toContain('融合候选（0）');
  expect(formatRagRetrieval([], [])).toContain('重排结果（0）');
});
