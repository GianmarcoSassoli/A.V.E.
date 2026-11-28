"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { PUBLIC_BACKEND_URL } from "@/lib/backend";
import { DIFFICULTY_LABEL, type Difficulty } from "@/lib/difficulty";
import { TEMPERAMENTS, TEMPERAMENT_HINT, TEMPERAMENT_LABEL, type Temperament } from "@/lib/temperament";

const LEVELS: Difficulty[] = ["easy", "medium", "hard"];

type Props = {
  caseId: string;
  initialJson: string;
  initialDifficulty: Difficulty | null;
  initialTemperament: Temperament | null;
  suggested: { level: Difficulty; reason: string };
  status: "pending" | "approved";
};

export function CaseReview({ caseId, initialJson, initialDifficulty, initialTemperament, suggested, status }: Props) {
  const router = useRouter();
  const [json, setJson] = useState(initialJson);
  const [difficulty, setDifficulty] = useState<Difficulty | null>(initialDifficulty);
  const [temperament, setTemperament] = useState<Temperament | null>(initialTemperament);
  const [errors, setErrors] = useState<string[]>([]);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  let syntaxError: string | null = null;
  try {
    JSON.parse(json);
  } catch (error) {
    syntaxError = (error as Error).message;
  }

  async function submit(approve: boolean) {
    setBusy(true);
    setErrors([]);
    setMessage(null);
    try {
      const response = await fetch(`${PUBLIC_BACKEND_URL}/api/v1/authoring/cases/${encodeURIComponent(caseId)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: json, difficulty, temperament, approve }),
      });
      // A non-JSON reply (e.g. Flask's HTML 413 page) is a server error, not a network one.
      const result = (await response.json().catch(() => ({}))) as { ok?: boolean; errors?: string[]; avatarError?: string | null };
      if (!response.ok || !result.ok) {
        setErrors(result.errors ?? [`Save failed (${response.status}).`]);
        return;
      }
      if (approve && result.avatarError) {
        // Approved and playable, but without its own face: the interview runs text-only.
        setMessage(`Approved, but the patient's avatar could not be created: ${result.avatarError} Approve again to retry.`);
        router.refresh();
      } else if (approve) {
        router.push("/");
        router.refresh();
      } else {
        setMessage("Saved. The case is still pending.");
        router.refresh();
      }
    } catch {
      setErrors(["Could not reach the server."]);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="review-card">
      <div className="review-level">
        <div>
          <span className="section-kicker">Difficulty level</span>
          <p className="review-suggestion">
            Suggested: <span className={`difficulty difficulty-${suggested.level}`}>{DIFFICULTY_LABEL[suggested.level]}</span>{" "}
            {suggested.reason}
          </p>
        </div>
        <div className="level-picker" role="radiogroup" aria-label="Difficulty level">
          {LEVELS.map((level) => (
            <button
              key={level}
              type="button"
              role="radio"
              aria-checked={difficulty === level}
              className={`difficulty difficulty-${level} level-option ${difficulty === level ? "selected" : ""}`}
              onClick={() => setDifficulty(level)}
            >
              {DIFFICULTY_LABEL[level]}
            </button>
          ))}
        </div>
      </div>

      <div className="review-temperament">
        <span className="section-kicker">Temperament</span>
        <p className="review-suggestion">
          {TEMPERAMENT_HINT[temperament ?? "none"]} It also picks a matching voice when you save.
        </p>
        <div className="level-picker" role="radiogroup" aria-label="Temperament">
          {([null, ...TEMPERAMENTS] as (Temperament | null)[]).map((option) => (
            <button
              key={option ?? "none"}
              type="button"
              role="radio"
              aria-checked={temperament === option}
              className={`temperament level-option ${temperament === option ? "selected" : ""}`}
              onClick={() => setTemperament(option)}
            >
              {option ? TEMPERAMENT_LABEL[option] : "As written"}
            </button>
          ))}
        </div>
      </div>

      <label className="section-kicker" htmlFor="case-json">Case file (JSON)</label>
      <textarea
        id="case-json"
        className={`case-json ${syntaxError ? "invalid" : ""}`}
        value={json}
        onChange={(event) => setJson(event.target.value)}
        spellCheck={false}
      />
      <p className={`json-status ${syntaxError ? "invalid" : ""}`}>
        {syntaxError ? `JSON syntax error: ${syntaxError}` : "JSON syntax OK. The schema is checked when you save."}
      </p>

      {errors.length > 0 && (
        <div className="notice notice-error" role="alert">
          <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <circle cx="12" cy="12" r="9" /><path d="M12 7v6M12 17h.01" />
          </svg>
          <div>
            <strong>The case was not saved</strong>
            <ul>{errors.slice(0, 12).map((error) => <li key={error}>{error}</li>)}</ul>
          </div>
        </div>
      )}
      {message && <p className="json-status">{message}</p>}

      <div className="review-actions">
        <button className="button button-quiet" disabled={busy || !!syntaxError} onClick={() => void submit(false)}>
          Save draft
        </button>
        <button
          className="button button-primary"
          disabled={busy || !!syntaxError || !difficulty}
          onClick={() => void submit(true)}
          title={difficulty ? undefined : "Choose a difficulty level first"}
        >
          {busy
            ? status === "approved" ? "Saving…" : "Creating avatar…"
            : status === "approved"
              ? "Save and keep approved"
              : "Approve and create avatar"}
        </button>
      </div>
    </section>
  );
}
