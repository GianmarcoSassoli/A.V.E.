import "server-only";
import casesFile from "@/cases/cases.json";
import type { Difficulty } from "@/lib/difficulty";
import { listCases } from "@/lib/pipeline/case-store";

// Only what the student may see before the interview. Facts, answers and
// hidden_from_patient stay on the server and never reach the client bundle.
export type Scenario = {
  id: string;
  difficulty: Difficulty;
  patientName: string;
  ageLabel: string;
  sex: string;
  task: string;
  uploaded: boolean;
};

// Built-in mock selection: one persona per difficulty level.
const SELECTION: { personaId: string; difficulty: Difficulty }[] = [
  { personaId: "cough-01-anxious", difficulty: "easy" },
  { personaId: "vision-01-dry", difficulty: "medium" },
  { personaId: "cough-01-dry", difficulty: "hard" },
];

const BUILT_IN: Scenario[] = SELECTION.map(({ personaId, difficulty }) => {
  for (const c of casesFile.cases) {
    const persona = c.personas.find((p) => p.persona_id === personaId);
    if (persona) {
      return {
        id: `${personaId}-${difficulty}`,
        difficulty,
        patientName: persona.name,
        ageLabel: `${c.demographics.age} years`,
        sex: c.demographics.sex,
        task: c.student_task,
        uploaded: false,
      };
    }
  }
  throw new Error(`Persona ${personaId} not found in cases/cases.json`);
});

/** Built-in cases plus uploaded cases the teacher approved. Pending cases are never playable. */
export function getScenarios(): Scenario[] {
  const uploaded = listCases()
    .filter((c) => c.status === "approved" && c.difficulty)
    .map<Scenario>((c) => ({
      id: c.case_id,
      difficulty: c.difficulty!,
      patientName: c.case.persona.name,
      ageLabel: c.case.demographics.age_band === "unknown" ? "Age unknown" : `${c.case.demographics.age_band} years`,
      sex: c.case.demographics.sex,
      task: c.case.student_task,
      uploaded: true,
    }));
  return [...BUILT_IN, ...uploaded];
}

export function getScenario(id: string): Scenario | undefined {
  return getScenarios().find((scenario) => scenario.id === id);
}

export function getPendingCases(): { id: string; title: string; createdAt: string }[] {
  return listCases()
    .filter((c) => c.status === "pending")
    .map((c) => ({ id: c.case_id, title: c.case.title, createdAt: c.created_at }));
}
