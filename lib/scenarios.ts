import "server-only";
import casesFile from "@/cases/cases.json";
import type { Difficulty } from "@/lib/difficulty";

// Only what the student may see before the interview. Facts, answers and
// hidden_from_patient stay on the server and never reach the client bundle.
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

// Mock selection for now: one persona per difficulty level.
const SELECTION: { personaId: string; difficulty: Difficulty }[] = [
  { personaId: "cough-01-anxious", difficulty: "easy" },
  { personaId: "vision-01-dry", difficulty: "medium" },
  { personaId: "cough-01-dry", difficulty: "hard" },
];

export const SCENARIOS: Scenario[] = SELECTION.map(({ personaId, difficulty }) => {
  for (const c of casesFile.cases) {
    const persona = c.personas.find((p) => p.persona_id === personaId);
    if (persona) {
      return {
        id: `${personaId}-${difficulty}`,
        caseId: c.case_id,
        personaId,
        difficulty,
        patientName: persona.name,
        age: c.demographics.age,
        sex: c.demographics.sex,
        task: c.student_task,
      };
    }
  }
  throw new Error(`Persona ${personaId} not found in cases/cases.json`);
});

export function getScenario(id: string): Scenario | undefined {
  return SCENARIOS.find((scenario) => scenario.id === id);
}
