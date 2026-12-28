import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type RefObject,
} from 'react';

export enum AudioRhythmStatus {
  IDLE = 'idle',
  ACTIVE = 'active',
  UNAVAILABLE = 'unavailable',
  DENIED = 'denied',
}

export enum AudioCaptureSource {
  SYSTEM = 'system',
  MICROPHONE = 'microphone',
}

export const AUDIO_AMPLITUDE_LEVELS = 16;

const FFT_SIZE = 2048;
const SMOOTHING_TIME_CONSTANT = 0.8;
const MIN_FREQ_HZ = 40;
const MAX_FREQ_HZ = 5120;
const NOISE_FLOOR = 0.04;
const ATTACK_FACTOR = 0.65;
const RELEASE_FACTOR = 0.12;
const COMPRESSION_GAMMA = 0.72;

export interface FrequencyBand {
  lowHz: number;
  highHz: number;
}

export function buildLogFrequencyBands(
  barCount: number,
  minHz = MIN_FREQ_HZ,
  maxHz = MAX_FREQ_HZ,
): readonly FrequencyBand[] {
  if (barCount <= 0) {
    return [];
  }
  const ratio = Math.pow(maxHz / minHz, 1 / barCount);
  const bands: FrequencyBand[] = [];
  let low = minHz;
  for (let i = 0; i < barCount; i += 1) {
    const high = i === barCount - 1 ? maxHz : low * ratio;
    bands.push({ lowHz: low, highHz: high });
    low = high;
  }
  return bands;
}

export function computeBandEnergies(
  bins: Uint8Array,
  sampleRate: number,
  fftSize: number,
  bands: readonly FrequencyBand[],
): number[] {
  if (bands.length === 0 || bins.length === 0) {
    return [];
  }
  const binHz = sampleRate / fftSize;
  const energies: number[] = [];

  for (const band of bands) {
    const start = Math.max(0, Math.floor(band.lowHz / binHz));
    const end = Math.min(
      bins.length,
      Math.max(start + 1, Math.ceil(band.highHz / binHz)),
    );
    let sum = 0;
    for (let j = start; j < end; j += 1) {
      sum += bins[j] ?? 0;
    }
    const raw = sum / Math.max(1, end - start) / 255;
    if (raw <= NOISE_FLOOR) {
      energies.push(0);
    } else {
      const normalized = (raw - NOISE_FLOOR) / (1 - NOISE_FLOOR);
      energies.push(
        Math.min(1, Math.max(0, Math.pow(normalized, COMPRESSION_GAMMA))),
      );
    }
  }
  return energies;
}

export function smoothAttackRelease(
  current: number,
  target: number,
  attack = ATTACK_FACTOR,
  release = RELEASE_FACTOR,
): number {
  const factor = target > current ? attack : release;
  const next = current + (target - current) * factor;
  return next < 0.005 ? 0 : next;
}

export function quantizeEnergyLevel(energy: number): number {
  if (energy <= 0) {
    return 0;
  }
  return Math.min(
    AUDIO_AMPLITUDE_LEVELS - 1,
    Math.max(1, Math.round(energy * (AUDIO_AMPLITUDE_LEVELS - 1))),
  );
}

export interface AudioAnalyserState {
  status: AudioRhythmStatus;
  source: AudioCaptureSource | null;
  toggle: () => Promise<void>;
  stop: () => void;
}

export function useAudioAnalyser(
  barRefs: RefObject<(HTMLElement | null)[]>,
  barCount: number,
  preferSystemAudio = false,
): AudioAnalyserState {
  const [status, setStatus] = useState<AudioRhythmStatus>(
    AudioRhythmStatus.IDLE,
  );
  const [captureSource, setCaptureSource] = useState<AudioCaptureSource | null>(
    null,
  );
  const barCountRef = useRef(barCount);
  const smoothedRef = useRef<number[]>([]);
  const resourcesRef = useRef<{
    rafId: number | null;
    stream: MediaStream | null;
    context: AudioContext | null;
    source: MediaStreamAudioSourceNode | null;
    analyser: AnalyserNode | null;
  }>({
    rafId: null,
    stream: null,
    context: null,
    source: null,
    analyser: null,
  });

  useEffect(() => {
    barCountRef.current = barCount;
  }, [barCount]);

  const clearBarAttributes = useCallback(() => {
    const nodes = barRefs.current;
    if (!nodes) {
      return;
    }
    for (const node of nodes) {
      if (node) {
        delete node.dataset.audioLevel;
      }
    }
  }, [barRefs]);

  const stop = useCallback(() => {
    const res = resourcesRef.current;
    if (res.rafId !== null) {
      cancelAnimationFrame(res.rafId);
      res.rafId = null;
    }
    if (res.source) {
      try {
        res.source.disconnect();
      } catch {
        // Ignore disconnect failures.
      }
      res.source = null;
    }
    if (res.analyser) {
      try {
        res.analyser.disconnect();
      } catch {
        // Ignore disconnect failures.
      }
      res.analyser = null;
    }
    if (res.stream) {
      for (const track of res.stream.getTracks()) {
        track.stop();
      }
      res.stream = null;
    }
    if (res.context) {
      void res.context.close().catch(() => {});
      res.context = null;
    }
    smoothedRef.current = [];
    clearBarAttributes();
    setCaptureSource(null);
    setStatus(AudioRhythmStatus.IDLE);
  }, [clearBarAttributes]);

  useEffect(() => stop, [stop]);

  const toggle = useCallback(async () => {
    if (status === AudioRhythmStatus.ACTIVE) {
      stop();
      return;
    }

    const AudioCtx =
      typeof window !== 'undefined'
        ? window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext })
            .webkitAudioContext
        : undefined;

    if (
      !AudioCtx ||
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices?.getUserMedia
    ) {
      setStatus(AudioRhythmStatus.UNAVAILABLE);
      return;
    }

    try {
      let stream: MediaStream | null = null;
      let resolvedSource: AudioCaptureSource = AudioCaptureSource.MICROPHONE;

      if (
        preferSystemAudio &&
        typeof navigator.mediaDevices.getDisplayMedia === 'function'
      ) {
        try {
          const displayStream = await navigator.mediaDevices.getDisplayMedia({
            audio: true,
            video: true,
          });
          for (const videoTrack of displayStream.getVideoTracks()) {
            videoTrack.stop();
            displayStream.removeTrack(videoTrack);
          }
          if (displayStream.getAudioTracks().length > 0) {
            stream = displayStream;
            resolvedSource = AudioCaptureSource.SYSTEM;
          } else {
            for (const track of displayStream.getTracks()) {
              track.stop();
            }
          }
        } catch {
          // Fall back to microphone input below.
        }
      }

      if (!stream) {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: false,
          },
          video: false,
        });
        resolvedSource = AudioCaptureSource.MICROPHONE;
      }

      const context = new AudioCtx();
      if (context.state === 'suspended') {
        await context.resume();
      }
      const source = context.createMediaStreamSource(stream);
      const analyser = context.createAnalyser();
      analyser.fftSize = FFT_SIZE;
      analyser.smoothingTimeConstant = SMOOTHING_TIME_CONSTANT;
      source.connect(analyser);

      const bins = new Uint8Array(analyser.frequencyBinCount);
      resourcesRef.current = {
        rafId: null,
        stream,
        context,
        source,
        analyser,
      };
      setCaptureSource(resolvedSource);
      setStatus(AudioRhythmStatus.ACTIVE);

      let cachedCount = -1;
      let cachedBands: readonly FrequencyBand[] = [];

      const renderFrame = () => {
        const count = barCountRef.current;
        if (count !== cachedCount) {
          cachedCount = count;
          cachedBands = buildLogFrequencyBands(count);
          smoothedRef.current = Array.from({ length: count }, () => 0);
        }

        analyser.getByteFrequencyData(bins);
        const targets = computeBandEnergies(
          bins,
          context.sampleRate,
          analyser.fftSize,
          cachedBands,
        );
        const smoothed = smoothedRef.current;
        const nodes = barRefs.current;

        for (let i = 0; i < count; i += 1) {
          const prev = smoothed[i] ?? 0;
          const next = smoothAttackRelease(prev, targets[i] ?? 0);
          smoothed[i] = next;

          const node = nodes?.[i];
          if (!node) {
            continue;
          }
          const level = quantizeEnergyLevel(next);
          if (level === 0) {
            delete node.dataset.audioLevel;
          } else {
            const levelStr = String(level);
            if (node.dataset.audioLevel !== levelStr) {
              node.dataset.audioLevel = levelStr;
            }
          }
        }

        resourcesRef.current.rafId = requestAnimationFrame(renderFrame);
      };

      resourcesRef.current.rafId = requestAnimationFrame(renderFrame);
    } catch {
      stop();
      setStatus(AudioRhythmStatus.DENIED);
    }
  }, [barRefs, preferSystemAudio, status, stop]);

  return { status, source: captureSource, toggle, stop };
}
