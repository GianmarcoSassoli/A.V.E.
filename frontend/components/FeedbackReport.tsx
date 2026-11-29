"use client";

import { useState } from "react";
import { DIFFICULTY_LABEL } from "@/lib/difficulty";
import type { Scenario } from "@/lib/scenarios";
import type {
  AreaId,
  CoveredFact,
  CriterionResult,
  FeedbackReport,
  FeedbackState,
  FeedbackTurn,
  HistorySection,
  MissedFact,
} from "@/lib/feedback";

type FactLevel = "full" | "vague" | "none";
type Fact = CoveredFact | MissedFact;

// Badge and filter names. Every fact level maps to one colour group: green, yellow, red.
const LEVEL_LABEL: Record<FactLevel, string> = { full: "Covered", vague: "Only vague", none: "Missed" };
const LEVELS: FactLevel[] = ["full", "vague", "none"];

const DEFAULT_AREA_LABELS: Record<AreaId, string> = {
  history: "History taking",
  communication: "Communication",
  structure: "Structure",
};
const AREAS: AreaId[] = ["history", "communication", "structure"];

type Props = {
  scenario: Scenario;
  turns: FeedbackTurn[];
  state: FeedbackState;
  onRetry: () => void;
  onRestart: () => void;
};

/** The feedback report shown in place of the interview once the student ends the session. */
export default function FeedbackReportView({ scenario, turns, state, onRetry, onRestart }: Props) {
  return (
    <>
      <section className="intro">
        <div>
          <p className="eyebrow">{scenario.kind === "bad_news" ? "Breaking bad news feedback" : "Interview feedback"}</p>
          <h1>{scenario.patientName}</h1>
          <div className="intro-meta">
            <span className={`difficulty difficulty-${scenario.difficulty}`}>
              {DIFFICULTY_LABEL[scenario.difficulty]}
            </span>
            <span>{scenario.ageLabel} · <span className="capitalize">{scenario.sex}</span></span>
          </div>
        </div>
        <p className="intro-copy">
          <strong>How this is scored.</strong> The AI only reads the transcript and labels what
          happened. The scores are then calculated in code from the case checklist, so the same
          interview always gets the same score.
        </p>
      </section>

      {state.status === "loading" && (
        <div className="feedback-loading" role="status">
          <span className="spinner spinner-dark" aria-hidden="true" />
          Reviewing your interview…
        </div>
      )}

      {state.status === "empty" && (
        <div className="notice notice-warning" role="status">
          <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <circle cx="12" cy="12" r="9" /><path d="M12 8v5M12 16.5v.5" />
          </svg>
          <div>
            <strong>No interview to review</strong>
            <p>You ended the session before asking the patient anything, so there is no feedback yet.</p>
            <button className="button button-primary feedback-retry" onClick={onRestart}>
              Start a new interview
            </button>
          </div>
        </div>
      )}

      {state.status === "error" && (
        <div className="notice notice-error" role="alert">
          <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <circle cx="12" cy="12" r="9" /><path d="M12 7v6M12 17h.01" />
          </svg>
          <div>
            <strong>Feedback could not be generated</strong>
            <p>{state.message}</p>
            <button className="button button-quiet feedback-retry" onClick={onRetry}>Try again</button>
          </div>
        </div>
      )}

      {state.status === "ready" && <Report report={state.report} onRestart={onRestart} />}

      {turns.length > 0 && state.status !== "empty" && (
        <details className="feedback-card feedback-transcript">
          <summary>Transcript ({turns.length} turns)</summary>
          <ol>
            {turns.map((turn, index) => (
              <li key={index} className={`transcript-turn transcript-${turn.role}`}>
                <span className="transcript-who">{turn.role === "student" ? "You" : scenario.patientName}</span>
                <p>{turn.text}</p>
              </li>
            ))}
          </ol>
        </details>
      )}

      {state.status === "ready" && (
        <p className="turn-latency feedback-meta">
          {state.report.meta.model} · OpenAI {seconds(state.report.meta.llm_ms)} · report {seconds(state.totalMs)}
          {state.report.meta.source === "cache" ? " (cached)" : state.report.meta.source === "mock" ? " (mock)" : ""}
        </p>
      )}
    </>
  );
}

function Report({ report, onRestart }: { report: FeedbackReport; onRestart: () => void }) {
  const facts: Fact[] = [...report.facts_covered, ...report.facts_missed].sort((a, b) =>
    a.id.localeCompare(b.id, undefined, { numeric: true }),
  );
  const labels = report.area_labels ?? DEFAULT_AREA_LABELS;
  const badNews = report.kind === "bad_news";
  const areas = AREAS.map((id) => ({ id, label: labels[id] }));

  return (
    <>
      <section className="feedback-card score-panel" aria-label="Score">
        <div className={`score-total score-${band(report.total_score)}`}>
          <strong>{report.total_score}</strong>
          <span>out of 100</span>
        </div>
        <div className="score-areas">
          {areas.map((area) => {
            const value = report.area_scores[area.id];
            return (
              <div className="score-area" key={area.id}>
                <div className="score-area-label">
                  <span>{area.label}</span>
                  <span>
                    <strong>{value}</strong>
                    <small> · {Math.round(report.area_weights[area.id] * 100)}% of total</small>
                  </span>
                </div>
                <div className="score-bar">
                  <span className={`score-fill score-${band(value)}`} style={{ width: `${value}%` }} />
                </div>
              </div>
            );
          })}
          <p className="score-caption">
            {badNews
              ? `Scored mostly on how you gave the news. ${labels.history}: ${report.facts_covered.length} of ${facts.length} things about the patient found out in full.`
              : `${report.facts_covered.length} of ${facts.length} case facts uncovered in full. Facts that came out only vaguely, or that the patient mentioned without being asked, count half.`}
          </p>
        </div>
        <button className="button button-primary score-again" onClick={onRestart}>
          Interview again
        </button>
      </section>

      {report.history && report.history.length > 0 && <HistoryCard sections={report.history} badNews={badNews} />}

      <div className="feedback-grid">
        <ChecklistCard facts={facts} kicker={labels.history} />

        <div className="feedback-stack">
          <CriteriaCard
            kicker={labels.communication}
            title={report.criteria_titles?.communication ?? "How you talked"}
            items={report.communication}
          />
          <CriteriaCard
            kicker={labels.structure}
            title={report.criteria_titles?.structure ?? "How you ran the interview"}
            items={report.structure}
          />
        </div>
      </div>

      <div className="feedback-grid">
        <section className="feedback-card" aria-label="Strengths">
          <span className="section-kicker">Keep doing</span>
          <h2>Strengths</h2>
          {report.strengths.length ? (
            <ul className="strength-list">
              {report.strengths.map((strength, index) => (
                <li key={index}>{strength}</li>
              ))}
            </ul>
          ) : (
            <p className="feedback-empty">No clear strengths this time.</p>
          )}
        </section>

        <section className="feedback-card" aria-label="Tips">
          <span className="section-kicker">Next time</span>
          <h2>Things to work on</h2>
          {report.tips.length ? (
            <ol className="tip-list">
              {report.tips.map((tip, index) => (
                <li key={index}>
                  <p>{tip.tip}</p>
                  <blockquote>“{tip.quote}”</blockquote>
                </li>
              ))}
            </ol>
          ) : (
            <p className="feedback-empty">No tips with a verified quote from your transcript.</p>
          )}
        </section>
      </div>
    </>
  );
}

/** The history the student collected, grouped the way a doctor writes it up. Each section
 * lists every fact the patient told; a section where nothing came up shows one "Not asked"
 * (the missed facts themselves are in the checklist). Notes hold only what the patient said. */
function HistoryCard({ sections, badNews }: { sections: HistorySection[]; badNews: boolean }) {
  const told = sections.reduce((count, section) => count + section.items.filter((item) => item.note).length, 0);
  const total = sections.reduce((count, section) => count + section.items.length, 0);
  return (
    <section className="feedback-card history-card" aria-label="Collected history">
      <div className="history-card-head">
        <div>
          <span className="section-kicker">{badNews ? "What you learned" : "Patient history"}</span>
          <h2>{badNews ? "The patient’s view, as you heard it" : "The history you collected"}</h2>
        </div>
        <p>
          {told} of {total} case facts came up. Only what the patient told you; quotes are the patient’s own words.
        </p>
      </div>
      <div className="history-sections">
        {sections.map((section) => {
          const toldItems = section.items.filter((item) => item.note);
          // Uploaded cases name every fact of a section by its category ("current illness"):
          // a label that is the same on every line says nothing, so it is left out.
          const sameTopic = new Set(section.items.map((item) => item.topic.toLowerCase())).size === 1;
          return (
            <div className="history-section" key={section.id}>
              <h3>{section.label}</h3>
              <ul>
                {toldItems.length ? (
                  toldItems.map((item) => (
                    <li key={item.id} className={`history-item history-${item.level}`}>
                      {!sameTopic && <span className="history-topic">{item.topic}</span>}
                      {item.note_source === "patient" ? <q>{item.note}</q> : <span>{item.note}</span>}
                      {item.level !== "full" && <span className="history-vague">only vague</span>}
                    </li>
                  ))
                ) : (
                  <li className="history-item history-none">
                    <span className="history-missing">Not asked</span>
                  </li>
                )}
              </ul>
            </div>
          );
        })}
      </div>
    </section>
  );
}

/** Checklist with a filter by level. Title and filter stay put; only the list scrolls. */
function ChecklistCard({ facts, kicker }: { facts: Fact[]; kicker: string }) {
  const [filter, setFilter] = useState<FactLevel | "all">("all");
  const counts = { full: 0, vague: 0, none: 0 };
  for (const fact of facts) counts[fact.level] += 1;
  const shown = filter === "all" ? facts : facts.filter((fact) => fact.level === filter);

  return (
    <section className="feedback-card checklist-card" aria-label="History checklist">
      <div>
        <span className="section-kicker">{kicker}</span>
        <h2>Case checklist</h2>
        <div className="level-filter fact-filter" role="group" aria-label="Filter the checklist">
          <button
            type="button"
            className={`level-chip ${filter === "all" ? "selected" : ""}`}
            aria-pressed={filter === "all"}
            onClick={() => setFilter("all")}
          >
            All <span>({facts.length})</span>
          </button>
          {LEVELS.map((level) => (
            <button
              key={level}
              type="button"
              className={`level-chip fact-chip-${level} ${filter === level ? "selected" : ""}`}
              aria-pressed={filter === level}
              disabled={counts[level] === 0}
              onClick={() => setFilter(level)}
            >
              {LEVEL_LABEL[level]} <span>({counts[level]})</span>
            </button>
          ))}
        </div>
      </div>
      {/* Keyed by filter so the list scrolls back to the top when it changes. */}
      <ul className="fact-list" key={filter}>
        {shown.map((fact) => (
          <FactRow key={fact.id} fact={fact} />
        ))}
      </ul>
    </section>
  );
}

function FactRow({ fact }: { fact: Fact }) {
  return (
    <li className={`fact fact-${fact.level}`}>
      <span className="fact-icon" aria-hidden="true">
        {fact.level === "full" ? "✓" : fact.level === "vague" ? "~" : "✕"}
      </span>
      <div>
        <div className="fact-head">
          <strong>{fact.topic}</strong>
          <span className="fact-level">{LEVEL_LABEL[fact.level]}</span>
        </div>
        {fact.level === "full" ? (
          <p className="fact-evidence">“{fact.evidence}”</p>
        ) : (
          <p className="fact-suggestion">
            Try asking: <em>“{fact.suggested_question}”</em>
          </p>
        )}
      </div>
    </li>
  );
}

function CriteriaCard({ kicker, title, items }: { kicker: string; title: string; items: CriterionResult[] }) {
  return (
    <section className="feedback-card" aria-label={kicker}>
      <span className="section-kicker">{kicker}</span>
      <h2>{title}</h2>
      <ul className="criteria-list">
        {items.map((item) => (
          <li key={item.id}>
            <div className="criterion-head">
              <strong>{item.label}</strong>
              <span className={`criterion-score score-${band((item.score / item.max) * 100)}`}>
                {item.score}/{item.max}
              </span>
            </div>
            {item.note && <p>{item.note}</p>}
          </li>
        ))}
      </ul>
    </section>
  );
}

function band(value: number) {
  return value >= 75 ? "good" : value >= 45 ? "fair" : "poor";
}

function seconds(ms: number) {
  return `${(ms / 1000).toFixed(1)} s`;
}
