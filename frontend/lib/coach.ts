// Coach mode: optional hints during the interview, built on the emotion the backend
// already returns with every patient reply ({label, intensity}, see emotion.py).
//
// A "moment" opens when the patient becomes distressed (a cue names the feeling and what
// helps). It stays open, and every following reply shows whether the student's answer
// helped, until the patient settles ("Well done"). The score counts moments, not turns:
// handled / moments opened.
//
// Pure functions only, so InterviewRoom keeps the state and this stays easy to test.

export type Emotion = { label: string; intensity: number };

/** Emotions a student should respond to, with how heavy each one is: scared at 0.7 is
 * more distress than worried at 0.7, so scared -> worried counts as calming down. */
const WEIGHT = {
  scared: 1,
  irritated: 0.9,
  sad: 0.85,
  worried: 0.75,
  embarrassed: 0.7,
  tired: 0.6,
} as const;
type Distress = keyof typeof WEIGHT;

/** Below this the feeling is too faint to be worth a hint. */
const CUE_MIN = 0.3;
/** How much distress must rise, with no moment open, to cue again. */
const CUE_RISE = 0.15;
/** Distress falling this much from the moment's level counts as handled... */
const BETTER_DROP = 0.1;
/** ...and rising this much as made worse. */
const WORSE_RISE = 0.1;

const FEELING: Record<Distress, string> = {
  worried: "seems worried",
  scared: "sounds frightened",
  sad: "seems low",
  irritated: "is getting irritated",
  embarrassed: "seems embarrassed",
  tired: "sounds exhausted",
};

const TIP: Record<Distress, string> = {
  worried: "Acknowledge the worry and explain what happens next.",
  scared: "Slow down, name the fear, and reassure them they are being looked after.",
  sad: "Give them space: a gentle open question, then let them talk.",
  irritated: "Acknowledge the frustration or apologise for the wait. Avoid “calm down”.",
  embarrassed: "Normalise it (“many people have this”) and keep a neutral, respectful tone.",
  tired: "Keep questions short and ask how they are coping.",
};

const PRAISE: Record<Distress, string> = {
  worried: "They sound less worried.",
  scared: "They sound calmer.",
  sad: "They are opening up a little.",
  irritated: "The tension eased.",
  embarrassed: "They seem more at ease.",
  tired: "They are coping a bit better.",
};

function isDistress(label: string): label is Distress {
  return label in WEIGHT;
}

/** How distressed the patient is, 0-1 (0 for neutral, relieved or cheerful). */
export function distress(emotion: Emotion | null | undefined): number {
  if (!emotion || !isDistress(emotion.label)) return 0;
  return WEIGHT[emotion.label] * Math.min(Math.max(emotion.intensity, 0), 1);
}

/** An open moment: the feeling the student should respond to and how strong it was. */
export type Moment = { emotion: Distress; level: number };

export type NoteKind = "cue" | "better" | "same" | "worse";
/** What the hint panel shows for the reply `replyId`. */
export type CoachNote = { replyId: string; kind: NoteKind; title: string; detail: string };

export type Step = {
  /** The moment still open after this reply, or null. */
  moment: Moment | null;
  note: CoachNote | null;
  /** A new moment opened (counts towards the total). */
  opened: boolean;
  /** The open moment was handled well. */
  handled: boolean;
};

/** One patient reply: judge the open moment against it, or look for a new one.
 * `previous` is the emotion of the reply before it. */
export function step(moment: Moment | null, previous: Emotion | null, replyId: string, current: Emotion): Step {
  const level = distress(current);
  const label = isDistress(current.label) ? current.label : null;

  if (moment) {
    const change = level - moment.level;
    if (change <= -BETTER_DROP || level < CUE_MIN) {
      return {
        moment: null, opened: false, handled: true,
        note: { replyId, kind: "better", title: "Well done", detail: PRAISE[moment.emotion] },
      };
    }
    const now = label ?? moment.emotion;
    if (change >= WORSE_RISE) {
      return {
        moment: { emotion: now, level }, opened: false, handled: false,
        note: { replyId, kind: "worse", title: "That made it harder", detail: `The patient ${FEELING[now]} now. ${TIP[now]}` },
      };
    }
    // About the same: keep the moment's level, so a slow improvement over two answers counts.
    return {
      moment: { emotion: now, level: moment.level }, opened: false, handled: false,
      note: { replyId, kind: "same", title: "Not there yet", detail: `The patient still ${FEELING[now]}. ${TIP[now]}` },
    };
  }

  if (!label || level < CUE_MIN) return { moment: null, note: null, opened: false, handled: false };
  const wasCalm = distress(previous) < CUE_MIN;
  const newFeeling = previous?.label !== current.label;
  if (!wasCalm && !newFeeling && level - distress(previous) < CUE_RISE) {
    return { moment: null, note: null, opened: false, handled: false };
  }
  return {
    moment: { emotion: label, level }, opened: true, handled: false,
    note: { replyId, kind: "cue", title: `The patient ${FEELING[label]}`, detail: TIP[label] },
  };
}

/** Running tally for the small "handled" counter. */
export type CoachScore = { handled: number; moments: number };

export const COACH_STORAGE_KEY = "ave.coach";
