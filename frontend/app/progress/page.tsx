import type { Metadata } from "next";
import Link from "next/link";
import { BrandLink } from "@/components/BrandLink";
import { ScoreTrendChart, type TrendPoint } from "@/components/ScoreTrendChart";
import { DIFFICULTY_LABEL, type Difficulty } from "@/lib/difficulty";
import { getScenarios, type Scenario } from "@/lib/scenarios";
import {
  AREA_LABEL,
  formatSessionDate,
  getProgress,
  getSessions,
  scoreBand,
  type AreaScores,
  type Progress,
  type SessionSummary,
} from "@/lib/sessions";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Your progress | A.V.E." };

const LEVELS: Difficulty[] = ["easy", "medium", "hard"];

type PatientRow = {
  scenario: Scenario;
  count: number;
  first: number | null;
  best: number | null;
  latest: SessionSummary;
};

function mean(values: number[]): number | null {
  return values.length ? Math.round(values.reduce((a, b) => a + b, 0) / values.length) : null;
}

function Score({ value }: { value: number | null }) {
  return value === null ? <span className="text-muted">–</span> : <strong className={`score-text-${scoreBand(value)}`}>{value}</strong>;
}

function Change({ value }: { value: number | null }) {
  if (value === null) return null;
  const cls = value > 0 ? "up" : value < 0 ? "down" : "";
  return <span className={`progress-change ${cls}`}>{value > 0 ? `↑ +${value}` : value < 0 ? `↓ ${value}` : "± 0"}</span>;
}

// Detail view of the strip on "/": score over time, first vs latest attempt per
// area, the topics most often missed, and every patient practised.
export default async function ProgressPage() {
  let scenarios: Scenario[] = [];
  let sessions: SessionSummary[] = [];
  let progress: Progress | null = null;
  let backendError: string | null = null;
  try {
    [scenarios, sessions, progress] = await Promise.all([getScenarios(), getSessions(), getProgress()]);
  } catch (error) {
    backendError = error instanceof Error ? error.message : "The backend is not reachable.";
  }

  const byId = new Map(scenarios.map((s) => [s.id, s]));
  const trend: TrendPoint[] = (progress?.trend ?? []).flatMap((p) =>
    typeof p.totalScore === "number"
      ? [{ ...p, score: p.totalScore, patientName: byId.get(p.scenarioId)?.patientName ?? "Patient" }]
      : [],
  );

  // Sessions come newest first; group per playable patient.
  const rows: PatientRow[] = [];
  const grouped = new Map<string, SessionSummary[]>();
  for (const s of sessions) if (byId.has(s.scenarioId)) grouped.set(s.scenarioId, [...(grouped.get(s.scenarioId) ?? []), s]);
  for (const [id, runs] of grouped) {
    const scores = runs.map((r) => r.totalScore).filter((v): v is number => typeof v === "number");
    rows.push({
      scenario: byId.get(id)!,
      count: runs.length,
      first: runs[runs.length - 1].totalScore,
      best: scores.length ? Math.max(...scores) : null,
      latest: runs[0],
    });
  }
  rows.sort((a, b) => b.latest.createdAt.localeCompare(a.latest.createdAt));

  const levels = LEVELS.map((level) => {
    const total = scenarios.filter((s) => s.difficulty === level).length;
    const done = rows.filter((r) => r.scenario.difficulty === level);
    return {
      level,
      total,
      done: done.length,
      average: mean(done.map((r) => r.latest.totalScore).filter((v): v is number => typeof v === "number")),
    };
  }).filter((l) => l.total > 0);

  const hasData = !!progress && progress.sessionCount > 0;
  const areas = Object.keys(AREA_LABEL) as (keyof AreaScores)[];
  const scoreChange =
    progress && progress.averageScore !== null && progress.firstAverageScore !== null
      ? progress.averageScore - progress.firstAverageScore
      : null;

  return (
    <main className="app-shell">
      <header className="topbar">
        <BrandLink />
        <div className="session-meta">
          <Link className="back-link" href="/">
            <svg viewBox="0 0 20 20" fill="none" aria-hidden="true">
              <path d="M12 5l-5 5 5 5" />
            </svg>
            All patients
          </Link>
        </div>
      </header>

      <section className="intro history-intro">
        <div>
          <p className="eyebrow">Your progress</p>
          <h1>How your history taking is developing</h1>
        </div>
        <p className="intro-copy">
          Every finished interview on this device counts. There are no accounts, so anyone practising here shares
          this history.
        </p>
      </section>

      {backendError && (
        <div className="notice notice-warning" role="alert">
          <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <circle cx="12" cy="12" r="9" /><path d="M12 8v5M12 16.5v.5" />
          </svg>
          <div>
            <strong>Progress could not be loaded</strong>
            <p>{backendError}</p>
          </div>
        </div>
      )}

      {!backendError && !hasData && (
        <p className="list-empty">
          No finished sessions yet. <Link href="/">Pick a patient</Link> and end an interview to see your progress here.
        </p>
      )}

      {progress && hasData && (
        <>
          <section className="stat-row" aria-label="Summary">
            <div className="stat-tile">
              <span className="progress-label">Sessions finished</span>
              <strong>{progress.sessionCount}</strong>
            </div>
            <div className="stat-tile">
              <span className="progress-label">Patients done</span>
              <strong>
                {rows.length} <small>of {scenarios.length}</small>
              </strong>
            </div>
            <div className="stat-tile">
              <span className="progress-label">Average score now</span>
              <strong>
                <Score value={progress.averageScore} />
                <small>/100</small>
              </strong>
              <span className="progress-sub">
                First attempts averaged {progress.firstAverageScore ?? "–"} <Change value={scoreChange} />
              </span>
            </div>
            <div className="stat-tile">
              <span className="progress-label">Change on retries</span>
              <strong>{progress.improvement === null ? <span className="text-muted">–</span> : <Change value={progress.improvement} />}</strong>
              <span className="progress-sub">
                {progress.retriedPatients === 0
                  ? "Retry a patient to see this"
                  : `over ${progress.retriedPatients} retried ${progress.retriedPatients === 1 ? "patient" : "patients"}`}
              </span>
            </div>
          </section>

          <section className="progress-card">
            <div className="progress-card-head">
              <div>
                <span className="section-kicker">Score over time</span>
                <h2>Total score per session</h2>
              </div>
            </div>
            <ScoreTrendChart points={trend} />
            <details className="table-view">
              <summary>Show as table</summary>
              <table>
                <thead>
                  <tr><th>Date</th><th>Patient</th><th className="num">Score</th></tr>
                </thead>
                <tbody>
                  {trend.map((p) => (
                    <tr key={p.sessionId}>
                      <td>{formatSessionDate(p.createdAt)}</td>
                      <td>
                        <Link href={`/history/${p.scenarioId}/${p.sessionId}`}>{p.patientName}</Link>
                      </td>
                      <td className="num"><Score value={p.score} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </details>
          </section>

          <div className="progress-columns">
            <section className="progress-card">
              <div className="progress-card-head">
                <div>
                  <span className="section-kicker">Areas</span>
                  <h2>First attempt vs latest</h2>
                </div>
                <div className="chart-legend" aria-hidden="true">
                  <span><i className="key-first" />First attempt</span>
                  <span><i className="key-latest" />Latest</span>
                </div>
              </div>
              <p className="progress-note">Average over the patients you have done, out of 100.</p>
              <div className="area-compare">
                {areas.map((area) => {
                  const first = progress.firstAreaAverages[area];
                  const latest = progress.areaAverages[area];
                  return (
                    <div key={area} className="area-compare-row">
                      <span className="area-compare-name">{AREA_LABEL[area]}</span>
                      <div className="area-compare-bars">
                        {[
                          ["first", "First attempt", first],
                          ["latest", "Latest", latest],
                        ].map(([kind, label, value]) => (
                          <div key={kind as string} className="area-bar-line" title={`${label}: ${value ?? "–"}`}>
                            <span className="area-bar-track">
                              <span className={`area-bar bar-${kind}`} style={{ width: `${(value as number | null) ?? 0}%` }} />
                            </span>
                            <span className="area-bar-value">
                              <span className="sr-only">{label as string}: </span>
                              {(value as number | null) ?? "–"}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>

            <section className="progress-card">
              <div className="progress-card-head">
                <div>
                  <span className="section-kicker">Gaps</span>
                  <h2>Topics you miss most</h2>
                </div>
              </div>
              <p className="progress-note">Share of sessions in which a topic came up in the case but you did not ask about it.</p>
              {progress.missedTopics.length === 0 ? (
                <p className="list-empty">You have not missed a topic yet.</p>
              ) : (
                <ol className="missed-list">
                  {progress.missedTopics.map((t) => {
                    const rate = Math.round((t.missed / t.sessions) * 100);
                    return (
                      <li key={t.topic}>
                        <span className="missed-topic capitalize">{t.topic}</span>
                        <span className="missed-track">
                          <span style={{ width: `${rate}%` }} />
                        </span>
                        <span className="missed-count">
                          {t.missed} of {t.sessions}
                        </span>
                      </li>
                    );
                  })}
                </ol>
              )}
            </section>
          </div>

          {levels.length > 0 && (
            <section className="progress-card">
              <div className="progress-card-head">
                <div>
                  <span className="section-kicker">Difficulty</span>
                  <h2>By level</h2>
                </div>
              </div>
              <div className="level-progress">
                {levels.map((l) => (
                  <div key={l.level} className="level-progress-item">
                    <span className={`difficulty difficulty-${l.level}`}>{DIFFICULTY_LABEL[l.level]}</span>
                    <strong>
                      {l.done} <small>of {l.total} done</small>
                    </strong>
                    <span className="progress-bar">
                      <span style={{ width: `${l.total ? (l.done / l.total) * 100 : 0}%` }} />
                    </span>
                    <span className="progress-sub">
                      Average score <Score value={l.average} />
                    </span>
                  </div>
                ))}
              </div>
            </section>
          )}

          <section className="progress-card">
            <div className="progress-card-head">
              <div>
                <span className="section-kicker">Patients</span>
                <h2>Every patient you practised with</h2>
              </div>
            </div>
            <div className="table-scroll">
              <table className="patient-progress-table">
                <thead>
                  <tr>
                    <th>Patient</th>
                    <th>Level</th>
                    <th className="num">Sessions</th>
                    <th className="num">First</th>
                    <th className="num">Best</th>
                    <th className="num">Latest</th>
                    <th>Last practised</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.scenario.id}>
                      <td>
                        <Link href={`/history/${r.scenario.id}`}>{r.scenario.patientName}</Link>
                      </td>
                      <td>
                        <span className={`difficulty difficulty-${r.scenario.difficulty}`}>
                          {DIFFICULTY_LABEL[r.scenario.difficulty]}
                        </span>
                      </td>
                      <td className="num">{r.count}</td>
                      <td className="num"><Score value={r.first} /></td>
                      <td className="num"><Score value={r.best} /></td>
                      <td className="num"><Score value={r.latest.totalScore} /></td>
                      <td>{formatSessionDate(r.latest.createdAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}

      <footer className="footer">
        <span>A.V.E. clinical simulation</span>
        <span>Use Chrome or Edge for the best voice experience</span>
      </footer>
    </main>
  );
}
