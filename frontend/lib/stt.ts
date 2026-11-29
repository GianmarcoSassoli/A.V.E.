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
  onaudiostart?: (() => void) | null;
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

/** Browsers that expose the Web Speech API but have no recognition service behind it:
 * every session fails with the error "network". Brave is the common one (navigator.brave). */
export function speechServiceMissing(): string | null {
  if (typeof navigator === "undefined") return null;
  if ((navigator as Navigator & { brave?: unknown }).brave) {
    return (
      "Brave has no speech-recognition service, so voice input cannot work in it. For voice, open the app " +
      "in Google Chrome or Microsoft Edge (Safari may work too), or keep going by typing."
    );
  }
  return null;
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

// --- Hands-free conversation -----------------------------------------------
//
// Like a voice assistant: the microphone stays open, a pause ends the student's
// turn, and speaking over the patient interrupts it. Without a headset the
// microphone also hears the patient through the speakers, so while the patient
// talks the words heard are compared with the line being spoken: only words that
// are not in that line count as the student. Short backchannels ("mm-hmm") while
// the patient talks are ignored, as a person would.

export type HandsFreeHandlers = {
  /** The student's words in the current turn so far ("" when there are none). */
  onPartial(text: string): void;
  /** The student finished a turn (a pause of `endSilenceMs`, timed by the voice gate when it is on). */
  onUtterance(text: string): void;
  /** The student started speaking over the patient. */
  onBargeIn(): void;
  /** `fatal`: listening stopped (e.g. microphone blocked). */
  onError(message: string, fatal: boolean): void;
  /** Recognition is capturing audio for the first time since start(): a second use of the
   * microphone (the voice gate) can open now without racing it. */
  onAudioStart?(): void;
  /** Recognition kept stopping while the voice gate was attached, so the gate was dropped:
   * close its microphone stream. Listening goes on without the loudness check. */
  onGateDropped?(): void;
};

/** Tells whether a close voice was just heard (see lib/voiceGate.ts). */
export interface CloseVoiceDetector {
  heardVoiceWithin(ms: number, strict?: boolean): boolean;
  /** When a close voice was last heard (performance.now() time). */
  readonly lastVoiceTime: number;
}
/** How far recognition results may lag the audio they come from. */
const RESULT_LAG_MS = 1_200;
/** A result covers the audio since the previous one, so the voice may be that old, up to
 * this: a cold recognizer (the first words after the mic opens) answers a short "hi" well
 * over RESULT_LAG_MS after it was said. */
const MAX_RESULT_WINDOW_MS = 3_000;
/** With the voice gate, the pause is timed from the student's real end of speech, not from
 * the last (lagging) recognition result; the last result must be this old, so trailing
 * words still arrive. */
const RESULT_SETTLE_MS = 300;
const QUIET_POLL_MS = 50;

/** Words that interrupt on their own when said over the patient. */
const INTERRUPT_WORDS = new Set(["sorry", "wait", "stop", "excuse", "hold", "hang", "pardon"]);
/** How many words the student must say over the patient, not in the patient's line, to cut in. */
const BARGE_IN_WORDS = 2;

function tokens(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .split(/\s+/)
    .map((word) => word.replace(/[^a-z0-9']/g, ""))
    .filter(Boolean);
}

/** Sessions shorter than this count as "stopped right away". */
const QUICK_END_MS = 1_000;
/** After this many quick ends in a row with the voice gate attached, listen without it. */
const DROP_GATE_AFTER = 2;
/** After this many quick ends in a row, give up and say why. */
const GIVE_UP_AFTER = 5;

/** Why recognition keeps stopping, from the browser's error codes in the streak of quick ends. */
function keepsStoppingMessage(errors: string[]): string {
  if (errors.includes("network")) {
    return (
      "This browser cannot reach its speech-recognition service (error \"network\"). Voice input works in " +
      "Google Chrome and Microsoft Edge (Safari may too); Brave, Arc, Opera and other Chromium browsers have no " +
      "such service, and a VPN or a network that blocks Google can cause it too. You can keep going by typing."
    );
  }
  const codes = [...new Set(errors)].filter(Boolean);
  if (codes.length) {
    return `Speech recognition keeps stopping (browser error: ${codes.join(", ")}). Check the microphone, then start again, or type.`;
  }
  return (
    "Speech recognition keeps stopping right after it starts, without an error. Another app may be using the " +
    "microphone, or the selected input may be muted. Check the microphone, then start again, or type."
  );
}

const FATAL_ERRORS: Record<string, string> = {
  "not-allowed": "Microphone access was blocked. Allow the microphone for this site, then try again.",
  "service-not-allowed": "Browser speech recognition is blocked. Check the site's microphone permissions.",
  "audio-capture": "No working microphone was found. Check your input device and browser permissions.",
  language: "Speech recognition does not support this language on this device.",
};

export class HandsFreeListener {
  private recognition: SpeechRecognitionLike | null = null;
  private active = false;
  /** First result of the current recognition session that belongs to the current turn. */
  private startIndex = 0;
  private seenResults = 0;
  private utterance = "";
  /** Leading words of the current turn that were the patient's voice, not the student. */
  private skipWords = 0;
  private silenceTimer: ReturnType<typeof setTimeout> | null = null;
  /** Polls the voice gate for the end of the student's speech while a turn is open. */
  private quietTimer: ReturnType<typeof setInterval> | null = null;
  private lastResultAt = 0;
  /** When any result last came in, whether or not it counted: the start of the audio the next one covers. */
  private previousResultAt = 0;
  private restartTimer: ReturnType<typeof setTimeout> | null = null;
  /** Words of the patient's current or just-finished line: stripped from the start of a turn. */
  private echo: Set<string> | null = null;
  /** The patient is speaking now (not just finished): only then can the student cut in, and
   * only then does speech need to be clearly louder than the echo. */
  private echoLive = false;
  private echoTimer: ReturnType<typeof setTimeout> | null = null;
  private bargedIn = false;
  private startedAt = 0;
  private quickEnds = 0;
  /** The browser's error codes during the current streak of quick ends. */
  private streakErrors: string[] = [];
  private sessionError: string | null = null;
  private audioStarted = false;
  /** Per result of the current session: whether a close voice was heard while it came in. */
  private voiced: boolean[] = [];
  /** Optional loudness check: results that come with no close voice are someone else. */
  gate: CloseVoiceDetector | null = null;

  constructor(
    private readonly lang: string,
    private readonly handlers: HandsFreeHandlers,
    private readonly endSilenceMs = 900,
  ) {}

  static isSupported(): boolean {
    return getSpeechRecognitionCtor() !== null;
  }

  get listening(): boolean {
    return this.active;
  }

  start(): void {
    if (this.active) return;
    this.active = true;
    this.quickEnds = 0;
    this.streakErrors = [];
    this.audioStarted = false;
    this.open();
  }

  /** Close the microphone; a turn in progress is dropped. */
  stop(): void {
    this.active = false;
    for (const timer of [this.silenceTimer, this.restartTimer, this.echoTimer]) if (timer) clearTimeout(timer);
    this.silenceTimer = this.restartTimer = this.echoTimer = null;
    this.stopQuietWatch();
    const recognition = this.recognition;
    this.recognition = null;
    try {
      recognition?.abort();
    } catch {
      // Already ended.
    }
    this.resetTurn();
    this.echo = null;
    this.echoLive = false;
  }

  /** The patient is saying `line`: words from it are not the student. */
  setEcho(line: string): void {
    if (this.echoTimer) clearTimeout(this.echoTimer);
    this.echoTimer = null;
    this.echo = new Set(tokens(line));
    this.echoLive = true;
    this.bargedIn = false;
  }

  /** The patient stopped. The student may speak at once; late recognition results of the
   * patient's voice are still stripped for `afterMs`. */
  clearEcho(afterMs = 1_500): void {
    this.echoLive = false;
    if (this.echoTimer) clearTimeout(this.echoTimer);
    this.echoTimer = setTimeout(() => {
      this.echoTimer = null;
      this.echo = null;
    }, afterMs);
  }

  private resetTurn() {
    this.utterance = "";
    this.skipWords = 0;
    this.startIndex = this.seenResults;
  }

  private open() {
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      this.active = false;
      this.handlers.onError("Speech recognition is not supported in this browser. Try Chrome or Edge.", true);
      return;
    }
    const recognition = new Ctor();
    recognition.lang = this.lang;
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;
    this.seenResults = 0;
    this.startIndex = 0;
    this.voiced = [];
    this.sessionError = null;
    this.previousResultAt = 0;

    recognition.onaudiostart = () => {
      if (this.recognition !== recognition || this.audioStarted) return;
      this.audioStarted = true;
      this.handlers.onAudioStart?.();
    };
    recognition.onresult = (event) => {
      if (this.recognition !== recognition) return;
      this.onResult(event);
    };
    recognition.onerror = (event) => {
      if (this.recognition === recognition) this.sessionError = event.error;
      if (event.error === "aborted" || event.error === "no-speech") return;
      console.warn("[speech] recognition error:", event.error);
      const fatal = FATAL_ERRORS[event.error];
      if (fatal) {
        this.stop();
        this.handlers.onError(fatal, true);
      } else if (event.error === "network") {
        this.handlers.onError("The browser's speech-recognition service could not be reached. Retrying…", false);
      }
    };
    recognition.onend = () => {
      if (this.recognition !== recognition) return;
      this.recognition = null;
      if (!this.active) return;
      // Chrome ends a continuous session after a while or on silence: finish the turn
      // in progress (the next session numbers its results from 0) and listen again.
      this.finishTurn();
      const lastedMs = Math.round(performance.now() - this.startedAt);
      if (lastedMs < QUICK_END_MS) {
        this.quickEnds += 1;
        if (this.sessionError) this.streakErrors.push(this.sessionError);
        console.warn("[speech] recognition stopped right away", {
          lastedMs, error: this.sessionError, inARow: this.quickEnds, voiceGate: Boolean(this.gate),
        });
      } else {
        this.quickEnds = 0;
        this.streakErrors = [];
      }
      // A second copy of the microphone can upset the browser's own capture on some
      // machines: try listening without the voice gate before giving up.
      if (this.quickEnds >= DROP_GATE_AFTER && this.gate) {
        console.warn("[speech] recognition keeps stopping with the voice gate on: listening without it.");
        this.gate = null;
        this.handlers.onGateDropped?.();
      }
      if (this.quickEnds > GIVE_UP_AFTER) {
        const message = keepsStoppingMessage(this.streakErrors);
        console.warn("[speech] giving up:", message);
        this.stop();
        this.handlers.onError(message, true);
        return;
      }
      this.restartTimer = setTimeout(() => {
        this.restartTimer = null;
        if (this.active) this.open();
      }, this.quickEnds ? 300 * this.quickEnds : 0);
    };

    this.recognition = recognition;
    this.startedAt = performance.now();
    try {
      recognition.start();
    } catch (error) {
      this.recognition = null;
      this.active = false;
      this.handlers.onError(
        error instanceof Error ? `Could not start speech recognition: ${error.message}` : "Could not start speech recognition.",
        true,
      );
    }
  }

  private onResult(event: SpeechRecognitionEventLike) {
    this.seenResults = event.results.length;
    // A phrase counts once a close voice was heard during any of its updates; while the
    // patient talks, the voice must be clearly louder than what is left of its echo.
    const now = performance.now();
    const voiceWindowMs = Math.min(MAX_RESULT_WINDOW_MS, Math.max(RESULT_LAG_MS, now - this.previousResultAt));
    this.previousResultAt = now;
    const closeVoice = this.gate ? this.gate.heardVoiceWithin(voiceWindowMs, this.echoLive) : true;
    for (let index = Math.max(event.resultIndex, this.startIndex); index < event.results.length; index++) {
      this.voiced[index] = this.voiced[index] || closeVoice;
    }
    const segments: string[] = [];
    for (let index = this.startIndex; index < event.results.length; index++) {
      if (this.voiced[index]) segments.push(event.results[index][0]?.transcript ?? "");
    }
    const words = joinSegments(segments).split(/\s+/).filter(Boolean);
    if (!closeVoice) {
      const latest = event.results[event.results.length - 1]?.[0]?.transcript;
      if (latest) console.info("[stt] ignored, no close voice heard:", latest, { windowMs: Math.round(voiceWindowMs) });
    }

    // While the patient talks, the leading words that are in its line are its own voice.
    if (this.echo) {
      let run = 0;
      while (run < words.length && tokens(words[run]).every((token) => this.echo!.has(token))) run++;
      this.skipWords = Math.max(this.skipWords, run);
    }
    const text = words.slice(this.skipWords).join(" ");

    // The pause ends the turn: timed from the last result, or sooner from the voice gate.
    this.lastResultAt = performance.now();
    if (this.silenceTimer) clearTimeout(this.silenceTimer);
    this.silenceTimer = setTimeout(() => this.finishTurn(), this.endSilenceMs);
    if (text) this.watchQuiet();

    if (text !== this.utterance) {
      this.utterance = text;
      this.handlers.onPartial(text);
    }
    if (this.echoLive && this.echo && !this.bargedIn && text) {
      const novel = tokens(text).filter((token) => !this.echo!.has(token));
      if (novel.length >= BARGE_IN_WORDS || novel.some((token) => INTERRUPT_WORDS.has(token))) {
        this.bargedIn = true;
        this.handlers.onBargeIn();
      }
    }
  }

  /** Results lag the audio by up to a second, so the timer above ends a turn well after
   * the student went quiet. The voice gate hears the end of speech as it happens: once it
   * has been quiet for the pause, end the turn without waiting for the timer. */
  private watchQuiet() {
    if (this.quietTimer || !this.gate) return;
    this.quietTimer = setInterval(() => {
      const gate = this.gate;
      if (!gate || !this.utterance) return;
      const now = performance.now();
      // Only when the gate heard the voice behind the latest words (it may have been
      // attached mid-turn, or missed a soft voice): otherwise the timer decides.
      const heardLatest = gate.lastVoiceTime >= this.lastResultAt - RESULT_LAG_MS;
      if (heardLatest && now - gate.lastVoiceTime >= this.endSilenceMs && now - this.lastResultAt >= RESULT_SETTLE_MS) {
        this.finishTurn();
      }
    }, QUIET_POLL_MS);
  }

  private stopQuietWatch() {
    if (this.quietTimer) clearInterval(this.quietTimer);
    this.quietTimer = null;
  }

  private finishTurn() {
    if (this.silenceTimer) clearTimeout(this.silenceTimer);
    this.silenceTimer = null;
    this.stopQuietWatch();
    const text = this.utterance.trim();
    // Said over the patient without cutting in: an echo or a backchannel, not a turn.
    const overPatient = this.echoLive && !this.bargedIn;
    this.resetTurn();
    this.handlers.onPartial("");
    if (text && !overPatient) this.handlers.onUtterance(text);
  }
}
