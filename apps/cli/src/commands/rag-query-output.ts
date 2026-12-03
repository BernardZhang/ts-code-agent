import {
  ERagAnswerStatus,
  type GroundedAnswer,
  type HybridSearchHit,
  type RerankedHit,
} from '@ts-code-agent/core';

const PREVIEW_LENGTH = 72;
const STATUS_LABELS: Record<ERagAnswerStatus, string> = {
  [ERagAnswerStatus.ANSWERED]: '已回答',
  [ERagAnswerStatus.INSUFFICIENT_EVIDENCE]: '证据不足',
  [ERagAnswerStatus.INVALID_CITATIONS]: '引用校验失败',
};

function singleLine(text: string): string {
  return text.replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim();
}

function location(
  sourcePath: string,
  startLine: number,
  endLine: number,
): string {
  const lines =
    startLine === endLine ? String(startLine) : `${startLine}-${endLine}`;
  return `${sourcePath.replace(/[\p{Cc}\p{Cf}]/gu, '�')}:${lines}`;
}

function evidencePreview(hit: RerankedHit): string {
  let preview = '';
  let bestMatches = -1;
  for (const line of hit.chunk.text.split('\n')) {
    const content = singleLine(line);
    if (!content) {
      continue;
    }
    const lower = content.toLowerCase();
    const matches = hit.matchedTerms.filter((term) =>
      lower.includes(term),
    ).length;
    if (matches > bestMatches) {
      preview = content;
      bestMatches = matches;
    }
  }
  return preview.length > PREVIEW_LENGTH
    ? preview.slice(0, PREVIEW_LENGTH) + '…'
    : preview;
}

export function formatRagRetrieval(
  candidates: readonly HybridSearchHit[],
  reranked: readonly RerankedHit[],
): string {
  const lines = [`重排结果（${reranked.length}）`];
  const ranksByOriginalRank = new Map<number, number>();
  for (const hit of reranked) {
    ranksByOriginalRank.set(hit.originalRank, hit.rank);
    const { startLine, endLine } = hit.chunk;
    const change = hit.originalRank - hit.rank;
    const movement =
      change > 0 ? `↑${change}` : change < 0 ? `↓${-change}` : '—';
    const terms = hit.matchedTerms.map(singleLine).join('、') || '无';
    lines.push(
      `  #${hit.rank}  ${movement}  ${location(hit.sourcePath, startLine, endLine)}`,
      `      覆盖 ${(hit.coverage * 100).toFixed(0)}% · 标题 ${hit.headingMatches} · ${terms}`,
      `      ${evidencePreview(hit)}`,
    );
  }

  lines.push('', `融合候选（${candidates.length}）`);
  if (candidates.length) {
    const row = (
      rank: string,
      vector: string,
      keyword: string,
      rerank: string,
      score: string,
      source: string,
    ) =>
      `  ${rank.padStart(3)}  ${vector.padStart(6)}  ${keyword.padStart(7)}  ${rerank.padStart(6)}  ${score.padStart(8)}  ${source}`;

    lines.push(
      '  RRF 为融合名次，— 表示该阶段未入榜。',
      row('RRF', 'Vector', 'Keyword', 'Rerank', 'Score', 'Source'),
    );
    for (const [index, hit] of candidates.entries()) {
      const rank = index + 1;
      const { startLine, endLine } = hit.chunk;
      lines.push(
        row(
          String(rank),
          String(hit.vectorRank ?? '—'),
          String(hit.keywordRank ?? '—'),
          String(ranksByOriginalRank.get(rank) ?? '—'),
          hit.score.toFixed(6),
          location(hit.sourcePath, startLine, endLine),
        ),
      );
    }
  }
  return lines.join('\n') + '\n';
}

export function formatRagAnswer(result: GroundedAnswer): string {
  const answer = result.answer.replace(/[\p{Cc}\p{Cf}]/gu, (character) =>
    character === '\n' || character === '\t' ? character : '',
  );
  const lines = [
    `回答（${STATUS_LABELS[result.status]}，估算输入 ${result.estimatedInputTokens} tokens）`,
    answer,
  ];
  if (result.citations.length) {
    lines.push('', '答案引用');
    for (const citation of result.citations) {
      const { id, sourcePath, startLine, endLine } = citation;
      lines.push(`  [${id}] ${location(sourcePath, startLine, endLine)}`);
    }
  }
  for (const issue of result.issues) {
    lines.push(
      `  ${issue.code}${issue.citationId ? ` [${issue.citationId}]` : ''}`,
    );
  }
  return lines.join('\n') + '\n';
}
