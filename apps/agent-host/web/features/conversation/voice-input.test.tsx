// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  SPEECH_DEFAULT_MODEL_ID,
  SPEECH_SAMPLE_RATE,
  SpeechEngineStatus,
  SpeechErrorCode,
} from '../../../src/ui-contract.js';
import {
  VadCommitReason,
  VoiceActivityDetector,
  downsampleTo16k,
  encodeWav16kMono,
  type AudioRecorder,
  type AudioRecorderCallbacks,
  type RecordedAudioClip,
} from './audio-recorder.js';
import { SpeechRequestError, type SpeechClient } from './speech-client.js';
import {
  sanitizeMarkdownForSpeech,
  type TtsPlayer,
  type TtsSpeakCallbacks,
} from './tts-player.js';
import {
  VoiceMode,
  VoicePhase,
  useVoiceInput,
  type UseVoiceInputOptions,
} from './use-voice-input.js';

afterEach(() => {
  cleanup();
});

function createFakeRecorder() {
  let callbacks: AudioRecorderCallbacks | null = null;
  let supported = true;
  let startError: Error | null = null;
  const clip: RecordedAudioClip = {
    wavBase64: 'UklGRg==',
    durationMs: 1200,
    hasSpeech: true,
  };

  const recorder: AudioRecorder = {
    isSupported: () => supported,
    start: vi.fn(async (cb: AudioRecorderCallbacks) => {
      if (startError) {
        throw startError;
      }
      callbacks = cb;
    }),
    stop: vi.fn(() => clip),
    cancel: vi.fn(() => {
      callbacks = null;
    }),
  };

  return {
    recorder,
    setSupported: (value: boolean) => {
      supported = value;
    },
    setStartError: (err: Error | null) => {
      startError = err;
    },
    emitVadCommit: (customClip = clip, reason = VadCommitReason.SILENCE) => {
      callbacks?.onVadCommit?.(customClip, reason);
    },
  };
}

function createFakeTts() {
  let lastCallbacks: TtsSpeakCallbacks | undefined;
  const spoken: string[] = [];
  const tts: TtsPlayer = {
    isSupported: () => true,
    speak: vi.fn((text: string, cb?: TtsSpeakCallbacks) => {
      spoken.push(text);
      lastCallbacks = cb;
    }),
    stop: vi.fn(),
  };
  return {
    tts,
    spoken,
    finishSpeaking: () => lastCallbacks?.onEnd?.(),
  };
}

function createFakeSpeechClient(
  overrides?: Partial<SpeechClient>,
): SpeechClient {
  return {
    getStatus:
      overrides?.getStatus ??
      vi.fn(async () => ({
        status: SpeechEngineStatus.READY,
        modelId: SPEECH_DEFAULT_MODEL_ID,
        progress: 100,
        detail: null,
      })),
    transcribe:
      overrides?.transcribe ??
      vi.fn(async () => ({
        text: '你好，请运行测试',
        elapsedMs: 42,
      })),
  };
}

describe('audio-recorder and tts-player pure helpers', () => {
  it('encodes 16kHz mono 16-bit WAV header and downsamples from 48kHz', () => {
    const src = new Float32Array(480);
    for (let i = 0; i < src.length; i += 1) {
      src[i] = Math.sin((2 * Math.PI * i) / 48);
    }
    const downsampled = downsampleTo16k(src, 48_000);
    expect(downsampled.length).toBe(160);

    const wav = encodeWav16kMono(downsampled);
    const view = new DataView(wav.buffer);
    expect(wav.byteLength).toBe(44 + 160 * 2);
    expect(String.fromCharCode(...wav.slice(0, 4))).toBe('RIFF');
    expect(String.fromCharCode(...wav.slice(8, 12))).toBe('WAVE');
    expect(view.getUint16(20, true)).toBe(1);
    expect(view.getUint16(22, true)).toBe(1);
    expect(view.getUint32(24, true)).toBe(SPEECH_SAMPLE_RATE);
    expect(view.getUint16(34, true)).toBe(16);
  });

  it('commits on VAD speech followed by 1500ms silence and ignores short noise', () => {
    const vad = new VoiceActivityDetector({
      speechThreshold: 0.02,
      minSpeechMs: 350,
      silenceDurationMs: 1500,
      maxDurationMs: 60_000,
    });

    // Brief 200ms spike followed by silence should not commit.
    expect(vad.feed(0.05, 200).shouldCommit).toBe(false);
    expect(vad.feed(0.001, 2000).shouldCommit).toBe(false);

    // Real 400ms speech then 1500ms silence commits.
    expect(vad.feed(0.05, 400).hasSpeech).toBe(true);
    expect(vad.feed(0.001, 1000).shouldCommit).toBe(false);
    const committed = vad.feed(0.001, 500);
    expect(committed.shouldCommit).toBe(true);
    expect(committed.reason).toBe(VadCommitReason.SILENCE);
  });

  it('sanitizes markdown and replaces fenced code blocks for TTS', () => {
    const cleaned = sanitizeMarkdownForSpeech(
      '## 结果\n请查看 [README](https://example.com) 的 **配置**：\n```ts\nconst x = 1;\n```\n`done`',
    );
    expect(cleaned).toContain('结果');
    expect(cleaned).toContain('README');
    expect(cleaned).toContain('已输出一段代码');
    expect(cleaned).not.toContain('```');
    expect(cleaned).not.toContain('**');
    expect(cleaned).not.toContain('https://example.com');
  });
});

describe('useVoiceInput state machine', () => {
  it('completes dictation flow and returns transcript without errors', async () => {
    const fakeRecorder = createFakeRecorder();
    const fakeTts = createFakeTts();
    const speechClient = createFakeSpeechClient();
    const onDictationResult = vi.fn();

    const { result } = renderHook(() =>
      useVoiceInput({
        speechClient,
        isTurnActive: false,
        latestAssistantReply: null,
        onDictationResult,
        onVoiceChatSubmit: async () => true,
        recorder: fakeRecorder.recorder,
        ttsPlayer: fakeTts.tts,
      }),
    );

    await act(async () => {
      await result.current.toggleDictation();
    });
    expect(result.current.mode).toBe(VoiceMode.DICTATION);
    expect(result.current.phase).toBe(VoicePhase.LISTENING);

    await act(async () => {
      await result.current.finishDictation();
    });
    expect(onDictationResult).toHaveBeenCalledWith('你好，请运行测试');
    expect(result.current.mode).toBe(VoiceMode.IDLE);
    expect(result.current.phase).toBe(VoicePhase.IDLE);
  });

  it('runs continuous voice chat: VAD -> transcribe -> submit -> TTS -> resume listening', async () => {
    const fakeRecorder = createFakeRecorder();
    const fakeTts = createFakeTts();
    const speechClient = createFakeSpeechClient();
    const onVoiceChatSubmit = vi.fn(async () => true);

    const initialProps: UseVoiceInputOptions = {
      speechClient,
      isTurnActive: false,
      latestAssistantReply: null,
      onDictationResult: vi.fn(),
      onVoiceChatSubmit,
      recorder: fakeRecorder.recorder,
      ttsPlayer: fakeTts.tts,
    };

    const { result, rerender } = renderHook(
      (props: UseVoiceInputOptions) => useVoiceInput(props),
      { initialProps },
    );

    await act(async () => {
      await result.current.toggleVoiceChat();
    });
    expect(result.current.mode).toBe(VoiceMode.VOICE_CHAT);
    expect(result.current.phase).toBe(VoicePhase.LISTENING);

    await act(async () => {
      fakeRecorder.emitVadCommit();
    });

    await waitFor(() => {
      expect(onVoiceChatSubmit).toHaveBeenCalledWith('你好，请运行测试');
    });

    // Simulate turn running then completing with a new assistant reply.
    rerender({
      ...initialProps,
      isTurnActive: true,
    });
    rerender({
      ...initialProps,
      isTurnActive: false,
      latestAssistantReply: { id: 'turn-1', text: '测试全部通过。' },
    });

    await waitFor(() => {
      expect(result.current.phase).toBe(VoicePhase.SPEAKING);
    });
    expect(fakeTts.spoken).toEqual(['测试全部通过。']);

    // Finishing TTS automatically resumes listening.
    await act(async () => {
      fakeTts.finishSpeaking();
    });
    await waitFor(() => {
      expect(result.current.phase).toBe(VoicePhase.LISTENING);
    });

    // Stop voice chat cleanly.
    act(() => {
      result.current.stopVoice();
    });
    expect(result.current.mode).toBe(VoiceMode.IDLE);
    expect(result.current.phase).toBe(VoicePhase.IDLE);
    expect(fakeTts.tts.stop).toHaveBeenCalled();
  });

  it('handles unsupported mic and transcription failure gracefully', async () => {
    const fakeRecorder = createFakeRecorder();
    fakeRecorder.setSupported(false);

    const { result } = renderHook(() =>
      useVoiceInput({
        speechClient: createFakeSpeechClient(),
        isTurnActive: false,
        latestAssistantReply: null,
        onDictationResult: vi.fn(),
        onVoiceChatSubmit: async () => true,
        recorder: fakeRecorder.recorder,
        ttsPlayer: createFakeTts().tts,
      }),
    );

    await act(async () => {
      await result.current.toggleDictation();
    });
    expect(result.current.phase).toBe(VoicePhase.ERROR);
    expect(result.current.errorMessage).toContain('不支持麦克风录音');

    // Now test transcription failure.
    fakeRecorder.setSupported(true);
    const failingSpeech = createFakeSpeechClient({
      transcribe: vi.fn(async () => {
        throw new SpeechRequestError(
          SpeechErrorCode.MODEL_UNAVAILABLE,
          '离线语音模型暂不可用',
          503,
        );
      }),
    });

    const { result: failHook } = renderHook(() =>
      useVoiceInput({
        speechClient: failingSpeech,
        isTurnActive: false,
        latestAssistantReply: null,
        onDictationResult: vi.fn(),
        onVoiceChatSubmit: async () => true,
        recorder: fakeRecorder.recorder,
        ttsPlayer: createFakeTts().tts,
      }),
    );

    await act(async () => {
      await failHook.current.toggleDictation();
    });
    await act(async () => {
      await failHook.current.finishDictation();
    });
    expect(failHook.current.phase).toBe(VoicePhase.ERROR);
    expect(failHook.current.errorMessage).toContain('离线语音模型暂不可用');
  });
});
