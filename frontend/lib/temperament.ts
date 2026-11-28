// Patient temperaments a teacher can pick for an uploaded case. Keep in sync with
// backend/ave_engine/temperaments.py, which holds what each one does.
export type Temperament = "calm" | "anxious" | "angry" | "sad" | "dismissive";

export const TEMPERAMENTS: Temperament[] = ["calm", "anxious", "angry", "sad", "dismissive"];

export const TEMPERAMENT_LABEL: Record<Temperament, string> = {
  calm: "Calm",
  anxious: "Anxious → panicking",
  angry: "Angry → hostile",
  sad: "Sad / withdrawn",
  dismissive: "Dismissive / joking",
};

export const TEMPERAMENT_HINT: Record<Temperament | "none", string> = {
  none: "Plays the persona as written in the case file, with its own voice.",
  calm: "Composed and matter-of-fact; feelings stay mild.",
  anxious: "Close to panic, breathless and repetitive. Calms down when the fear is acknowledged and next steps are explained.",
  angry: "Furious about the wait, sarcastic and challenging. Calms down with an apology and explanations, not with “calm down”.",
  sad: "Low, slow and quiet, short answers. Opens up with warmth and patience.",
  dismissive: "Jokes everything away. Shows the real worry once taken seriously without a lecture.",
};
