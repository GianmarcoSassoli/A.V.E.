import Link from "next/link";
import { BrandLink } from "@/components/BrandLink";
import { DifficultyFilter, countByLevel, filterHref, parseLevel } from "@/components/DifficultyFilter";
import { ProgressStrip } from "@/components/ProgressStrip";
import { DIFFICULTY_LABEL } from "@/lib/difficulty";
import { getScenarios, type Scenario } from "@/lib/scenarios";
import { getProgress, getSessions, scoreBand, type Progress as ProgressData, type SessionSummary } from "@/lib/sessions";

// Patients come from the Flask API; approved uploads appear without a rebuild.
export const dynamic = "force-dynamic";

type Progress = "completed" | "todo";
const PROGRESS_OPTIONS: { value: Progress | null; label: string }[] = [
  { value: null, label: "All patients" },
  { value: "completed", label: "Completed" },
  { value: "todo", label: "Not completed" },
];

function parseProgress(value: string | string[] | undefined): Progress | null {
  return value === "completed" || value === "todo" ? value : null;
}

export default async function Home({
  searchParams,
}: {
  searchParams: Promise<{ level?: string | string[]; progress?: string | string[] }>;
}) {
  const params = await searchParams;
  const level = parseLevel(params.level);
  const progress = parseProgress(params.progress);
  let scenarios: Scenario[] = [];
  // Latest session per patient (the API lists newest first).
  const latest = new Map<string, SessionSummary>();
  let progressData: ProgressData | null = null;
  let backendError: string | null = null;
  try {
    const [allScenarios, sessions, progressSummary] = await Promise.all([
      getScenarios(),
      getSessions(),
      // The strip is extra: an older backend without /progress must not hide the patients.
      getProgress().catch(() => null),
    ]);
    scenarios = allScenarios;
    progressData = progressSummary;
    for (const session of sessions) if (!latest.has(session.scenarioId)) latest.set(session.scenarioId, session);
  } catch (error) {
    backendError = error instanceof Error ? error.message : "The backend is not reachable.";
  }

  const isCompleted = (scenario: Scenario) => latest.has(scenario.id);
  const matchesProgress = (scenario: Scenario, value: Progress | null) =>
    value === null || (value === "completed") === isCompleted(scenario);
  // Each filter's counts reflect the other filter, so the numbers match what a click shows.
  const byLevel = level ? scenarios.filter((scenario) => scenario.difficulty === level) : scenarios;
  const byProgress = scenarios.filter((scenario) => matchesProgress(scenario, progress));
  const visible = byLevel.filter((scenario) => matchesProgress(scenario, progress));

  return (
    <main className="app-shell">
      <header className="topbar">
        <BrandLink />
        <div className="session-meta">
          <span className="session-label">Clinical simulation</span>
        </div>
      </header>

      <section className="intro">
        <div>
          <p className="eyebrow">Choose a patient</p>
          <h1>Practise the conversation,<br />not just the checklist.</h1>
        </div>
        <p className="intro-copy">
          Pick a virtual patient and take a focused history in a natural voice conversation.
          Harder patients give away less and need more careful questions.
        </p>
      </section>

      {progressData && progressData.sessionCount > 0 && (
        <ProgressStrip
          progress={progressData}
          done={scenarios.filter(isCompleted).length}
          total={scenarios.length}
        />
      )}

      <div className="list-toolbar">
        <div>
          <span className="section-kicker">Patients</span>
          <h2>{scenarios.length} available</h2>
        </div>
      </div>

      {scenarios.length > 0 && (
        <div className="filter-row">
          <nav className="level-filter" aria-label="Filter by progress">
            {PROGRESS_OPTIONS.map((option) => (
              <Link
                key={option.label}
                href={filterHref("/", { progress: option.value, level })}
                className={`level-chip progress-chip-${option.value ?? "all"} ${progress === option.value ? "selected" : ""}`}
                aria-current={progress === option.value ? "page" : undefined}
              >
                {option.label}{" "}
                <span>{byLevel.filter((scenario) => matchesProgress(scenario, option.value)).length}</span>
              </Link>
            ))}
          </nav>
          <DifficultyFilter
            basePath="/"
            keep={{ progress }}
            allLabel="All levels"
            current={level}
            counts={countByLevel(byProgress)}
            total={byProgress.length}
          />
        </div>
      )}

      {backendError && (
        <div className="notice notice-warning" role="alert">
          <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <circle cx="12" cy="12" r="9" /><path d="M12 8v5M12 16.5v.5" />
          </svg>
          <div>
            <strong>Patients could not be loaded</strong>
            <p>{backendError}</p>
          </div>
        </div>
      )}

      <section className="case-grid" aria-label="Available patients">
        {visible.map((scenario) => (
          <Link
            key={scenario.id}
            className={`case-card ${isCompleted(scenario) ? "case-card-completed" : ""}`}
            href={isCompleted(scenario) ? `/history/${scenario.id}` : `/interview/${scenario.id}`}
          >
            <div className="case-card-top">
              {isCompleted(scenario) && (
                <span className="completed-status">
                  <svg viewBox="0 0 16 16" aria-hidden="true">
                    <circle cx="8" cy="8" r="8" />
                    <path d="M4.8 8.3l2.1 2.1 4.3-4.6" />
                  </svg>
                  Completed
                </span>
              )}
              <span className="case-tags">
                {scenario.kind === "bad_news" && <span className="case-kind">Breaking bad news</span>}
                <span className={`difficulty difficulty-${scenario.difficulty}`}>
                  {DIFFICULTY_LABEL[scenario.difficulty]}
                </span>
              </span>
            </div>

            <div className="case-card-body">
              <h2>{scenario.patientName}</h2>
              <p className="case-demographics">
                {scenario.ageLabel} · <span className="capitalize">{scenario.sex}</span>
              </p>
              <p className="case-task">{scenario.task}</p>
            </div>

            <div className="case-card-footer">
              <span className="case-start">
                {isCompleted(scenario) ? "View sessions" : scenario.kind === "bad_news" ? "Start conversation" : "Start interview"}
                <svg viewBox="0 0 20 20" fill="none" aria-hidden="true">
                  <path d="M4 10h12M11 5l5 5-5 5" />
                </svg>
              </span>
              {(() => {
                const score = latest.get(scenario.id)?.totalScore;
                return typeof score === "number" ? (
                  <span className="case-last-score">
                    Last score <strong className={`score-text-${scoreBand(score)}`}>{score}</strong>
                  </span>
                ) : null;
              })()}
            </div>
          </Link>
        ))}
      </section>

      {!backendError && visible.length === 0 && (
        <p className="list-empty">
          No {progress === "completed" ? "completed " : progress === "todo" ? "remaining " : ""}
          {level ? `${DIFFICULTY_LABEL[level].toLowerCase()} ` : ""}patients{progress ? "" : " available yet"}.
        </p>
      )}

      <footer className="footer">
        <span>A.V.E. clinical simulation</span>
        <span>Use Chrome or Edge for the best voice experience</span>
      </footer>
    </main>
  );
}
