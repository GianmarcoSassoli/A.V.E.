import Link from "next/link";
import { AREA_LABEL, scoreBand, type AreaScores, type Progress } from "@/lib/sessions";

// One-row summary of the student's progress above the patient list. It stays
// small on purpose: the patients (the tasks) remain the main content of "/".
// No login, so this is the progress of whoever uses this installation.
export function ProgressStrip({ progress, done, total }: { progress: Progress; done: number; total: number }) {
  const percent = total > 0 ? Math.round((done / total) * 100) : 0;
  const { averageScore, improvement, retriedPatients } = progress;
  const topMissed = progress.missedTopics[0];

  return (
    <section className="progress-strip" aria-label="Your progress on this device">
      <div className="progress-item progress-done">
        <span className="progress-label">Patients done</span>
        <strong>
          {done} <small>of {total}</small>
        </strong>
        <span className="progress-bar" role="progressbar" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}>
          <span style={{ width: `${percent}%` }} />
        </span>
      </div>

      <div className="progress-item">
        <span className="progress-label">Average score</span>
        <strong className={averageScore !== null ? `score-text-${scoreBand(averageScore)}` : undefined}>
          {averageScore ?? "–"}
          {averageScore !== null && <small>/100</small>}
        </strong>
        {improvement !== null && (
          <span
            className={`progress-change ${improvement > 0 ? "up" : improvement < 0 ? "down" : ""}`}
            title={`First to latest score, over ${retriedPatients} retried ${retriedPatients === 1 ? "patient" : "patients"}`}
          >
            {improvement > 0 ? "↑ +" : improvement < 0 ? "↓ " : "± "}
            {improvement} on retries
          </span>
        )}
      </div>

      <div className="progress-item progress-areas">
        {(Object.keys(AREA_LABEL) as (keyof AreaScores)[]).map((area) => {
          const value = progress.areaAverages[area];
          return (
            <div key={area} className="progress-area">
              <span className="progress-label">{AREA_LABEL[area]}</span>
              <span className="progress-area-bar">
                <span
                  className={value !== null ? `score-fill score-${scoreBand(value)}` : undefined}
                  style={{ width: `${value ?? 0}%` }}
                />
              </span>
              <span className="progress-area-value">{value ?? "–"}</span>
            </div>
          );
        })}
      </div>

      {topMissed && (
        <div className="progress-item progress-missed">
          <span className="progress-label">Most often missed</span>
          <strong className="capitalize">{topMissed.topic}</strong>
          <span className="progress-sub">
            in {topMissed.missed} of {topMissed.sessions} sessions
          </span>
        </div>
      )}

      <Link className="progress-details" href="/progress">
        View details
        <svg viewBox="0 0 20 20" fill="none" aria-hidden="true">
          <path d="M4 10h12M11 5l5 5-5 5" />
        </svg>
      </Link>
    </section>
  );
}
