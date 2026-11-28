import Link from "next/link";
import { BrandLink } from "@/components/BrandLink";
import { DifficultyFilter, countByLevel, parseLevel } from "@/components/DifficultyFilter";
import { DIFFICULTY_LABEL } from "@/lib/difficulty";
import { getScenarios, type Scenario } from "@/lib/scenarios";

// Patients come from the Flask API; approved uploads appear without a rebuild.
export const dynamic = "force-dynamic";

export default async function Home({ searchParams }: { searchParams: Promise<{ level?: string | string[] }> }) {
  const level = parseLevel((await searchParams).level);
  let scenarios: Scenario[] = [];
  let backendError: string | null = null;
  try {
    scenarios = await getScenarios();
  } catch (error) {
    backendError = error instanceof Error ? error.message : "The backend is not reachable.";
  }

  const visible = level ? scenarios.filter((scenario) => scenario.difficulty === level) : scenarios;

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

      <div className="list-toolbar">
        <div>
          <span className="section-kicker">Patients</span>
          <h2>{scenarios.length} available</h2>
        </div>
        <DifficultyFilter basePath="/" current={level} counts={countByLevel(scenarios)} total={scenarios.length} />
      </div>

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
          <Link key={scenario.id} className="case-card" href={`/interview/${scenario.id}`}>
            <div className="case-card-top">
              <span className="case-tags">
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
                Start interview
                <svg viewBox="0 0 20 20" fill="none" aria-hidden="true">
                  <path d="M4 10h12M11 5l5 5-5 5" />
                </svg>
              </span>
            </div>
          </Link>
        ))}
      </section>

      {!backendError && visible.length === 0 && (
        <p className="list-empty">No {level ? `${DIFFICULTY_LABEL[level].toLowerCase()} ` : ""}patients available yet.</p>
      )}

      <footer className="footer">
        <span>A.V.E. clinical simulation</span>
        <span>Use Chrome or Edge for the best voice experience</span>
      </footer>
    </main>
  );
}
