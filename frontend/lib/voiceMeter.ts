/** Listens to the avatar's audio (the D-ID WebRTC stream) to tell when the patient is
 * actually making sound, so the reply text can follow the real voice instead of a guess.
 * The audio goes only into an analyser, never to the speakers: the video element still
 * plays it, so nothing is heard twice. */
export type VoiceMeter = {
  /** Start counting from zero for a new utterance. */
  reset(): void;
  /** Milliseconds of voice (sound, not pauses) since the last reset. */
  voicedMs(): number;
  /** Milliseconds since the voice last made sound (0 while it is speaking). */
  silenceMs(): number;
  close(): void;
};

/** RMS level above which the stream counts as voice. TTS over WebRTC is silent in pauses. */
const VOICE_LEVEL = 0.01;
/** Gaps shorter than this between sounds (stops, consonants) still count as voice. */
const HANGOVER_MS = 90;
const SAMPLE_EVERY_MS = 20;

export function createVoiceMeter(stream: MediaStream): VoiceMeter | null {
  if (typeof window === "undefined" || !window.AudioContext || stream.getAudioTracks().length === 0) {
    return null;
  }
  let context: AudioContext;
  try {
    context = new AudioContext();
    const analyser = context.createAnalyser();
    analyser.fftSize = 1024;
    context.createMediaStreamSource(stream).connect(analyser);
    const samples = new Float32Array(analyser.fftSize);

    let voiced = 0;
    let lastVoiceAt = -Infinity;
    let lastTick = performance.now();
    const timer = window.setInterval(() => {
      const now = performance.now();
      // A throttled background tab must not count a long gap as speech.
      const elapsed = Math.min(now - lastTick, 100);
      lastTick = now;
      analyser.getFloatTimeDomainData(samples);
      let sum = 0;
      for (const sample of samples) sum += sample * sample;
      if (Math.sqrt(sum / samples.length) > VOICE_LEVEL) lastVoiceAt = now;
      if (now - lastVoiceAt <= HANGOVER_MS) voiced += elapsed;
    }, SAMPLE_EVERY_MS);

    return {
      reset() {
        voiced = 0;
        lastVoiceAt = -Infinity;
        if (context.state === "suspended") void context.resume().catch(() => undefined);
      },
      voicedMs: () => voiced,
      silenceMs: () => Math.max(0, performance.now() - lastVoiceAt - HANGOVER_MS),
      close() {
        window.clearInterval(timer);
        void context.close().catch(() => undefined);
      },
    };
  } catch {
    return null;
  }
}
