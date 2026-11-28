import type { Difficulty } from "@/lib/difficulty";

export type Scenario = {
  id: string;
  caseId: string;
  personaId: string;
  difficulty: Difficulty;
  patientName: string;
  age: number;
  sex: string;
  task: string;
};

// Temporary single-case catalogue while D-ID owns the patient conversation.
// The complete persona and clinical case are configured in D-ID Studio.
export const SCENARIOS: Scenario[] = [
  {
    id: "cough-01-anxious-easy",
    caseId: "cough-01",
    personaId: "cough-01-anxious",
    difficulty: "easy",
    patientName: "Margaret Doyle",
    age: 59,
    sex: "female",
    task: "Take a focused history from a 59-year-old woman with a cough and shortness of breath.",
  },
];

export function getScenario(id: string): Scenario | undefined {
  return SCENARIOS.find((scenario) => scenario.id === id);
}
