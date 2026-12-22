import { randomUUID } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { z } from 'zod';
import {
  WORKFLOW_CHECKPOINT_VERSION,
  WorkflowTaskStatus,
  type CheckpointStore,
  type WorkflowCheckpoint,
} from '@ts-code-agent/core';

const resultSchema = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal(WorkflowTaskStatus.SUCCEEDED),
    output: z.json(),
  }),
  z.strictObject({
    status: z.literal(WorkflowTaskStatus.FAILED),
    error: z.string(),
  }),
  z.strictObject({ status: z.literal(WorkflowTaskStatus.SKIPPED) }),
  z.strictObject({ status: z.literal(WorkflowTaskStatus.DENIED) }),
  z.strictObject({
    status: z.literal(WorkflowTaskStatus.BLOCKED),
    dependencies: z.array(z.string()),
  }),
]);
const checkpointSchema = z.strictObject({
  version: z.literal(WORKFLOW_CHECKPOINT_VERSION),
  graphKey: z.string().min(1),
  entries: z.array(z.tuple([z.string().min(1), resultSchema])),
  runningTask: z.string().min(1).optional(),
});

export class FileCheckpointStore implements CheckpointStore {
  constructor(private readonly path: string) {}

  async load(): Promise<WorkflowCheckpoint | undefined> {
    let text: string;
    try {
      text = await readFile(this.path, 'utf8');
    } catch (error) {
      if (
        error instanceof Error &&
        'code' in error &&
        error.code === 'ENOENT'
      ) {
        return undefined;
      }
      throw error;
    }
    const { runningTask, ...checkpoint } = checkpointSchema.parse(
      JSON.parse(text),
    );
    return {
      ...checkpoint,
      ...(runningTask === undefined ? {} : { runningTask }),
    };
  }

  async save(checkpoint: WorkflowCheckpoint): Promise<void> {
    const text = JSON.stringify(checkpointSchema.parse(checkpoint));
    const temporary = `${this.path}.${randomUUID()}.tmp`;
    await writeFile(temporary, text, { flag: 'wx', mode: 0o600 }).catch(
      async (error: unknown) => {
        if (
          !(
            error instanceof Error &&
            'code' in error &&
            error.code === 'EEXIST'
          )
        ) {
          await rm(temporary, { force: true });
        }
        throw error;
      },
    );
    try {
      await rename(temporary, this.path);
    } finally {
      await rm(temporary, { force: true });
    }
  }
}
