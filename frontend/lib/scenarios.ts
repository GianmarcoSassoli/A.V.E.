import type { TtsProvider } from "@d-id/client-sdk";
import type { Difficulty } from "@/lib/difficulty";
import { backendGet } from "@/lib/backend";

// Student-safe scenario summaries from the Flask API: the built-in selection
// plus uploaded cases a teacher approved. Facts and answers stay in the backend.
export type Scenario = {
  id: string;
  caseId: string;
  personaId: string | null;
  difficulty: Difficulty;
  patientName: string;
  age: number | null;
  ageLabel: string;
  sex: string;
  task: string;
  /** What the patient says first; the interview starts with it. */
  openingLine: string;
  uploaded: boolean;
  /** This case's own D-ID agent (face + voice), or null: the interview then runs text-only. */
  avatar: {
    agentId: string;
    clientKey: string;
    /** D-ID voice for lines without an emotion (the opening line), or null for the agent's own. */
    voice?: TtsProvider | null;
  } | null;
};

export type PendingCase = { id: string; title: string; createdAt: string };

export async function getScenarios(): Promise<Scenario[]> {
  return (await backendGet<Scenario[]>("/cases")) ?? [];
}

export async function getScenario(id: string): Promise<Scenario | null> {
  return backendGet<Scenario>(`/cases/${encodeURIComponent(id)}`);
}

export async function getPendingCases(): Promise<PendingCase[]> {
  return (await backendGet<PendingCase[]>("/authoring/cases?status=pending")) ?? [];
}
