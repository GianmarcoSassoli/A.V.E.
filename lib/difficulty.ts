// Kept apart from lib/scenarios.ts so client components can import it without
// pulling cases.json (facts and answers) into the browser bundle.
export type Difficulty = "easy" | "medium" | "hard";

export const DIFFICULTY_LABEL: Record<Difficulty, string> = {
  easy: "Easy",
  medium: "Medium",
  hard: "Hard",
};

export const DIFFICULTY_HINT: Record<Difficulty, string> = {
  easy: "Opens up readily. Most topics come out with a broad question.",
  medium: "Stays vague until you ask a direct, specific question.",
  hard: "Guards key facts. Needs follow-up probes and empathy.",
};
