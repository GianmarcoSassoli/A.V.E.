"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { PUBLIC_BACKEND_URL } from "@/lib/backend";
import { DIFFICULTY_LABEL, type Difficulty } from "@/lib/difficulty";
import { TEMPERAMENTS, TEMPERAMENT_HINT, TEMPERAMENT_LABEL, type Temperament } from "@/lib/temperament";

const LEVELS: Difficulty[] = ["easy", "medium", "hard"];

type Props = {
  caseId: string;
  initialMarkdown: string;
  initialDifficulty: Difficulty | null;
  initialTemperament: Temperament | null;
  suggested: { level: Difficulty; reason: string };
  status: "pending" | "approved";
};

export function CaseReview({ caseId, initialMarkdown, initialDifficulty, initialTemperament, suggested, status }: Props) {
  const router = useRouter();
  const [markdown, setMarkdown] = useState(initialMarkdown);
  const [difficulty, setDifficulty] = useState<Difficulty | null>(initialDifficulty);
  const [temperament, setTemperament] = useState<Temperament | null>(initialTemperament);
  const [errors, setErrors] = useState<string[]>([]);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(approve: boolean) {
    setBusy(true);
    setErrors([]);
    setMessage(null);
    try {
      const response = await fetch(`${PUBLIC_BACKEND_URL}/api/v1/authoring/cases/${encodeURIComponent(caseId)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ markdown, difficulty, temperament, approve }),
      });
      // A non-JSON reply (e.g. Flask's HTML 413 page) is a server error, not a network one.
      const result = (await response.json().catch(() => ({}))) as { ok?: boolean; errors?: string[]; avatarError?: string | null };
      if (!response.ok || !result.ok) {
        setErrors(result.errors ?? [`Save failed (${response.status}).`]);
        return;
      }
      if (approve) {
        // Back to the admin list. A failed avatar does not block publishing (the case then
        // runs text-only); the list shows why, so the teacher can open the case and retry.
        const query = new URLSearchParams({ published: caseId });
        if (result.avatarError) query.set("avatarError", result.avatarError.slice(0, 300));
        router.push(`/admin?${query.toString()}`);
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

      <label className="section-kicker" htmlFor="case-markdown">Case file</label>
      <textarea
        id="case-markdown"
        className={`case-markdown ${errors.length > 0 ? "invalid" : ""}`}
        value={markdown}
        onChange={(event) => setMarkdown(event.target.value)}
      />
      <details className="markdown-help">
        <summary>How to edit</summary>
        <ul>
          <li>Change any text freely. Keep the <code>##</code> and <code>###</code> headings and the <code>- Label:</code> at the start of each fact line.</li>
          <li>Add a fact: copy a <code>### F…</code> block, give it a new id (e.g. <code>F12</code>) and fill in its lines.</li>
          <li>
            Category: chief complaint, present illness, past medical history, medications, allergies, family history,
            habits or social history. Source: record or generated.
          </li>
          <li>Hint answer is deliberately vague, Partial answer reveals some detail, and Full spoken answer contains the complete fact in everyday patient language.</li>
          <li>Sensitivity must be low, medium or high. It controls how guarded a hard patient is about that fact.</li>
          <li>Under Denies, Words the patient never uses and Findings, write one item per <code>-</code> line.</li>
        </ul>
      </details>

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
        <button className="button button-quiet" disabled={busy} onClick={() => void submit(false)}>
          Save draft
        </button>
        <button
          className="button button-primary"
          disabled={busy || !difficulty}
          onClick={() => void submit(true)}
          title={difficulty ? undefined : "Choose a difficulty level first"}
        >
          {busy
            ? status === "approved" ? "Saving…" : "Creating avatar…"
            : status === "approved"
              ? "Save and keep published"
              : "Publish and create avatar"}
        </button>
      </div>
    </section>
  );
}
