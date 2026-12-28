import { describe, expect, it, vi } from 'vitest';
import { createDesktopHostMessageHandler } from '../desktop-host-protocol.js';
import { HOST_REQUEST_BODY_LIMIT } from '../ui-contract.js';
import {
  SPEECH_DEFAULT_MODEL_ID,
  SPEECH_MAX_SAMPLES,
  SPEECH_SAMPLE_RATE,
  SpeechAudioFormat,
  SpeechEngineStatus,
  SpeechErrorCode,
  isSpeechRoute,
  isSpeechTranscribeRoute,
} from './speech-contract.js';
import {
  SpeechProviderError,
  decodeAudioToPcmFloat32,
  type SpeechProvider,
  type SpeechTranscribeOptions,
} from './speech-provider.js';
import { speechRoutes } from './speech-routes.js';

function createWavBuffer(
  sampleCount: number,
  sampleRate = SPEECH_SAMPLE_RATE,
  channels = 1,
  bitsPerSample = 16,
): Buffer {
  const dataBytes = sampleCount * channels * (bitsPerSample / 8);
  const buffer = Buffer.alloc(44 + dataBytes);
  buffer.write('RIFF', 0, 'ascii');
  buffer.writeUInt32LE(36 + dataBytes, 4);
  buffer.write('WAVE', 8, 'ascii');
  buffer.write('fmt ', 12, 'ascii');
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(channels, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * channels * (bitsPerSample / 8), 28);
  buffer.writeUInt16LE(channels * (bitsPerSample / 8), 32);
  buffer.writeUInt16LE(bitsPerSample, 34);
  buffer.write('data', 36, 'ascii');
  buffer.writeUInt32LE(dataBytes, 40);
  for (let i = 0; i < sampleCount; i += 1) {
    buffer.writeInt16LE(i % 2 === 0 ? 16384 : -16384, 44 + i * 2);
  }
  return buffer;
}

function createFakeProvider(impl?: Partial<SpeechProvider>): SpeechProvider {
  return {
    status:
      impl?.status ??
      (() => ({
        status: SpeechEngineStatus.READY,
        modelId: SPEECH_DEFAULT_MODEL_ID,
        progress: 100,
        detail: null,
      })),
    transcribe:
      impl?.transcribe ??
      (async (pcm: Float32Array, options?: SpeechTranscribeOptions) => {
        if (options?.signal?.aborted) {
          throw new SpeechProviderError(
            SpeechErrorCode.CANCELLED,
            'Transcription cancelled.',
          );
        }
        return {
          text: `samples:${pcm.length}:${options?.language ?? 'auto'}`,
          elapsedMs: 12,
        };
      }),
    dispose: impl?.dispose ?? (async () => {}),
  };
}

describe('speech backend routes and decoding', () => {
  it('matches only dedicated speech routes', () => {
    expect(isSpeechRoute('GET', '/speech/status')).toBe(true);
    expect(isSpeechRoute('GET', '/api/speech/status')).toBe(true);
    expect(isSpeechRoute('POST', '/speech/transcribe')).toBe(true);
    expect(isSpeechRoute('POST', '/api/speech/transcribe')).toBe(true);
    expect(isSpeechRoute('POST', '/speech/status')).toBe(false);
    expect(isSpeechRoute('GET', '/speech/transcribe')).toBe(false);
    expect(isSpeechTranscribeRoute('POST', '/speech/transcribe')).toBe(true);
    expect(isSpeechTranscribeRoute('POST', '/tasks')).toBe(false);
  });

  it('serves GET /api/speech/status', async () => {
    const provider = createFakeProvider();
    const res = await speechRoutes(provider, 'GET', '/api/speech/status');
    expect(res?.status).toBe(200);
    expect(JSON.parse(res!.body)).toEqual({
      status: SpeechEngineStatus.READY,
      modelId: SPEECH_DEFAULT_MODEL_ID,
      progress: 100,
      detail: null,
    });
  });

  it('transcribes valid 16kHz mono WAV and raw PCM payloads', async () => {
    const provider = createFakeProvider();
    const wav = createWavBuffer(1600);
    const wavRes = await speechRoutes(
      provider,
      'POST',
      '/api/speech/transcribe',
      'application/json',
      JSON.stringify({
        audioBase64: wav.toString('base64'),
        format: SpeechAudioFormat.WAV,
        language: 'zh',
      }),
    );
    expect(wavRes?.status).toBe(200);
    expect(JSON.parse(wavRes!.body)).toEqual({
      text: 'samples:1600:zh',
      elapsedMs: 12,
    });

    const pcm = Buffer.alloc(320);
    const pcmRes = await speechRoutes(
      provider,
      'POST',
      '/api/speech/transcribe',
      'application/json',
      JSON.stringify({
        audioBase64: pcm.toString('base64'),
        format: SpeechAudioFormat.PCM_S16LE,
      }),
    );
    expect(pcmRes?.status).toBe(200);
    expect(JSON.parse(pcmRes!.body)).toEqual({
      text: 'samples:160:auto',
      elapsedMs: 12,
    });
  });

  it('rejects invalid audio, wrong sample rate, oversized payload, and over-duration audio', async () => {
    const provider = createFakeProvider();

    const wrongType = await speechRoutes(
      provider,
      'POST',
      '/api/speech/transcribe',
      'text/plain',
      '{}',
    );
    expect(wrongType?.status).toBe(400);
    expect(JSON.parse(wrongType!.body).code).toBe(
      SpeechErrorCode.INVALID_AUDIO,
    );

    const missingBody = await speechRoutes(
      provider,
      'POST',
      '/api/speech/transcribe',
      'application/json',
      undefined,
    );
    expect(missingBody?.status).toBe(413);
    expect(JSON.parse(missingBody!.body).code).toBe(SpeechErrorCode.TOO_LARGE);

    const wrongRateWav = createWavBuffer(160, 44_100);
    const wrongRateRes = await speechRoutes(
      provider,
      'POST',
      '/api/speech/transcribe',
      'application/json',
      JSON.stringify({
        audioBase64: wrongRateWav.toString('base64'),
        format: SpeechAudioFormat.WAV,
      }),
    );
    expect(wrongRateRes?.status).toBe(400);
    expect(JSON.parse(wrongRateRes!.body).code).toBe(
      SpeechErrorCode.INVALID_AUDIO,
    );

    expect(() =>
      decodeAudioToPcmFloat32(
        Buffer.alloc((SPEECH_MAX_SAMPLES + 1) * 2).toString('base64'),
        SpeechAudioFormat.PCM_S16LE,
      ),
    ).toThrow(SpeechProviderError);
  });

  it('propagates AbortSignal cancellation and provider busy/unavailable errors', async () => {
    const ac = new AbortController();
    ac.abort();
    const provider = createFakeProvider();
    const wav = createWavBuffer(160);
    const cancelledRes = await speechRoutes(
      provider,
      'POST',
      '/api/speech/transcribe',
      'application/json',
      JSON.stringify({
        audioBase64: wav.toString('base64'),
        format: SpeechAudioFormat.WAV,
      }),
      ac.signal,
    );
    expect(cancelledRes?.status).toBe(499);
    expect(JSON.parse(cancelledRes!.body).code).toBe(SpeechErrorCode.CANCELLED);

    const busyProvider = createFakeProvider({
      transcribe: async () => {
        throw new SpeechProviderError(SpeechErrorCode.BUSY, 'Busy');
      },
    });
    const busyRes = await speechRoutes(
      busyProvider,
      'POST',
      '/api/speech/transcribe',
      'application/json',
      JSON.stringify({
        audioBase64: wav.toString('base64'),
        format: SpeechAudioFormat.WAV,
      }),
    );
    expect(busyRes?.status).toBe(409);
    expect(JSON.parse(busyRes!.body).code).toBe(SpeechErrorCode.BUSY);
  });

  it('allows >32 KiB payloads on /speech/transcribe in desktop IPC while preserving 32 KiB limit on normal routes', async () => {
    const messages: unknown[] = [];
    const hostRequest = vi.fn(async () => ({
      status: 200,
      contentType: 'application/json',
      body: '{"text":"ok","elapsedMs":1}',
    }));
    const handler = createDesktopHostMessageHandler({
      port: { postMessage: (msg) => messages.push(msg) },
      hostRequest,
      selectWorkspace: async () => {},
      closeHost: async () => {},
      exit: () => {},
    });

    const largeBody = 'a'.repeat(HOST_REQUEST_BODY_LIMIT + 1024);

    await handler({
      id: 1,
      type: 'request',
      method: 'POST',
      path: '/tasks',
      body: largeBody,
    });
    expect(messages[0]).toMatchObject({ id: 1, status: 413 });
    expect(hostRequest).not.toHaveBeenCalled();

    await handler({
      id: 2,
      type: 'request',
      method: 'POST',
      path: '/speech/transcribe',
      body: largeBody,
    });
    expect(messages[1]).toMatchObject({ id: 2, status: 200 });
    expect(hostRequest).toHaveBeenCalledTimes(1);
  });
});
