import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import {
  SPEECH_DEFAULT_MODEL_ID,
  SPEECH_MAX_SAMPLES,
  SpeechEngineStatus,
  SpeechErrorCode,
  type SpeechStatusResponse,
  type SpeechTranscribeResponse,
} from './speech-contract.js';
import {
  SpeechProviderError,
  type SpeechProvider,
  type SpeechTranscribeOptions,
} from './speech-provider.js';

interface AsrPipelineResult {
  text?: string;
}

interface AsrPipelineInstance {
  (
    audio: Float32Array,
    options?: Record<string, unknown>,
  ): Promise<AsrPipelineResult | AsrPipelineResult[]>;
  dispose?: () => Promise<void>;
}

interface ProgressEventLike {
  progress?: number;
  status?: string;
}

export interface WhisperLocalProviderOptions {
  readonly modelId?: string;
  readonly cacheDir?: string;
}

function raceWithSignal<T>(
  promise: Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  if (!signal) {
    return promise;
  }
  if (signal.aborted) {
    return Promise.reject(
      new SpeechProviderError(
        SpeechErrorCode.CANCELLED,
        'Speech transcription was cancelled.',
      ),
    );
  }
  return new Promise<T>((resolvePromise, rejectPromise) => {
    const onAbort = () => {
      rejectPromise(
        new SpeechProviderError(
          SpeechErrorCode.CANCELLED,
          'Speech transcription was cancelled.',
        ),
      );
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolvePromise(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        rejectPromise(error);
      },
    );
  });
}

export class WhisperLocalProvider implements SpeechProvider {
  private readonly modelId: string;
  private readonly cacheDir: string;
  private engineStatus: SpeechEngineStatus = SpeechEngineStatus.UNINITIALIZED;
  private progress: number | null = null;
  private detail: string | null = null;
  private pipelinePromise: Promise<AsrPipelineInstance> | null = null;
  private pipelineInstance: AsrPipelineInstance | null = null;
  private busy = false;
  private disposed = false;

  constructor(options: WhisperLocalProviderOptions = {}) {
    this.modelId =
      options.modelId ??
      process.env.AGENT_SPEECH_MODEL?.trim() ??
      SPEECH_DEFAULT_MODEL_ID;
    this.cacheDir = resolve(
      options.cacheDir ?? join(process.cwd(), '.agent', 'models'),
    );
  }

  status(): SpeechStatusResponse {
    return {
      status: this.engineStatus,
      modelId: this.modelId,
      progress: this.progress,
      detail: this.detail,
    };
  }

  private async ensurePipeline(
    signal?: AbortSignal,
  ): Promise<AsrPipelineInstance> {
    if (this.disposed) {
      throw new SpeechProviderError(
        SpeechErrorCode.MODEL_UNAVAILABLE,
        'Speech engine has been disposed.',
      );
    }
    if (this.pipelineInstance) {
      return this.pipelineInstance;
    }
    if (!this.pipelinePromise) {
      this.engineStatus = SpeechEngineStatus.LOADING;
      this.progress = 0;
      this.detail = `正在加载本地离线语音模型 ${this.modelId}…`;
      this.pipelinePromise = (async () => {
        try {
          await mkdir(this.cacheDir, { recursive: true });
          const transformers = await import('@huggingface/transformers');
          transformers.env.cacheDir = this.cacheDir;
          transformers.env.allowLocalModels = true;
          const instance = (await transformers.pipeline(
            'automatic-speech-recognition',
            this.modelId,
            {
              dtype: 'q8',
              progress_callback: (event: ProgressEventLike) => {
                if (typeof event.progress === 'number') {
                  this.progress = Math.max(
                    0,
                    Math.min(100, Math.round(event.progress)),
                  );
                }
              },
            },
          )) as unknown as AsrPipelineInstance;
          this.pipelineInstance = instance;
          this.engineStatus = SpeechEngineStatus.READY;
          this.progress = 100;
          this.detail = null;
          return instance;
        } catch (cause) {
          this.pipelinePromise = null;
          this.engineStatus = SpeechEngineStatus.ERROR;
          this.progress = null;
          this.detail =
            cause instanceof Error
              ? cause.message
              : 'Failed to load local Whisper model.';
          throw new SpeechProviderError(
            SpeechErrorCode.MODEL_UNAVAILABLE,
            this.detail,
            { cause },
          );
        }
      })();
    }
    return raceWithSignal(this.pipelinePromise, signal);
  }

  async transcribe(
    pcmFloat32: Float32Array,
    options?: SpeechTranscribeOptions,
  ): Promise<SpeechTranscribeResponse> {
    if (options?.signal?.aborted) {
      throw new SpeechProviderError(
        SpeechErrorCode.CANCELLED,
        'Speech transcription was cancelled.',
      );
    }
    if (pcmFloat32.length === 0) {
      throw new SpeechProviderError(
        SpeechErrorCode.INVALID_AUDIO,
        'Audio buffer is empty.',
      );
    }
    if (pcmFloat32.length > SPEECH_MAX_SAMPLES) {
      throw new SpeechProviderError(
        SpeechErrorCode.TOO_LONG,
        'Audio duration exceeds the 60 second limit.',
      );
    }
    if (this.busy) {
      throw new SpeechProviderError(
        SpeechErrorCode.BUSY,
        'Another speech transcription is already in progress.',
      );
    }

    this.busy = true;
    const startedAt = Date.now();
    try {
      const asr = await this.ensurePipeline(options?.signal);
      if (options?.signal?.aborted) {
        throw new SpeechProviderError(
          SpeechErrorCode.CANCELLED,
          'Speech transcription was cancelled.',
        );
      }

      const callOptions: Record<string, unknown> = {
        task: 'transcribe',
        chunk_length_s: 30,
        stride_length_s: 5,
      };
      if (options?.language && options.language !== 'auto') {
        callOptions.language = options.language;
      }

      const raw = await raceWithSignal(
        asr(pcmFloat32, callOptions),
        options?.signal,
      );
      const text = Array.isArray(raw)
        ? raw
            .map((entry) => entry.text ?? '')
            .join(' ')
            .trim()
        : (raw.text ?? '').trim();

      return {
        text,
        elapsedMs: Math.max(0, Date.now() - startedAt),
      };
    } catch (cause) {
      if (cause instanceof SpeechProviderError) {
        throw cause;
      }
      throw new SpeechProviderError(
        SpeechErrorCode.TRANSCRIBE_FAILED,
        cause instanceof Error ? cause.message : 'Speech transcription failed.',
        { cause },
      );
    } finally {
      this.busy = false;
    }
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    const instance = this.pipelineInstance;
    this.pipelineInstance = null;
    this.pipelinePromise = null;
    if (instance?.dispose) {
      await instance.dispose().catch(() => {});
    }
  }
}
