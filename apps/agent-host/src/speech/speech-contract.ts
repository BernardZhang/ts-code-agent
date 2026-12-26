import { z } from 'zod';

export enum SpeechEngineStatus {
  UNINITIALIZED = 'uninitialized',
  LOADING = 'loading',
  READY = 'ready',
  UNAVAILABLE = 'unavailable',
  ERROR = 'error',
}

export enum SpeechErrorCode {
  INVALID_AUDIO = 'invalid_audio',
  TOO_LARGE = 'too_large',
  TOO_LONG = 'too_long',
  BUSY = 'busy',
  MODEL_UNAVAILABLE = 'model_unavailable',
  CANCELLED = 'cancelled',
  TRANSCRIBE_FAILED = 'transcribe_failed',
}

export enum SpeechAudioFormat {
  WAV = 'wav',
  PCM_S16LE = 'pcm_s16le',
}

export const SPEECH_SAMPLE_RATE = 16_000;
export const SPEECH_MAX_DURATION_SECONDS = 60;
export const SPEECH_MAX_SAMPLES =
  SPEECH_SAMPLE_RATE * SPEECH_MAX_DURATION_SECONDS;
export const SPEECH_MAX_AUDIO_BYTES = 10 * 1024 * 1024;
export const SPEECH_DEFAULT_MODEL_ID = 'onnx-community/whisper-base';

export const SPEECH_STATUS_PATH = '/speech/status';
export const SPEECH_TRANSCRIBE_PATH = '/speech/transcribe';

export const speechStatusResponseSchema = z.strictObject({
  status: z.enum(SpeechEngineStatus),
  modelId: z.string().min(1).max(256),
  progress: z.number().min(0).max(100).nullable(),
  detail: z.string().max(1024).nullable(),
});

export type SpeechStatusResponse = z.infer<typeof speechStatusResponseSchema>;

export const speechTranscribeRequestSchema = z.strictObject({
  audioBase64: z.string().min(1),
  format: z.enum(SpeechAudioFormat).default(SpeechAudioFormat.WAV),
  language: z.string().min(1).max(32).optional(),
});

export type SpeechTranscribeRequest = z.infer<
  typeof speechTranscribeRequestSchema
>;

export const speechTranscribeResponseSchema = z.strictObject({
  text: z.string(),
  elapsedMs: z.number().int().nonnegative(),
});

export type SpeechTranscribeResponse = z.infer<
  typeof speechTranscribeResponseSchema
>;

export const speechFailureSchema = z.strictObject({
  code: z.enum(SpeechErrorCode),
  detail: z.string().max(1024),
});

export type SpeechFailure = z.infer<typeof speechFailureSchema>;

export function isSpeechRoute(method: string, path: string): boolean {
  const normalized = path.startsWith('/api/') ? path.slice(4) : path;
  return (
    (method === 'GET' && normalized === SPEECH_STATUS_PATH) ||
    (method === 'POST' && normalized === SPEECH_TRANSCRIBE_PATH)
  );
}

export function isSpeechTranscribeRoute(method: string, path: string): boolean {
  const normalized = path.startsWith('/api/') ? path.slice(4) : path;
  return method === 'POST' && normalized === SPEECH_TRANSCRIBE_PATH;
}
