import { PUBLIC_BACKEND_URL } from "@/lib/backend";

// Feedback coach report from the Flask API (POST /api/v1/feedback). The report never
// holds a fact's clinical truth: covered facts carry the patient's own words, missed
// facts only their topic and a question the student could have asked.

export type FeedbackTurn = { role: "student" | "patient"; text: string };

export type CoveredFact = { id: string; topic: string; key: boolean; level: "full"; evidence: string };
export type MissedFact = {
  id: string;
  topic: string;
  key: boolean;
  level: "vague" | "none";
  suggested_question: string;
};

export type CriterionResult = {
  id: string;
  label: string;
  score: number;
  max: number;
  note: string;
  /** "llm" = rated by the model; "llm+rule" = model rating capped by a rule in code. */
  method: "llm" | "llm+rule";
};

type Areas = { history: number; communication: number; structure: number };

export type FeedbackReport = {
  scenario_id: string;
  total_score: number;
  area_scores: Areas;
  area_weights: Areas;
  facts_covered: CoveredFact[];
  facts_missed: MissedFact[];
  communication: CriterionResult[];
  structure: CriterionResult[];
  strengths: string[];
  tips: { tip: string; quote: string }[];
  meta: { model: string; source: string; llm_ms: number; server_ms: number; turns: number };
};

export type FeedbackState =
  | { status: "loading" }
  | { status: "empty" }
  | { status: "error"; message: string }
  | { status: "ready"; report: FeedbackReport; totalMs: number };

export async function fetchFeedback(
  scenarioId: string,
  turns: FeedbackTurn[],
  signal?: AbortSignal,
): Promise<FeedbackReport> {
  const response = await fetch(`${PUBLIC_BACKEND_URL}/api/v1/feedback`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ scenario_id: scenarioId, turns }),
    signal,
  });
  const body = (await response.json().catch(() => ({}))) as {
    data?: FeedbackReport;
    error?: { message: string };
  };
  if (!response.ok || !body.data) {
    throw new Error(body.error?.message ?? `The feedback could not be generated (${response.status}).`);
  }
  return body.data;
}
