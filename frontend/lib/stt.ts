// Speech-to-text seam.
//
// The MVP uses the browser's built-in Web Speech API (free, no key, best in
// Chrome/Edge). To swap in Whisper, Deepgram, etc. later, implement the same
// SttEngine interface and return it from getSttEngine().

export interface SttResult {
  text: string;
}

export interface SttEngine {
  /** True if this engine can run in the current browser. */
  isSupported(): boolean;
  /** Start listening. Resolves with the final transcript when the user stops. */
  start(handlers: {
    onPartial?: (text: string) => void;
    onError?: (message: string) => void;
  }): void;
  /** Stop listening and emit the final result. */
  stop(): void;
}

// --- Web Speech API implementation ---------------------------------------

// The DOM lib does not ship types for SpeechRecognition, so we declare the
// minimum we use.
type SpeechRecognitionLike = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  start: () => void;
  stop: () => void;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
};

type SpeechRecognitionEventLike = {
  results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }>;
};

function getSpeechRecognitionCtor(): (new () => SpeechRecognitionLike) | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as {
    SpeechRecognition?: new () => SpeechRecognitionLike;
    webkitSpeechRecognition?: new () => SpeechRecognitionLike;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

class WebSpeechEngine implements SttEngine {
  private recognition: SpeechRecognitionLike | null = null;
  private finalText = "";
  private onDone?: (result: SttResult) => void;

  constructor(
    private lang: string,
    onDone: (result: SttResult) => void,
  ) {
    this.onDone = onDone;
  }

  isSupported(): boolean {
    return getSpeechRecognitionCtor() !== null;
  }

  start(handlers: {
    onPartial?: (text: string) => void;
    onError?: (message: string) => void;
  }): void {
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      handlers.onError?.("Speech recognition is not supported in this browser. Try Chrome or Edge.");
      return;
    }

    this.finalText = "";
    const recognition = new Ctor();
    recognition.lang = this.lang;
    recognition.continuous = true;
    recognition.interimResults = true;

    // In continuous mode event.results holds every result since start(), so the
    // transcript is rebuilt from scratch on each event instead of appended to.
    recognition.onresult = (event) => {
      let final = "";
      let interim = "";
      for (let i = 0; i < event.results.length; i++) {
        const result = event.results[i];
        const transcript = result[0]?.transcript ?? "";
        if (result.isFinal) {
          final += transcript;
        } else {
          interim += transcript;
        }
      }
      this.finalText = final;
      handlers.onPartial?.((final + interim).trim());
    };

    recognition.onerror = (event) => {
      // "no-speech" and "aborted" just mean nothing was said; onend handles it.
      if (event.error === "no-speech" || event.error === "aborted") return;
      const message =
        event.error === "not-allowed" || event.error === "service-not-allowed"
          ? "Microphone access was blocked. Allow the microphone for this site, or type your question."
          : `Speech recognition error: ${event.error}`;
      handlers.onError?.(message);
    };

    recognition.onend = () => {
      this.onDone?.({ text: this.finalText.trim() });
    };

    this.recognition = recognition;
    recognition.start();
  }

  stop(): void {
    this.recognition?.stop();
  }
}

export function getSttEngine(
  lang: string,
  onDone: (result: SttResult) => void,
): SttEngine {
  return new WebSpeechEngine(lang, onDone);
}
