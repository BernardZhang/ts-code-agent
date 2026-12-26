import { useCallback, useEffect, useRef, useState } from 'react';
import {
  SpeechAudioFormat,
  SpeechEngineStatus,
} from '../../../src/ui-contract.js';
import {
  createBrowserAudioRecorder,
  type AudioRecorder,
  type RecordedAudioClip,
} from './audio-recorder.js';
import { SpeechRequestError, type SpeechClient } from './speech-client.js';
import { createBrowserTtsPlayer, type TtsPlayer } from './tts-player.js';

export enum VoiceMode {
  IDLE = 'idle',
  DICTATION = 'dictation',
  VOICE_CHAT = 'voice_chat',
}

export enum VoicePhase {
  IDLE = 'idle',
  LOADING_MODEL = 'loading_model',
  LISTENING = 'listening',
  TRANSCRIBING = 'transcribing',
  SENDING = 'sending',
  SPEAKING = 'speaking',
  ERROR = 'error',
}

export const VOICE_WAVE_BAR_COUNT = 8;

export interface UseVoiceInputOptions {
  readonly speechClient: SpeechClient;
  readonly isTurnActive: boolean;
  readonly latestAssistantReply: {
    readonly id: string;
    readonly text: string;
  } | null;
  readonly onDictationResult: (text: string) => void;
  readonly onVoiceChatSubmit: (text: string) => Promise<boolean>;
  readonly recorder?: AudioRecorder;
  readonly ttsPlayer?: TtsPlayer;
}

export interface VoiceInputState {
  readonly mode: VoiceMode;
  readonly phase: VoicePhase;
  readonly elapsedSeconds: number;
  readonly waveLevels: readonly number[];
  readonly mutedTts: boolean;
  readonly statusMessage: string;
  readonly errorMessage: string;
  readonly toggleDictation: () => Promise<void>;
  readonly finishDictation: () => Promise<void>;
  readonly toggleVoiceChat: () => Promise<void>;
  readonly interruptSpeaking: () => Promise<void>;
  readonly toggleMuteTts: () => void;
  readonly stopVoice: () => void;
  readonly clearError: () => void;
}

function formatMicError(cause: unknown): string {
  if (cause instanceof DOMException) {
    if (
      cause.name === 'NotAllowedError' ||
      cause.name === 'PermissionDeniedError'
    ) {
      return '麦克风权限被拒绝，请在系统或浏览器设置中允许麦克风访问。';
    }
    if (cause.name === 'NotFoundError') {
      return '未检测到可用的麦克风设备。';
    }
  }
  if (cause instanceof Error && cause.message) {
    return cause.message;
  }
  return '无法启动麦克风录音。';
}

export function useVoiceInput({
  speechClient,
  isTurnActive,
  latestAssistantReply,
  onDictationResult,
  onVoiceChatSubmit,
  recorder: injectedRecorder,
  ttsPlayer: injectedTtsPlayer,
}: UseVoiceInputOptions): VoiceInputState {
  const recorderRef = useRef<AudioRecorder | null>(null);
  const ttsRef = useRef<TtsPlayer | null>(null);
  if (!recorderRef.current) {
    recorderRef.current = injectedRecorder ?? createBrowserAudioRecorder();
  }
  if (!ttsRef.current) {
    ttsRef.current = injectedTtsPlayer ?? createBrowserTtsPlayer();
  }

  const [mode, setMode] = useState<VoiceMode>(VoiceMode.IDLE);
  const [phase, setPhase] = useState<VoicePhase>(VoicePhase.IDLE);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [waveLevels, setWaveLevels] = useState<number[]>(() =>
    Array.from({ length: VOICE_WAVE_BAR_COUNT }, () => 0),
  );
  const [mutedTts, setMutedTts] = useState(false);
  const [statusMessage, setStatusMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState('');

  const modeRef = useRef(mode);
  const phaseRef = useRef(phase);
  const mutedTtsRef = useRef(mutedTts);
  const isTurnActiveRef = useRef(isTurnActive);
  const abortRef = useRef<AbortController | null>(null);
  const awaitingReplyRef = useRef(false);
  const lastSpokenReplyIdRef = useRef<string | null>(
    latestAssistantReply?.id ?? null,
  );
  const startListeningRef = useRef<
    ((targetMode: VoiceMode) => Promise<void>) | null
  >(null);

  useEffect(() => {
    modeRef.current = mode;
  }, [mode]);
  useEffect(() => {
    phaseRef.current = phase;
  }, [phase]);
  useEffect(() => {
    mutedTtsRef.current = mutedTts;
  }, [mutedTts]);
  useEffect(() => {
    isTurnActiveRef.current = isTurnActive;
  }, [isTurnActive]);

  useEffect(() => {
    if (phase !== VoicePhase.LISTENING) {
      setElapsedSeconds(0);
      return;
    }
    const started = Date.now();
    const timer = setInterval(() => {
      setElapsedSeconds(Math.floor((Date.now() - started) / 1000));
    }, 250);
    return () => clearInterval(timer);
  }, [phase]);

  const stopVoice = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    awaitingReplyRef.current = false;
    recorderRef.current?.cancel();
    ttsRef.current?.stop();
    modeRef.current = VoiceMode.IDLE;
    phaseRef.current = VoicePhase.IDLE;
    setMode(VoiceMode.IDLE);
    setPhase(VoicePhase.IDLE);
    setStatusMessage('');
    setWaveLevels(Array.from({ length: VOICE_WAVE_BAR_COUNT }, () => 0));
  }, []);

  useEffect(() => stopVoice, [stopVoice]);

  const transcribeClip = useCallback(
    async (clip: RecordedAudioClip, activeMode: VoiceMode) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      setPhase(VoicePhase.TRANSCRIBING);
      phaseRef.current = VoicePhase.TRANSCRIBING;
      setStatusMessage('正在本地转写语音…');

      try {
        try {
          const engine = await speechClient.getStatus(controller.signal);
          if (
            engine.status === SpeechEngineStatus.UNINITIALIZED ||
            engine.status === SpeechEngineStatus.LOADING
          ) {
            setPhase(VoicePhase.LOADING_MODEL);
            phaseRef.current = VoicePhase.LOADING_MODEL;
            setStatusMessage(
              engine.detail ??
                '正在首次下载免费离线语音模型（约 75MB），完成后可离线使用…',
            );
          }
        } catch {
          // Proceed to transcribe even if status pre-check fails.
        }

        const result = await speechClient.transcribe(
          {
            audioBase64: clip.wavBase64,
            format: SpeechAudioFormat.WAV,
            language: 'zh',
          },
          controller.signal,
        );

        if (controller.signal.aborted || modeRef.current !== activeMode) {
          return;
        }

        const transcript = result.text.trim();

        if (activeMode === VoiceMode.DICTATION) {
          if (transcript) {
            onDictationResult(transcript);
          } else {
            setErrorMessage('未识别到有效语音内容。');
          }
          modeRef.current = VoiceMode.IDLE;
          phaseRef.current = VoicePhase.IDLE;
          setMode(VoiceMode.IDLE);
          setPhase(VoicePhase.IDLE);
          setStatusMessage('');
          return;
        }

        if (activeMode === VoiceMode.VOICE_CHAT) {
          if (!transcript || isTurnActiveRef.current) {
            await startListeningRef.current?.(VoiceMode.VOICE_CHAT);
            return;
          }
          setPhase(VoicePhase.SENDING);
          phaseRef.current = VoicePhase.SENDING;
          setStatusMessage('已转写，正在发送…');
          const submitted = await onVoiceChatSubmit(transcript);
          if (
            controller.signal.aborted ||
            modeRef.current !== VoiceMode.VOICE_CHAT
          ) {
            return;
          }
          if (submitted) {
            awaitingReplyRef.current = true;
            setStatusMessage('等待助手回复…');
          } else {
            await startListeningRef.current?.(VoiceMode.VOICE_CHAT);
          }
        }
      } catch (cause) {
        if (controller.signal.aborted) {
          return;
        }
        const message =
          cause instanceof SpeechRequestError
            ? cause.message
            : cause instanceof Error
              ? cause.message
              : '语音转写失败。';
        setErrorMessage(message);
        modeRef.current = VoiceMode.IDLE;
        phaseRef.current = VoicePhase.ERROR;
        setMode(VoiceMode.IDLE);
        setPhase(VoicePhase.ERROR);
        setStatusMessage('');
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null;
        }
      }
    },
    [onDictationResult, onVoiceChatSubmit, speechClient],
  );

  const startListening = useCallback(
    async (targetMode: VoiceMode) => {
      const recorder = recorderRef.current!;
      if (!recorder.isSupported()) {
        setErrorMessage('当前浏览器或运行环境不支持麦克风录音。');
        setMode(VoiceMode.IDLE);
        setPhase(VoicePhase.ERROR);
        return;
      }

      setErrorMessage('');
      modeRef.current = targetMode;
      phaseRef.current = VoicePhase.LISTENING;
      setMode(targetMode);
      setPhase(VoicePhase.LISTENING);
      setStatusMessage(
        targetMode === VoiceMode.VOICE_CHAT
          ? '连续语音对话：请说话，停顿约 1.5 秒自动发送…'
          : '正在听写…',
      );

      try {
        await recorder.start({
          enableVad: targetMode === VoiceMode.VOICE_CHAT,
          onLevel: (level) => {
            setWaveLevels((prev) => [...prev.slice(1), level]);
          },
          onVadCommit: (clip) => {
            if (modeRef.current !== targetMode) {
              return;
            }
            if (targetMode === VoiceMode.VOICE_CHAT && !clip.hasSpeech) {
              void startListeningRef.current?.(VoiceMode.VOICE_CHAT);
              return;
            }
            void transcribeClip(clip, targetMode);
          },
        });
      } catch (cause) {
        setErrorMessage(formatMicError(cause));
        modeRef.current = VoiceMode.IDLE;
        phaseRef.current = VoicePhase.ERROR;
        setMode(VoiceMode.IDLE);
        setPhase(VoicePhase.ERROR);
        setStatusMessage('');
      }
    },
    [transcribeClip],
  );

  useEffect(() => {
    startListeningRef.current = startListening;
  }, [startListening]);

  // Voice chat loop: when the assistant finishes replying, speak it via local TTS and resume listening.
  useEffect(() => {
    if (
      mode !== VoiceMode.VOICE_CHAT ||
      !awaitingReplyRef.current ||
      isTurnActive
    ) {
      return;
    }
    const reply = latestAssistantReply;
    if (!reply || reply.id === lastSpokenReplyIdRef.current) {
      return;
    }

    awaitingReplyRef.current = false;
    lastSpokenReplyIdRef.current = reply.id;

    const tts = ttsRef.current!;
    if (mutedTtsRef.current || !tts.isSupported()) {
      void startListening(VoiceMode.VOICE_CHAT);
      return;
    }

    phaseRef.current = VoicePhase.SPEAKING;
    setPhase(VoicePhase.SPEAKING);
    setStatusMessage('正在朗读回复…');
    tts.speak(reply.text, {
      onEnd: () => {
        if (modeRef.current === VoiceMode.VOICE_CHAT) {
          void startListening(VoiceMode.VOICE_CHAT);
        }
      },
      onError: (reason) => {
        setErrorMessage(reason);
        if (modeRef.current === VoiceMode.VOICE_CHAT) {
          void startListening(VoiceMode.VOICE_CHAT);
        }
      },
    });
  }, [isTurnActive, latestAssistantReply, mode, startListening]);

  const finishDictation = useCallback(async () => {
    if (modeRef.current !== VoiceMode.DICTATION) {
      return;
    }
    const clip = recorderRef.current?.stop();
    if (!clip) {
      stopVoice();
      return;
    }
    await transcribeClip(clip, VoiceMode.DICTATION);
  }, [stopVoice, transcribeClip]);

  const toggleDictation = useCallback(async () => {
    if (modeRef.current === VoiceMode.DICTATION) {
      if (phaseRef.current === VoicePhase.LISTENING) {
        await finishDictation();
      } else {
        stopVoice();
      }
      return;
    }
    if (modeRef.current === VoiceMode.VOICE_CHAT) {
      stopVoice();
    }
    await startListening(VoiceMode.DICTATION);
  }, [finishDictation, startListening, stopVoice]);

  const toggleVoiceChat = useCallback(async () => {
    if (modeRef.current === VoiceMode.VOICE_CHAT) {
      stopVoice();
      return;
    }
    if (modeRef.current === VoiceMode.DICTATION) {
      stopVoice();
    }
    awaitingReplyRef.current = false;
    lastSpokenReplyIdRef.current = latestAssistantReply?.id ?? null;
    await startListening(VoiceMode.VOICE_CHAT);
  }, [latestAssistantReply?.id, startListening, stopVoice]);

  const interruptSpeaking = useCallback(async () => {
    if (modeRef.current !== VoiceMode.VOICE_CHAT) {
      return;
    }
    ttsRef.current?.stop();
    await startListening(VoiceMode.VOICE_CHAT);
  }, [startListening]);

  const toggleMuteTts = useCallback(() => {
    setMutedTts((prev) => {
      const next = !prev;
      mutedTtsRef.current = next;
      if (next && phaseRef.current === VoicePhase.SPEAKING) {
        ttsRef.current?.stop();
        if (modeRef.current === VoiceMode.VOICE_CHAT) {
          void startListening(VoiceMode.VOICE_CHAT);
        }
      }
      return next;
    });
  }, [startListening]);

  const clearError = useCallback(() => {
    setErrorMessage('');
    if (phaseRef.current === VoicePhase.ERROR) {
      phaseRef.current = VoicePhase.IDLE;
      setPhase(VoicePhase.IDLE);
    }
  }, []);

  return {
    mode,
    phase,
    elapsedSeconds,
    waveLevels,
    mutedTts,
    statusMessage,
    errorMessage,
    toggleDictation,
    finishDictation,
    toggleVoiceChat,
    interruptSpeaking,
    toggleMuteTts,
    stopVoice,
    clearError,
  };
}
