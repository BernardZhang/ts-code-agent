import {
  SPEECH_MAX_SAMPLES,
  SPEECH_SAMPLE_RATE,
  SpeechAudioFormat,
  SpeechErrorCode,
  type SpeechStatusResponse,
  type SpeechTranscribeResponse,
} from './speech-contract.js';

export class SpeechProviderError extends Error {
  readonly code: SpeechErrorCode;

  constructor(code: SpeechErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'SpeechProviderError';
    this.code = code;
  }
}

export interface SpeechTranscribeOptions {
  readonly language?: string;
  readonly signal?: AbortSignal;
}

export interface SpeechProvider {
  status(): SpeechStatusResponse;
  transcribe(
    pcmFloat32: Float32Array,
    options?: SpeechTranscribeOptions,
  ): Promise<SpeechTranscribeResponse>;
  dispose(): Promise<void>;
}

const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/u;

function decodeBase64Strict(raw: string): Buffer {
  const compact = raw.replace(/\s+/gu, '');
  if (
    compact.length === 0 ||
    compact.length % 4 !== 0 ||
    !BASE64_PATTERN.test(compact)
  ) {
    throw new SpeechProviderError(
      SpeechErrorCode.INVALID_AUDIO,
      'Invalid base64 audio payload.',
    );
  }
  return Buffer.from(compact, 'base64');
}

function int16BytesToFloat32(
  bytes: Buffer,
  offset: number,
  byteLength: number,
): Float32Array {
  if (byteLength <= 0 || byteLength % 2 !== 0) {
    throw new SpeechProviderError(
      SpeechErrorCode.INVALID_AUDIO,
      'PCM audio payload must contain a positive even number of bytes.',
    );
  }
  const sampleCount = byteLength / 2;
  if (sampleCount > SPEECH_MAX_SAMPLES) {
    throw new SpeechProviderError(
      SpeechErrorCode.TOO_LONG,
      'Audio duration exceeds the 60 second limit.',
    );
  }
  const output = new Float32Array(sampleCount);
  for (let i = 0; i < sampleCount; i += 1) {
    const sample = bytes.readInt16LE(offset + i * 2);
    output[i] = sample < 0 ? sample / 32768 : sample / 32767;
  }
  return output;
}

function parseWavToFloat32(bytes: Buffer): Float32Array {
  if (bytes.byteLength < 44) {
    throw new SpeechProviderError(
      SpeechErrorCode.INVALID_AUDIO,
      'WAV header is incomplete.',
    );
  }
  if (
    bytes.toString('ascii', 0, 4) !== 'RIFF' ||
    bytes.toString('ascii', 8, 12) !== 'WAVE'
  ) {
    throw new SpeechProviderError(
      SpeechErrorCode.INVALID_AUDIO,
      'Invalid WAV RIFF/WAVE header.',
    );
  }

  let offset = 12;
  let audioFormat: number | null = null;
  let numChannels: number | null = null;
  let sampleRate: number | null = null;
  let bitsPerSample: number | null = null;
  let dataOffset: number | null = null;
  let dataSize: number | null = null;

  while (offset + 8 <= bytes.byteLength) {
    const chunkId = bytes.toString('ascii', offset, offset + 4);
    const chunkSize = bytes.readUInt32LE(offset + 4);
    const chunkDataStart = offset + 8;
    const chunkDataEnd = chunkDataStart + chunkSize;
    if (chunkDataEnd > bytes.byteLength) {
      throw new SpeechProviderError(
        SpeechErrorCode.INVALID_AUDIO,
        'WAV chunk extends past end of buffer.',
      );
    }

    if (chunkId === 'fmt ') {
      if (chunkSize < 16) {
        throw new SpeechProviderError(
          SpeechErrorCode.INVALID_AUDIO,
          'WAV fmt chunk is too short.',
        );
      }
      audioFormat = bytes.readUInt16LE(chunkDataStart);
      numChannels = bytes.readUInt16LE(chunkDataStart + 2);
      sampleRate = bytes.readUInt32LE(chunkDataStart + 4);
      bitsPerSample = bytes.readUInt16LE(chunkDataStart + 14);
    } else if (chunkId === 'data') {
      dataOffset = chunkDataStart;
      dataSize = chunkSize;
      break;
    }

    offset = chunkDataEnd + (chunkSize % 2);
  }

  if (
    audioFormat !== 1 ||
    numChannels !== 1 ||
    sampleRate !== SPEECH_SAMPLE_RATE ||
    bitsPerSample !== 16 ||
    dataOffset === null ||
    dataSize === null
  ) {
    throw new SpeechProviderError(
      SpeechErrorCode.INVALID_AUDIO,
      `WAV audio must be 16-bit mono PCM at ${SPEECH_SAMPLE_RATE} Hz.`,
    );
  }

  return int16BytesToFloat32(bytes, dataOffset, dataSize);
}

export function decodeAudioToPcmFloat32(
  audioBase64: string,
  format: SpeechAudioFormat,
): Float32Array {
  const bytes = decodeBase64Strict(audioBase64);
  if (format === SpeechAudioFormat.WAV) {
    return parseWavToFloat32(bytes);
  }
  return int16BytesToFloat32(bytes, 0, bytes.byteLength);
}
