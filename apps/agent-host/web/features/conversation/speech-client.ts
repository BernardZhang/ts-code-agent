import {
  SPEECH_MAX_AUDIO_BYTES,
  SPEECH_STATUS_PATH,
  SPEECH_TRANSCRIBE_PATH,
  SpeechErrorCode,
  speechFailureSchema,
  speechStatusResponseSchema,
  speechTranscribeResponseSchema,
  type SpeechStatusResponse,
  type SpeechTranscribeRequest,
  type SpeechTranscribeResponse,
} from '../../../src/ui-contract.js';
import type { HostTransport } from '../../api/transports/transport.js';

export class SpeechRequestError extends Error {
  readonly code: SpeechErrorCode;
  readonly status: number;

  constructor(code: SpeechErrorCode, message: string, status: number) {
    super(message);
    this.name = 'SpeechRequestError';
    this.code = code;
    this.status = status;
  }
}

const SPEECH_ERROR_MESSAGES: Record<SpeechErrorCode, string> = {
  [SpeechErrorCode.INVALID_AUDIO]: '音频格式无效，请重新录音。',
  [SpeechErrorCode.TOO_LARGE]: '录音体积超出上限（10 MiB），请缩短录音时长。',
  [SpeechErrorCode.TOO_LONG]: '单段录音最长支持 60 秒。',
  [SpeechErrorCode.BUSY]: '语音引擎正忙，请稍后再试。',
  [SpeechErrorCode.MODEL_UNAVAILABLE]:
    '离线语音模型暂不可用，请检查本地网络或重试。',
  [SpeechErrorCode.CANCELLED]: '语音转写已取消。',
  [SpeechErrorCode.TRANSCRIBE_FAILED]: '语音转写失败，请重试。',
};

function parseSpeechError(status: number, rawBody: string): SpeechRequestError {
  try {
    const parsed = speechFailureSchema.safeParse(JSON.parse(rawBody));
    if (parsed.success) {
      return new SpeechRequestError(
        parsed.data.code,
        SPEECH_ERROR_MESSAGES[parsed.data.code] ?? parsed.data.detail,
        status,
      );
    }
  } catch {
    // Fall through to generic error mapping.
  }
  const fallbackCode =
    status === 413
      ? SpeechErrorCode.TOO_LARGE
      : status === 409
        ? SpeechErrorCode.BUSY
        : status === 503
          ? SpeechErrorCode.MODEL_UNAVAILABLE
          : SpeechErrorCode.TRANSCRIBE_FAILED;
  return new SpeechRequestError(
    fallbackCode,
    SPEECH_ERROR_MESSAGES[fallbackCode],
    status,
  );
}

export interface SpeechClient {
  getStatus(signal?: AbortSignal): Promise<SpeechStatusResponse>;
  transcribe(
    input: SpeechTranscribeRequest,
    signal?: AbortSignal,
  ): Promise<SpeechTranscribeResponse>;
}

export function createSpeechClient(transport: HostTransport): SpeechClient {
  return {
    async getStatus(signal?: AbortSignal): Promise<SpeechStatusResponse> {
      const response = await transport.request(SPEECH_STATUS_PATH, {
        method: 'GET',
        signal,
      });
      if (response.status >= 400) {
        throw parseSpeechError(response.status, response.body);
      }
      return speechStatusResponseSchema.parse(JSON.parse(response.body));
    },

    async transcribe(
      input: SpeechTranscribeRequest,
      signal?: AbortSignal,
    ): Promise<SpeechTranscribeResponse> {
      const body = JSON.stringify(input);
      if (new TextEncoder().encode(body).byteLength > SPEECH_MAX_AUDIO_BYTES) {
        throw new SpeechRequestError(
          SpeechErrorCode.TOO_LARGE,
          SPEECH_ERROR_MESSAGES[SpeechErrorCode.TOO_LARGE],
          413,
        );
      }
      const response = await transport.request(SPEECH_TRANSCRIBE_PATH, {
        method: 'POST',
        body,
        signal,
      });
      if (response.status >= 400) {
        throw parseSpeechError(response.status, response.body);
      }
      return speechTranscribeResponseSchema.parse(JSON.parse(response.body));
    },
  };
}
