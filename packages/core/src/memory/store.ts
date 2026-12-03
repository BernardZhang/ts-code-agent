/** 作用域由调用方从可信运行环境确定。 */
export interface MemoryKey {
  readonly scopeId: string;
  readonly id: string;
}

export interface MemoryRecord extends MemoryKey {
  readonly text: string;
}

export interface IndexedMemory extends MemoryRecord {
  readonly model: string;
  readonly embedding: readonly number[];
}

export interface MemorySearchRequest {
  readonly scopeId: string;
  readonly model: string;
  readonly embedding: readonly number[];
  readonly limit: number;
  /** 可接受的最大余弦距离，范围为 0 到 2。 */
  readonly maxDistance: number;
  readonly signal?: AbortSignal;
}

export interface MemorySearchHit extends MemoryRecord {
  readonly distance: number;
}

export interface MemoryStore {
  /** 新建一条记忆。同一作用域和 ID 已存在时保留原记录。 */
  save(memory: IndexedMemory, signal?: AbortSignal): Promise<void>;
  /** 原子替换已存在的记忆。无对应记录时返回 false。 */
  update(memory: IndexedMemory, signal?: AbortSignal): Promise<boolean>;
  delete(key: MemoryKey, signal?: AbortSignal): Promise<boolean>;
  search(request: MemorySearchRequest): Promise<readonly MemorySearchHit[]>;
}
