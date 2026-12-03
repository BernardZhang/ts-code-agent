import {
  OllamaEmbeddingProvider,
  OllamaProvider,
  estimateMessageTokens,
} from '@ts-code-agent/adapters';
import {
  generateGroundedAnswer,
  hybridSearch,
  rerankCandidates,
  ERagAnswerStatus,
} from '@ts-code-agent/core';
import type { Config } from '../config.js';
import type { EmbeddingConfig } from '../embedding-config.js';
import type { HybridSearchDemoOptions } from './hybrid-search.js';
import { createVectorStore } from './vector-demo.js';
import { rewriteRetrievalQuery } from './rag-query-rewrite.js';
import { formatRagAnswer, formatRagRetrieval } from './rag-query-output.js';

const RESERVED_OUTPUT_TOKENS = 1024;
const RERANK_CANDIDATE_LIMIT = 20;

export interface RagQueryOptions extends HybridSearchDemoOptions {
  readonly explain?: boolean;
  readonly rewriteQuery?: boolean;
  readonly json?: boolean;
}

export async function ragQuery(
  question: string,
  options: RagQueryOptions,
  config: Config,
  embeddingConfig: EmbeddingConfig,
  signal: AbortSignal,
): Promise<void> {
  const store = createVectorStore(embeddingConfig);
  const provider = new OllamaProvider(config);
  let query = question;
  let terms = options.keywords;
  if (options.rewriteQuery && !terms) {
    try {
      ({ query, terms } = await rewriteRetrievalQuery(
        question,
        provider,
        {
          model: config.model,
          contextLength: config.contextLength,
        },
        signal,
      ));
      if (options.explain) {
        process.stderr.write(`检索改写  ${JSON.stringify(query)}\n`);
      }
    } catch {
      signal.throwIfAborted();
      process.stderr.write('检索改写失败，使用原问题继续。\n');
    }
  }
  const candidates = await hybridSearch(
    {
      query,
      limit: RERANK_CANDIDATE_LIMIT,
      corpusId: options.corpusId,
      model: embeddingConfig.model,
      signal,
      ...(terms ? { terms } : {}),
      filter: {
        ...(options.sourcePath !== undefined
          ? { sourcePath: options.sourcePath }
          : {}),
        ...(options.documentId !== undefined
          ? { documentId: options.documentId }
          : {}),
      },
    },
    new OllamaEmbeddingProvider(embeddingConfig),
    store,
  );
  const reranked = rerankCandidates(question, candidates, {
    ...(terms ? { terms } : {}),
    signal,
  });
  try {
    const result = await generateGroundedAnswer(
      question,
      reranked,
      {
        model: config.model,
        contextLength: config.contextLength,
        reservedOutputTokens: RESERVED_OUTPUT_TOKENS,
        think: config.think,
        estimateMessageTokens,
        signal,
      },
      provider,
    );
    if (options.json) {
      process.stdout.write(
        JSON.stringify({
          ...result,
          retrievalQuery: query,
          fusion: candidates.map(
            ({ sourcePath, chunk, vectorRank, keywordRank, score }, index) => ({
              sourcePath,
              startLine: chunk.startLine,
              endLine: chunk.endLine,
              rank: index + 1,
              vectorRank,
              keywordRank,
              score,
            }),
          ),
          citedEvidence: result.citations.map((citation) => ({
            id: citation.id,
            text:
              reranked.find(
                ({ documentId, chunk }) =>
                  documentId === citation.documentId &&
                  chunk.chunkId === citation.chunkId,
              )?.chunk.text ?? '',
          })),
          reranking: reranked.map(
            ({
              sourcePath,
              chunk,
              originalRank,
              rank,
              coverage,
              matchedTerms,
              headingMatches,
            }) => ({
              sourcePath,
              startLine: chunk.startLine,
              endLine: chunk.endLine,
              headingPath: chunk.headingPath,
              originalRank,
              rank,
              coverage,
              matchedTerms,
              headingMatches,
            }),
          ),
        }) + '\n',
      );
    } else {
      process.stdout.write(formatRagAnswer(result));
    }
    if (result.status === ERagAnswerStatus.INVALID_CITATIONS) {
      process.exitCode = 1;
    }
  } finally {
    if (options.explain) {
      process.stderr.write('\n' + formatRagRetrieval(candidates, reranked));
    }
  }
}
