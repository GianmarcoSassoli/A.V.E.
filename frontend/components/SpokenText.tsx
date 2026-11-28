"use client";

import { useEffect, useMemo, useState } from "react";

/** Rough speaking pace of the TTS voices: milliseconds per character, plus pauses. */
const MS_PER_CHAR = 62;
const COMMA_PAUSE_MS = 220;
const SENTENCE_PAUSE_MS = 420;

/** When each word of `text` is spoken, in ms after speech starts, at speed `rate` (1 = normal). */
function wordTimings(words: string[], rate: number): number[] {
  const timings: number[] = [];
  let at = 0;
  for (const word of words) {
    timings.push(at);
    at += ((word.length + 1) * MS_PER_CHAR) / rate;
    if (/[.!?…]["')]*$/.test(word)) at += SENTENCE_PAUSE_MS / rate;
    else if (/[,;:—–-]["')]*$/.test(word)) at += COMMA_PAUSE_MS / rate;
  }
  return timings;
}

/** A patient reply that appears word by word while the avatar says it. The whole text is
 * laid out from the start (hidden words keep their place), so the bubble does not grow
 * and the chat does not jump as words come in. */
export default function SpokenText({
  text,
  startedAt,
  rate = 1,
}: {
  text: string;
  /** `performance.now()` when the avatar started speaking. */
  startedAt: number;
  rate?: number;
}) {
  const words = useMemo(() => text.split(/(\s+)/), [text]);
  const timings = useMemo(
    () => wordTimings(words.filter((part) => part.trim()), rate > 0 ? rate : 1),
    [words, rate],
  );
  const [shown, setShown] = useState(0);

  useEffect(() => {
    let frame = 0;
    const tick = () => {
      const elapsed = performance.now() - startedAt;
      let count = 0;
      while (count < timings.length && timings[count] <= elapsed) count += 1;
      setShown(count);
      if (count < timings.length) frame = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(frame);
  }, [startedAt, timings]);

  let wordIndex = 0;
  return (
    <p className="spoken-text">
      {words.map((part, index) => {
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
