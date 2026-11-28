"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { VoiceMeter } from "@/lib/voiceMeter";

/** Starting guess of the TTS pace, in ms of voice per character (spaces included). Each
 * session corrects it from what the patient actually said (see `measuredMsPerChar`). */
export const DEFAULT_MS_PER_CHAR = 58;
const MIN_MS_PER_CHAR = 35;
const MAX_MS_PER_CHAR = 110;

// Without the audio (no meter), the pace is a plain clock with pauses added.
const COMMA_PAUSE_MS = 220;
const SENTENCE_PAUSE_MS = 420;

// With the audio: a silence this long is a pause between clauses or sentences.
const PAUSE_MS = 220;
/** At a pause, text that is behind catches up to the next clause end if it is this close. */
const MAX_CATCH_UP_MS = 1800;
/** Text that reaches a sentence end waits there for the voice's pause, at most this long. */
const MAX_HOLD_MS = 700;

type Word = { text: string; start: number; end: number; sentenceEnd: boolean; clauseEnd: boolean };

const SENTENCE_END = /[.!?…]["')]*$/;
const CLAUSE_END = /[,;:—–-]["')]*$/;

/** Words with their position in characters (each counts its length plus one space). */
function layoutWords(text: string): Word[] {
  let position = 0;
  return text
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => {
      const start = position;
      position += word.length + 1;
      return {
        text: word,
        start,
        end: position,
        sentenceEnd: SENTENCE_END.test(word),
        clauseEnd: CLAUSE_END.test(word),
      };
    });
}

/** Characters in `text`, as counted by the pace model. */
export function speechChars(text: string): number {
  return layoutWords(text).at(-1)?.end ?? 0;
}

const clampPace = (msPerChar: number) => Math.min(MAX_MS_PER_CHAR, Math.max(MIN_MS_PER_CHAR, msPerChar));

/** Blend a measured pace into the current one, ignoring utterances too short to tell. */
export function measuredMsPerChar(current: number, voicedMs: number, chars: number): number {
  if (chars < 20 || voicedMs < 800) return current;
  return clampPace(current * 0.4 + (voicedMs / chars) * 0.6);
}

/** How many words to show after `elapsed` ms by the clock alone (no audio to follow). */
function wordsByClock(words: Word[], elapsed: number, msPerChar: number): number {
  let at = 0;
  let count = 0;
  for (const word of words) {
    if (at > elapsed) break;
    count += 1;
    at += (word.end - word.start) * msPerChar;
    if (word.sentenceEnd) at += SENTENCE_PAUSE_MS;
    else if (word.clauseEnd) at += COMMA_PAUSE_MS;
  }
  return count;
}

/** A patient reply that appears word by word while the avatar says it. With the avatar's
 * audio it follows the real voice: the text moves only while there is sound, and at each
 * pause it lines up with the end of the clause or sentence just spoken. The whole text is
 * laid out from the start (hidden words keep their place), so the bubble does not grow. */
export default function SpokenText({
  text,
  startedAt,
  msPerChar,
  meter,
}: {
  text: string;
  /** `performance.now()` when the avatar started speaking. */
  startedAt: number;
  /** Expected pace for this reply, voice rate included. */
  msPerChar: number;
  /** The avatar's audio, reset when it started speaking; null to go by the clock. */
  meter: VoiceMeter | null;
}) {
  const words = useMemo(() => layoutWords(text), [text]);
  const parts = useMemo(() => text.split(/(\s+)/), [text]);
  const [shown, setShown] = useState(0);
  const meterRef = useRef(meter);

  useEffect(() => {
    const voice = meterRef.current;
    let frame = 0;
    let shownSoFar = 0;
    // The text position (in characters) is anchored at the last pause it lined up with.
    let pace = clampPace(msPerChar);
    let anchorPos = 0;
    let anchorVoiced = 0;
    let pauseHandled = false;

    const show = (count: number) => {
      if (count <= shownSoFar) return;
      shownSoFar = count;
      setShown(count);
    };

    const tick = () => {
      if (!voice) {
        show(wordsByClock(words, performance.now() - startedAt, pace));
      } else {
        const voiced = voice.voicedMs();
        let position = anchorPos + (voiced - anchorVoiced) / pace;

        // Do not run into the next sentence before the voice pauses for this one.
        const sentenceEnd = words.find((word) => word.sentenceEnd && word.end > anchorPos);
        if (sentenceEnd && position > sentenceEnd.end) {
          if ((position - sentenceEnd.end) * pace < MAX_HOLD_MS) position = sentenceEnd.end;
          else {
            // The voice ran on without a pause: carry on from the sentence end.
            anchorPos = sentenceEnd.end;
            anchorVoiced = voiced;
            position = sentenceEnd.end;
          }
        }

        // A pause in the voice: line up with the clause or sentence just finished.
        if (voice.silenceMs() < PAUSE_MS) pauseHandled = false;
        else if (!pauseHandled && voiced - anchorVoiced > 150) {
          pauseHandled = true;
          const target = words.find((word) => (word.sentenceEnd || word.clauseEnd) && word.end >= position - 3);
          if (target && (target.end - position) * pace <= MAX_CATCH_UP_MS) {
            // The stretch just spoken also tells the real pace, for the rest of this reply.
            if (target.end > anchorPos) {
              pace = measuredMsPerChar(pace, voiced - anchorVoiced, target.end - anchorPos);
            }
            anchorPos = target.end;
            anchorVoiced = voiced;
            position = target.end;
          }
        }

        show(words.filter((word) => word.start < position).length);
      }
      if (shownSoFar < words.length) frame = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(frame);
  }, [msPerChar, startedAt, words]);

  let wordIndex = 0;
  return (
    <p className="spoken-text">
      {parts.map((part, index) => {
        if (!part.trim()) return part;
        const visible = wordIndex++ < shown;
        return (
          <span key={index} className={`spoken-word ${visible ? "spoken-word-visible" : ""}`}>
            {part}
          </span>
        );
      })}
    </p>
  );
}
