import { json, type TaskHostResponse } from '../task-service.js';
import {
  SPEECH_MAX_AUDIO_BYTES,
  SPEECH_STATUS_PATH,
  SPEECH_TRANSCRIBE_PATH,
  SpeechErrorCode,
  speechTranscribeRequestSchema,
} from './speech-contract.js';
import {
  decodeAudioToPcmFloat32,
  SpeechProviderError,
  type SpeechProvider,
} from './speech-provider.js';

function statusForSpeechError(code: SpeechErrorCode): number {
  switch (code) {
    case SpeechErrorCode.INVALID_AUDIO:
      return 400;
    case SpeechErrorCode.TOO_LARGE:
    case SpeechErrorCode.TOO_LONG:
      return 413;
    case SpeechErrorCode.BUSY:
      return 409;
    case SpeechErrorCode.MODEL_UNAVAILABLE:
      return 503;
    case SpeechErrorCode.CANCELLED:
      return 499;
    case SpeechErrorCode.TRANSCRIBE_FAILED:
      return 500;
  }
}

function speechError(code: SpeechErrorCode, detail: string): TaskHostResponse {
  return json(statusForSpeechError(code), { code, detail });
}

export async function speechRoutes(
  provider: SpeechProvider,
  method: string,
  path: string,
  contentType?: string,
  body?: string,
  signal?: AbortSignal,
): Promise<TaskHostResponse | null> {
  const normalized = path.startsWith('/api/') ? path.slice(4) : path;

  if (method === 'GET' && normalized === SPEECH_STATUS_PATH) {
    return json(200, provider.status());
  }

  if (method === 'POST' && normalized === SPEECH_TRANSCRIBE_PATH) {
    if (contentType !== 'application/json') {
      return speechError(
        SpeechErrorCode.INVALID_AUDIO,
        'Speech transcription requires application/json content type.',
      );
    }
    if (body === undefined) {
      return speechError(
        SpeechErrorCode.TOO_LARGE,
        `Speech audio payload exceeds ${SPEECH_MAX_AUDIO_BYTES} UTF-8 bytes.`,
      );
    }
    if (Buffer.byteLength(body, 'utf8') > SPEECH_MAX_AUDIO_BYTES) {
      return speechError(
        SpeechErrorCode.TOO_LARGE,
        `Speech audio payload exceeds ${SPEECH_MAX_AUDIO_BYTES} UTF-8 bytes.`,
      );
    }

    let rawJson: unknown;
    try {
      rawJson = JSON.parse(body);
    } catch {
      return speechError(
        SpeechErrorCode.INVALID_AUDIO,
        'Malformed JSON in speech transcription request.',
      );
    }

    const parsed = speechTranscribeRequestSchema.safeParse(rawJson);
    if (!parsed.success) {
      return speechError(
        SpeechErrorCode.INVALID_AUDIO,
        'Invalid speech transcription request payload.',
      );
    }

    try {
      const pcm = decodeAudioToPcmFloat32(
        parsed.data.audioBase64,
        parsed.data.format,
      );
      const result = await provider.transcribe(pcm, {
        ...(parsed.data.language ? { language: parsed.data.language } : {}),
        ...(signal ? { signal } : {}),
      });
      return json(200, result);
    } catch (cause) {
      if (cause instanceof SpeechProviderError) {
        return speechError(cause.code, cause.message);
      }
      return speechError(
        SpeechErrorCode.TRANSCRIBE_FAILED,
        cause instanceof Error ? cause.message : 'Speech transcription failed.',
      );
    }
  }

  return null;
}
