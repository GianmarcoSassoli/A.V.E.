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
  /** Start listening. Completion is delivered through the constructor callback. */
  start(handlers: {
    onPartial?: (text: string) => void;
    onError?: (message: string) => void;
  }): void;
  /** Stop listening and emit the best transcript received so far. */
  stop(): void;
}

// --- Web Speech API implementation ---------------------------------------

// The DOM lib does not ship types for SpeechRecognition, so we declare the
// minimum we use.
type SpeechRecognitionLike = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  start: () => void;
  stop: () => void;
  abort: () => void;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
};

type SpeechRecognitionEventLike = {
  resultIndex: number;
  results: ArrayLike<ArrayLike<{ transcript: string; confidence?: number }> & { isFinal: boolean }>;
};

function getSpeechRecognitionCtor(): (new () => SpeechRecognitionLike) | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as {
    SpeechRecognition?: new () => SpeechRecognitionLike;
    webkitSpeechRecognition?: new () => SpeechRecognitionLike;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

/** Join recognition segments without running adjacent words together. */
function joinSegments(segments: string[]): string {
  return segments
    .map((segment) => segment.trim())
    .filter(Boolean)
    .join(" ")
    .replace(/\s+([,?.!;:])/g, "$1")
    .trim();
}

class WebSpeechEngine implements SttEngine {
  private recognition: SpeechRecognitionLike | null = null;
  private latestText = "";
  private finalText = "";
  private completed = false;
  private fatalError = false;

  constructor(
    private readonly lang: string,
    private readonly onDone: (result: SttResult) => void,
  ) {}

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

    // A new engine is created for every question, but guarding this makes a
    // double click harmless and avoids the browser's InvalidStateError.
    if (this.recognition) return;

    this.latestText = "";
    this.finalText = "";
    this.completed = false;
    this.fatalError = false;

    const recognition = new Ctor();
    recognition.lang = this.lang;
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;

    recognition.onresult = (event) => {
      const finalSegments: string[] = [];
      const interimSegments: string[] = [];

      // Chrome keeps all results from this recognition session in the list.
      // Rebuilding avoids duplicated phrases when an interim result is replaced.
      for (let index = 0; index < event.results.length; index++) {
        const result = event.results[index];
        const transcript = result[0]?.transcript ?? "";
        if (result.isFinal) finalSegments.push(transcript);
        else interimSegments.push(transcript);
      }

      this.finalText = joinSegments(finalSegments);
      this.latestText = joinSegments([...finalSegments, ...interimSegments]);
      handlers.onPartial?.(this.latestText);
    };

    recognition.onerror = (event) => {
      if (event.error === "aborted") return;

      if (event.error === "no-speech") {
        handlers.onError?.("No speech was detected. Check your microphone and try again.");
        return;
      }

      this.fatalError = true;
      const messages: Record<string, string> = {
        "not-allowed": "Microphone access was blocked. Allow the microphone for this site, then try again.",
        "service-not-allowed": "Browser speech recognition is blocked. Check the site's microphone permissions.",
        "audio-capture": "No working microphone was found. Check your input device and browser permissions.",
        network: "The browser's speech-recognition service could not be reached. Check your connection and try again.",
        language: `Speech recognition does not support ${this.lang} on this device.`,
      };
      handlers.onError?.(messages[event.error] ?? `Speech recognition error: ${event.error}`);
    };

    recognition.onend = () => {
      this.recognition = null;
      if (this.completed) return;
      this.completed = true;

      // stop() often arrives before Chrome promotes the current interim result
      // to final. Use the visible interim transcript as a fallback so words the
      // student saw on screen are not discarded.
      const text = this.latestText || this.finalText;
      this.onDone({ text: this.fatalError ? "" : text });
    };

    this.recognition = recognition;
    try {
      recognition.start();
    } catch (error) {
      this.recognition = null;
      this.completed = true;
      handlers.onError?.(
        error instanceof Error ? `Could not start speech recognition: ${error.message}` : "Could not start speech recognition.",
      );
    }
  }

  stop(): void {
    const recognition = this.recognition;
    if (!recognition) return;
    try {
      recognition.stop();
    } catch {
      // The browser may have ended recognition itself between the click and this
      // call. Its onend callback remains responsible for completion.
    }
  }
}

export function getSttEngine(
  lang: string,
  onDone: (result: SttResult) => void,
): SttEngine {
  return new WebSpeechEngine(lang, onDone);
}
