import Link from "next/link";
import { BrandLink } from "@/components/BrandLink";
import { UploadRecordButton } from "@/components/UploadRecordButton";
import { DIFFICULTY_HINT, DIFFICULTY_LABEL } from "@/lib/difficulty";
import { getPendingCases, getScenarios } from "@/lib/scenarios";

// Approved uploads appear without a rebuild.
export const dynamic = "force-dynamic";

export default function Home() {
  const scenarios = getScenarios();
  const pending = getPendingCases();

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
        <UploadRecordButton />
      </div>

      <section className="case-grid" aria-label="Available patients">
        {scenarios.map((scenario) => (
          <Link key={scenario.id} className="case-card" href={`/interview/${scenario.id}`}>
            <div className="case-card-top">
              <span className="case-avatar" aria-hidden="true">
                {scenario.patientName
                  .split(" ")
                  .map((part) => part[0])
                  .join("")
                  .slice(0, 3)}
              </span>
              <span className="case-tags">
                {scenario.uploaded && <span className="uploaded-badge">Uploaded</span>}
                <span className={`difficulty difficulty-${scenario.difficulty}`}>
                  {DIFFICULTY_LABEL[scenario.difficulty]}
                </span>
              </span>
            </div>

            <div className="case-card-body">
              <span className="section-kicker">Virtual patient</span>
              <h2>{scenario.patientName}</h2>
              <p className="case-demographics">
                {scenario.ageLabel} · <span className="capitalize">{scenario.sex}</span>
              </p>
              <p className="case-task">{scenario.task}</p>
            </div>

            <div className="case-card-footer">
              <p className="case-hint">{DIFFICULTY_HINT[scenario.difficulty]}</p>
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

      {pending.length > 0 && (
        <section className="pending-list" aria-label="Cases awaiting review">
          <span className="section-kicker">Awaiting teacher review</span>
          <ul>
            {pending.map((item) => (
              <li key={item.id}>
                <span>{item.title}</span>
                <small>{new Date(item.createdAt).toLocaleString("en-GB")}</small>
                <Link href={`/review/${item.id}`}>Review</Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      <footer className="footer">
        <span>A.V.E. clinical simulation</span>
        <span>Use Chrome or Edge for the best voice experience</span>
      </footer>
    </main>
  );
}
