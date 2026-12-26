export interface TtsSpeakCallbacks {
  readonly onEnd?: () => void;
  readonly onError?: (reason: string) => void;
}

export interface TtsPlayer {
  isSupported(): boolean;
  speak(text: string, callbacks?: TtsSpeakCallbacks): void;
  stop(): void;
}

const CJK_RE = /[\u4e00-\u9fff]/u;

export function sanitizeMarkdownForSpeech(markdown: string): string {
  if (!markdown.trim()) {
    return '';
  }
  return markdown
    .replace(/```[\s\S]*?```/gu, ' 已输出一段代码。 ')
    .replace(/!\[([^\]]*)\]\([^)]*\)/gu, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/gu, '$1')
    .replace(/`([^`]+)`/gu, '$1')
    .replace(/^\s{0,3}#{1,6}\s+/gmu, '')
    .replace(/^\s*>\s?/gmu, '')
    .replace(/^\s*[-*+]\s+/gmu, '')
    .replace(/^\s*\d+\.\s+/gmu, '')
    .replace(/^\s*([-*_]){3,}\s*$/gmu, '')
    .replace(/(\*\*|__|\*|_|~~)/gu, '')
    .replace(/<[^>]+>/gu, '')
    .replace(/\s+/gu, ' ')
    .trim();
}

export function createBrowserTtsPlayer(): TtsPlayer {
  const getSynth = (): SpeechSynthesis | null => {
    if (
      typeof window === 'undefined' ||
      typeof window.speechSynthesis === 'undefined' ||
      typeof SpeechSynthesisUtterance === 'undefined'
    ) {
      return null;
    }
    return window.speechSynthesis;
  };

  return {
    isSupported(): boolean {
      return getSynth() !== null;
    },

    speak(text: string, callbacks?: TtsSpeakCallbacks): void {
      const synth = getSynth();
      if (!synth) {
        callbacks?.onError?.('当前环境不支持本地语音朗读。');
        return;
      }
      const cleaned = sanitizeMarkdownForSpeech(text);
      if (!cleaned) {
        callbacks?.onEnd?.();
        return;
      }

      synth.cancel();
      const utterance = new SpeechSynthesisUtterance(cleaned);
      const preferZh = CJK_RE.test(cleaned);
      utterance.lang = preferZh ? 'zh-CN' : 'en-US';

      const voices = synth.getVoices();
      const matchedVoice = voices.find((voice) =>
        preferZh
          ? voice.lang.toLowerCase().startsWith('zh')
          : voice.lang.toLowerCase().startsWith('en'),
      );
      if (matchedVoice) {
        utterance.voice = matchedVoice;
      }

      utterance.onend = () => {
        callbacks?.onEnd?.();
      };
      utterance.onerror = (event) => {
        if (event.error === 'interrupted' || event.error === 'canceled') {
          return;
        }
        callbacks?.onError?.('本地语音朗读失败。');
      };
      synth.speak(utterance);
    },

    stop(): void {
      getSynth()?.cancel();
    },
  };
}
