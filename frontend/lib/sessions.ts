import { backendGet } from "@/lib/backend";
import type { FeedbackReport, FeedbackTurn } from "@/lib/feedback";

// Finished practice sessions from the Flask API: each one is saved when the
// feedback report of an ended interview is generated.

export type SessionSummary = {
  id: string;
  scenarioId: string;
  createdAt: string;
  totalScore: number | null;
  /** One line from the report's numbers, e.g. "Uncovered 7 of 12 case facts; …". */
  summary: string;
  turnCount: number;
  areaScores: Partial<AreaScores>;
  factsCovered: number;
  factsTotal: number;
};

export type AreaScores = { history: number; communication: number; structure: number };
export const AREA_LABEL: Record<keyof AreaScores, string> = {
  history: "History",
  communication: "Communication",
  structure: "Structure",
};

/** GET /api/v1/progress: averages use each patient's latest session. */
export type Progress = {
  sessionCount: number;
  patientsPractised: number;
  averageScore: number | null;
  /** Mean change from first to latest score over patients practised more than once. */
  improvement: number | null;
  retriedPatients: number;
  /** Average of each patient's first session, to compare with averageScore. */
  firstAverageScore: number | null;
  areaAverages: { [K in keyof AreaScores]: number | null };
  firstAreaAverages: { [K in keyof AreaScores]: number | null };
  trend: { sessionId: string; scenarioId: string; createdAt: string; totalScore: number | null }[];
  missedTopics: { topic: string; missed: number; sessions: number }[];
};

export type SessionDetail = SessionSummary & { turns: FeedbackTurn[]; report: FeedbackReport };

export async function getSessions(scenarioId?: string): Promise<SessionSummary[]> {
  const query = scenarioId ? `?scenario_id=${encodeURIComponent(scenarioId)}` : "";
  return (await backendGet<SessionSummary[]>(`/sessions${query}`)) ?? [];
}

export async function getProgress(): Promise<Progress | null> {
  return backendGet<Progress>("/progress");
}

export async function getSession(id: string): Promise<SessionDetail | null> {
  return backendGet<SessionDetail>(`/sessions/${encodeURIComponent(id)}`);
}

/** Score band, the same thresholds as the feedback report. */
export function scoreBand(value: number): "good" | "fair" | "poor" {
  return value >= 75 ? "good" : value >= 45 ? "fair" : "poor";
}

export function formatSessionDate(iso: string): string {
  return new Date(iso).toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}
