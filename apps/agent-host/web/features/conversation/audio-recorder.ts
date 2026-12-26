import {
  SPEECH_MAX_DURATION_SECONDS,
  SPEECH_SAMPLE_RATE,
} from '../../../src/ui-contract.js';
import { quantizeEnergyLevel } from './use-audio-spectrum.js';

export enum VadCommitReason {
  SILENCE = 'silence',
  MAX_DURATION = 'max_duration',
}

export interface VadConfig {
  readonly speechThreshold?: number;
  readonly minSpeechMs?: number;
  readonly silenceDurationMs?: number;
  readonly maxDurationMs?: number;
}

export interface VadStepResult {
  readonly speaking: boolean;
  readonly hasSpeech: boolean;
  readonly shouldCommit: boolean;
  readonly reason: VadCommitReason | null;
}

export class VoiceActivityDetector {
  private readonly speechThreshold: number;
  private readonly minSpeechMs: number;
  private readonly silenceDurationMs: number;
  private readonly maxDurationMs: number;
  private speechMs = 0;
  private trailingSilenceMs = 0;
  private totalMs = 0;
  private speechDetected = false;

  constructor(config: VadConfig = {}) {
    this.speechThreshold = config.speechThreshold ?? 0.018;
    this.minSpeechMs = config.minSpeechMs ?? 350;
    this.silenceDurationMs = config.silenceDurationMs ?? 1500;
    this.maxDurationMs =
      config.maxDurationMs ?? SPEECH_MAX_DURATION_SECONDS * 1000;
  }

  reset(): void {
    this.speechMs = 0;
    this.trailingSilenceMs = 0;
    this.totalMs = 0;
    this.speechDetected = false;
  }

  feed(rms: number, deltaMs: number): VadStepResult {
    const safeDelta = Math.max(0, deltaMs);
    this.totalMs += safeDelta;
    const speaking = rms >= this.speechThreshold;

    if (speaking) {
      this.speechMs += safeDelta;
      this.trailingSilenceMs = 0;
      if (this.speechMs >= this.minSpeechMs) {
        this.speechDetected = true;
      }
    } else if (this.speechDetected) {
      this.trailingSilenceMs += safeDelta;
    }

    if (this.totalMs >= this.maxDurationMs) {
      return {
        speaking,
        hasSpeech: this.speechDetected,
        shouldCommit: true,
        reason: VadCommitReason.MAX_DURATION,
      };
    }

    if (
      this.speechDetected &&
      this.trailingSilenceMs >= this.silenceDurationMs
    ) {
      return {
        speaking,
        hasSpeech: true,
        shouldCommit: true,
        reason: VadCommitReason.SILENCE,
      };
    }

    return {
      speaking,
      hasSpeech: this.speechDetected,
      shouldCommit: false,
      reason: null,
    };
  }
}

export function computeRmsEnergy(samples: Float32Array): number {
  if (samples.length === 0) {
    return 0;
  }
  let sumSquares = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const v = samples[i] ?? 0;
    sumSquares += v * v;
  }
  return Math.sqrt(sumSquares / samples.length);
}

export function downsampleTo16k(
  samples: Float32Array,
  sourceRate: number,
): Float32Array {
  if (
    samples.length === 0 ||
    sourceRate <= 0 ||
    sourceRate === SPEECH_SAMPLE_RATE
  ) {
    return samples;
  }
  const ratio = sourceRate / SPEECH_SAMPLE_RATE;
  const outputLength = Math.max(1, Math.floor(samples.length / ratio));
  const result = new Float32Array(outputLength);
  for (let i = 0; i < outputLength; i += 1) {
    const sourceIndex = i * ratio;
    const lower = Math.floor(sourceIndex);
    const upper = Math.min(samples.length - 1, lower + 1);
    const weight = sourceIndex - lower;
    result[i] =
      (samples[lower] ?? 0) * (1 - weight) + (samples[upper] ?? 0) * weight;
  }
  return result;
}

export function encodeWav16kMono(samples: Float32Array): Uint8Array {
  const numChannels = 1;
  const bitsPerSample = 16;
  const byteRate = SPEECH_SAMPLE_RATE * numChannels * (bitsPerSample / 8);
  const blockAlign = numChannels * (bitsPerSample / 8);
  const dataSize = samples.length * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeAscii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i += 1) {
      view.setUint8(offset + i, text.charCodeAt(i));
    }
  };

  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, SPEECH_SAMPLE_RATE, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  writeAscii(36, 'data');
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < samples.length; i += 1) {
    const clamped = Math.max(-1, Math.min(1, samples[i] ?? 0));
    const int16 =
      clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
    view.setInt16(offset, int16, true);
    offset += 2;
  }

  return new Uint8Array(buffer);
}

export function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(bytes.length, i + chunkSize));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export function mergeFloat32Chunks(
  chunks: readonly Float32Array[],
): Float32Array {
  let total = 0;
  for (const chunk of chunks) {
    total += chunk.length;
  }
  const merged = new Float32Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.length;
  }
  return merged;
}

export interface RecordedAudioClip {
  readonly wavBase64: string;
  readonly durationMs: number;
  readonly hasSpeech: boolean;
}

export interface AudioRecorderCallbacks {
  readonly enableVad: boolean;
  readonly onLevel?: (level: number) => void;
  readonly onVadCommit?: (
    clip: RecordedAudioClip,
    reason: VadCommitReason,
  ) => void;
}

export interface AudioRecorder {
  isSupported(): boolean;
  start(callbacks: AudioRecorderCallbacks): Promise<void>;
  stop(): RecordedAudioClip | null;
  cancel(): void;
}

export function createBrowserAudioRecorder(): AudioRecorder {
  let stream: MediaStream | null = null;
  let context: AudioContext | null = null;
  let sourceNode: MediaStreamAudioSourceNode | null = null;
  let processorNode: ScriptProcessorNode | null = null;
  let silentGain: GainNode | null = null;
  let chunks: Float32Array[] = [];
  let sourceSampleRate = SPEECH_SAMPLE_RATE;
  let startedAt = 0;
  let active = false;
  let vad = new VoiceActivityDetector();
  let hadSpeech = false;

  const cleanup = () => {
    active = false;
    if (processorNode) {
      processorNode.onaudioprocess = null;
      try {
        processorNode.disconnect();
      } catch {
        // Ignore disconnect errors.
      }
      processorNode = null;
    }
    if (sourceNode) {
      try {
        sourceNode.disconnect();
      } catch {
        // Ignore disconnect errors.
      }
      sourceNode = null;
    }
    if (silentGain) {
      try {
        silentGain.disconnect();
      } catch {
        // Ignore disconnect errors.
      }
      silentGain = null;
    }
    if (stream) {
      for (const track of stream.getTracks()) {
        track.stop();
      }
      stream = null;
    }
    if (context) {
      void context.close().catch(() => {});
      context = null;
    }
  };

  const buildClip = (): RecordedAudioClip | null => {
    if (chunks.length === 0) {
      return null;
    }
    const merged = mergeFloat32Chunks(chunks);
    const downsampled = downsampleTo16k(merged, sourceSampleRate);
    if (downsampled.length === 0) {
      return null;
    }
    const wavBytes = encodeWav16kMono(downsampled);
    return {
      wavBase64: bytesToBase64(wavBytes),
      durationMs: Math.max(0, Date.now() - startedAt),
      hasSpeech: hadSpeech,
    };
  };

  return {
    isSupported(): boolean {
      const hasAudioCtx =
        typeof window !== 'undefined' &&
        Boolean(
          window.AudioContext ||
            (window as unknown as { webkitAudioContext?: typeof AudioContext })
              .webkitAudioContext,
        );
      return (
        hasAudioCtx &&
        typeof navigator !== 'undefined' &&
        Boolean(navigator.mediaDevices?.getUserMedia)
      );
    },

    async start(callbacks: AudioRecorderCallbacks): Promise<void> {
      cleanup();
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext })
          .webkitAudioContext;
      if (!AudioCtx || !navigator.mediaDevices?.getUserMedia) {
        throw new Error('当前环境不支持麦克风录音。');
      }

      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: false,
      });

      context = new AudioCtx();
      if (context.state === 'suspended') {
        await context.resume();
      }
      sourceSampleRate = context.sampleRate;
      chunks = [];
      startedAt = Date.now();
      hadSpeech = false;
      vad = new VoiceActivityDetector();
      active = true;

      sourceNode = context.createMediaStreamSource(stream);
      processorNode = context.createScriptProcessor(4096, 1, 1);
      silentGain = context.createGain();
      silentGain.gain.value = 0;

      processorNode.onaudioprocess = (event: AudioProcessingEvent) => {
        if (!active) {
          return;
        }
        const channel = event.inputBuffer.getChannelData(0);
        const copy = new Float32Array(channel.length);
        copy.set(channel);
        chunks.push(copy);

        const rms = computeRmsEnergy(copy);
        const normalized = Math.min(1, rms * 6);
        callbacks.onLevel?.(quantizeEnergyLevel(normalized));

        const deltaMs = (channel.length / sourceSampleRate) * 1000;
        const step = vad.feed(rms, deltaMs);
        if (step.hasSpeech) {
          hadSpeech = true;
        }
        if (callbacks.enableVad && step.shouldCommit && step.reason) {
          const clip = buildClip();
          cleanup();
          if (clip) {
            callbacks.onVadCommit?.(clip, step.reason);
          }
        } else if (
          !callbacks.enableVad &&
          step.reason === VadCommitReason.MAX_DURATION
        ) {
          const clip = buildClip();
          cleanup();
          if (clip) {
            callbacks.onVadCommit?.(clip, VadCommitReason.MAX_DURATION);
          }
        }
      };

      sourceNode.connect(processorNode);
      processorNode.connect(silentGain);
      silentGain.connect(context.destination);
    },

    stop(): RecordedAudioClip | null {
      if (!active) {
        return null;
      }
      const clip = buildClip();
      cleanup();
      chunks = [];
      return clip;
    },

    cancel(): void {
      cleanup();
      chunks = [];
    },
  };
}
