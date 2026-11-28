// Kept apart from lib/scenarios.ts so client components can import it without
// pulling cases.json (facts and answers) into the browser bundle.
export type Difficulty = "easy" | "medium" | "hard";

export const DIFFICULTY_LABEL: Record<Difficulty, string> = {
  easy: "Easy",
  medium: "Medium",
  hard: "Hard",
};

