import { BudgetError, type BudgetManager } from '../budget/manager.js';
import type { EmbeddingProvider } from '../embedding/provider.js';
import type { IndexedMemory, MemorySearchHit, MemoryStore } from './store.js';

const LIMIT = 3;
const MAX_DISTANCE = 0.4;
const MAX_TEXT_LENGTH = 500;

export class RetrievalMemory {
  constructor(
    private readonly store: MemoryStore,
    private readonly provider: EmbeddingProvider,
    private readonly model: string,
    private readonly scopeId: string,
  ) {}

  async save(
    id: string,
    text: string,
    signal: AbortSignal,
    budget?: BudgetManager,
  ): Promise<void> {
    const record = await this.index(id, text, signal, budget);
    await this.store.save(record, signal);
  }

  async update(
    id: string,
    text: string,
    signal: AbortSignal,
    budget?: BudgetManager,
  ): Promise<boolean> {
    const record = await this.index(id, text, signal, budget);
    return this.store.update(record, signal);
  }

  delete(id: string, signal: AbortSignal): Promise<boolean> {
    return this.store.delete({ scopeId: this.scopeId, id }, signal);
  }

  async recall(
    text: string,
    signal: AbortSignal,
    budget?: BudgetManager,
  ): Promise<readonly MemorySearchHit[]> {
    return this.store.search({
      ...(await this.embed(text, signal, budget)),
      scopeId: this.scopeId,
      limit: LIMIT,
      maxDistance: MAX_DISTANCE,
      signal,
    });
  }

  private async index(
    id: string,
    text: string,
    signal: AbortSignal,
    budget?: BudgetManager,
  ): Promise<IndexedMemory> {
    if (!text.trim() || text.length > MAX_TEXT_LENGTH) {
      throw new RangeError(`记忆内容必须为 1 到 ${MAX_TEXT_LENGTH} 字符。`);
    }
    return {
      ...(await this.embed(text, signal, budget)),
      scopeId: this.scopeId,
      id,
      text,
    };
  }

  private async embed(
    text: string,
    signal: AbortSignal,
    budget?: BudgetManager,
  ) {
    signal.throwIfAborted();
    // UTF-8 byte length is a conservative heuristic, not a tokenizer.
    const reason = budget?.admit({
      input: new TextEncoder().encode(text).length,
      output: 0,
    });
    if (reason) {
      throw new BudgetError(reason);
    }
    let result;
    try {
      result = await this.provider.embed({
        model: this.model,
        texts: [text],
        signal,
      });
    } catch (error) {
      budget?.settle({});
      const exhausted = budget?.exceeded();
      if (exhausted && !signal.aborted) {
        throw new BudgetError(exhausted);
      }
      throw error;
    }
    budget?.settle({
      ...(result.inputTokens === undefined
        ? {}
        : { inputTokens: result.inputTokens }),
      outputTokens: 0,
    });
    const exhausted = budget?.exceeded();
    if (exhausted) {
      throw new BudgetError(exhausted);
    }
    signal.throwIfAborted();
    const embedding = result.embeddings[0];
    if (result.embeddings.length !== 1 || !embedding?.length) {
      throw new Error('记忆向量化必须返回一个非空向量。');
    }
    return { model: result.model, embedding };
  }
}
