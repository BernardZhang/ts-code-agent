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

  async save(id: string, text: string, signal: AbortSignal): Promise<void> {
    const record = await this.index(id, text, signal);
    await this.store.save(record, signal);
  }

  async update(
    id: string,
    text: string,
    signal: AbortSignal,
  ): Promise<boolean> {
    const record = await this.index(id, text, signal);
    return this.store.update(record, signal);
  }

  delete(id: string, signal: AbortSignal): Promise<boolean> {
    return this.store.delete({ scopeId: this.scopeId, id }, signal);
  }

  async recall(
    text: string,
    signal: AbortSignal,
  ): Promise<readonly MemorySearchHit[]> {
    return this.store.search({
      ...(await this.embed(text, signal)),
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
  ): Promise<IndexedMemory> {
    if (!text.trim() || text.length > MAX_TEXT_LENGTH) {
      throw new RangeError(`记忆内容必须为 1 到 ${MAX_TEXT_LENGTH} 字符。`);
    }
    return {
      ...(await this.embed(text, signal)),
      scopeId: this.scopeId,
      id,
      text,
    };
  }

  private async embed(text: string, signal: AbortSignal) {
    signal.throwIfAborted();
    const result = await this.provider.embed({
      model: this.model,
      texts: [text],
      signal,
    });
    signal.throwIfAborted();
    const embedding = result.embeddings[0];
    if (result.embeddings.length !== 1 || !embedding?.length) {
      throw new Error('记忆向量化必须返回一个非空向量。');
    }
    return { model: result.model, embedding };
  }
}
