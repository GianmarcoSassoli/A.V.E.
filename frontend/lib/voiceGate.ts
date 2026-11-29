// Voice gate: is someone speaking close to the microphone right now?
//
// The browser's speech recognition opens the microphone itself and transcribes
// everything it hears, including the patient's voice from the speakers and people
// talking nearby. This opens a second copy of the microphone with the browser's
// echo cancellation on (it removes what this page plays, such as the patient's
// WebRTC audio) and noise suppression, and measures its loudness. A recognised word
// only counts as the student's when this copy was clearly louder than the room just
// before: a close voice is ~15-20 dB louder than one a couple of metres away.

/** Loudness above the room's background level that counts as a close voice. */
const MARGIN_DB = 12;
/** Stricter margin while the patient talks, against what echo cancellation leaves of its voice. */
const STRICT_MARGIN_DB = 18;
/** Never treat sound quieter than this as a voice, however quiet the room. */
const MIN_VOICE_DB = -58;
const TICK_MS = 30;
/** Consecutive loud ticks that make a voice, so a click or a bump does not. */
const VOICED_TICKS = 3;
/** How fast the background level may rise (dB per second); it falls at once. */
const FLOOR_RISE_DB_PER_S = 1.5;

export class VoiceGate {
  private context: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private samples: Float32Array<ArrayBuffer> = new Float32Array(1024);
  private floor = -70;
  private loudTicks = 0;
  private strictTicks = 0;
  private lastVoiceAt = -Infinity;
  private lastStrictVoiceAt = -Infinity;
  /** Current loudness in dBFS, for a level meter. */
  level = -100;

  static isSupported(): boolean {
    return typeof navigator !== "undefined" && !!navigator.mediaDevices?.getUserMedia && typeof AudioContext !== "undefined";
  }

  async start(): Promise<void> {
    if (this.context) return;
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: false, channelCount: 1 },
    });
    const context = new AudioContext();
    const analyser = context.createAnalyser();
    analyser.fftSize = 1024;
    context.createMediaStreamSource(stream).connect(analyser);
    this.samples = new Float32Array(analyser.fftSize);
    this.stream = stream;
    this.context = context;
    // setInterval, not requestAnimationFrame: it keeps measuring when the tab is in the background.
    this.timer = setInterval(() => this.tick(analyser), TICK_MS);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.stream?.getTracks().forEach((track) => track.stop());
    this.stream = null;
    void this.context?.close().catch(() => undefined);
    this.context = null;
    this.level = -100;
  }

  /** The loudness a sound needs to count as a close voice. */
  threshold(strict = false): number {
    return Math.max(MIN_VOICE_DB, this.floor + (strict ? STRICT_MARGIN_DB : MARGIN_DB));
  }

  /** When a close voice was last heard (performance.now() time), -Infinity if never. */
  get lastVoiceTime(): number {
    return this.lastVoiceAt;
  }

  /** Whether a close voice was heard in the last `ms` (recognition results lag the audio). */
  heardVoiceWithin(ms: number, strict = false): boolean {
    const last = strict ? this.lastStrictVoiceAt : this.lastVoiceAt;
    return performance.now() - last <= ms;
  }

  private tick(analyser: AnalyserNode) {
    analyser.getFloatTimeDomainData(this.samples);
    let sum = 0;
    for (const sample of this.samples) sum += sample * sample;
    const level = 10 * Math.log10(sum / this.samples.length + 1e-12);
    this.level = level;

    // Background level: follows quiet moments down at once, and rises only slowly, so
    // speech does not raise it but a room that gets louder does.
    if (level < this.floor) this.floor = level;
    else this.floor += Math.min(level - this.floor, (FLOOR_RISE_DB_PER_S * TICK_MS) / 1000);

    const now = performance.now();
    this.loudTicks = level > this.threshold(false) ? this.loudTicks + 1 : 0;
    this.strictTicks = level > this.threshold(true) ? this.strictTicks + 1 : 0;
    if (this.loudTicks >= VOICED_TICKS) this.lastVoiceAt = now;
    if (this.strictTicks >= VOICED_TICKS) this.lastStrictVoiceAt = now;
  }
}
