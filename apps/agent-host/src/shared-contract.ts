import { z } from 'zod';

export enum IntentStatus {
  PENDING = 'pending',
  PUBLISHED = 'published',
  CONFLICT = 'conflict',
  WITHDRAWN = 'withdrawn',
}

export enum ExecutionMode {
  ISOLATED_REVIEW = 'isolated_review',
  DIRECT = 'direct',
}

export enum ValidationChannel {
  STATIC = 'static',
  LOCAL_SANDBOX = 'local_sandbox',
  DOCKER = 'docker',
}

export enum GrantScope {
  ONCE = 'once',
  PROJECT = 'project',
}

export const DIRECT_ARGV_BYTE_LIMIT = 2048;

export const idSchema = z.string().min(1).max(128);
export const oidSchema = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u);
export const revisionSchema = z.number().int().nonnegative();
export const inputTokensSchema = z.array(
  z.number().int().nonnegative().nullable(),
);

export function utf8ByteLength(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

export const directArgvSchema = z
  .array(z.string().min(1).max(1024))
  .min(1)
  .max(32)
  .refine(
    (argv) =>
      argv.every((item) => !item.includes('\0')) &&
      utf8ByteLength(JSON.stringify(argv)) <= DIRECT_ARGV_BYTE_LIMIT,
    { message: 'Command argv exceeds size or safety limits.' },
  );

export const directChallengeSchema = z.strictObject({
  challengeId: idSchema,
  channel: z.enum(ValidationChannel),
  argv: directArgvSchema,
  cwd: z.string().min(1),
  scriptPreview: z.string().max(4096).optional(),
  policyId: idSchema,
});

export type DirectChallenge = z.infer<typeof directChallengeSchema>;
