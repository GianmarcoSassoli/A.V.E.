import "server-only";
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

type ApiResponse<T> = {
  data: T;
};

const BACKEND_API_URL = (
  process.env.BACKEND_API_URL ?? "http://127.0.0.1:5001"
).replace(/\/$/, "");

async function fetchFromBackend<T>(path: string): Promise<T> {
  let response: Response;

  try {
    response = await fetch(`${BACKEND_API_URL}/api/v1${path}`, {
      cache: "no-store",
    });
  } catch (error) {
    throw new Error(
      `Could not reach the A.V.E. backend at ${BACKEND_API_URL}. Start the Flask service and try again.`,
      { cause: error },
    );
  }

  if (!response.ok) {
    throw new Error(`A.V.E. backend request failed with status ${response.status}.`);
  }

  const payload = (await response.json()) as ApiResponse<T>;
  return payload.data;
}

export function getScenarios(): Promise<Scenario[]> {
  return fetchFromBackend<Scenario[]>("/cases");
}

export function getScenario(id: string): Promise<Scenario | null> {
  return fetchFromBackend<Scenario>(`/cases/${encodeURIComponent(id)}`).catch((error) => {
    if (error instanceof Error && error.message.includes("status 404")) return null;
    throw error;
  });
}
