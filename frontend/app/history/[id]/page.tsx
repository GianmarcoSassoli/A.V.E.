import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { BrandLink } from "@/components/BrandLink";
import { DIFFICULTY_LABEL } from "@/lib/difficulty";
import { getScenario } from "@/lib/scenarios";
import { formatSessionDate, getSessions, scoreBand } from "@/lib/sessions";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ id: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const scenario = await getScenario((await params).id).catch(() => null);
  return { title: scenario ? `${scenario.patientName} · past sessions | A.V.E.` : "A.V.E." };
}

// Past sessions with one patient: a one-line summary and the score of each,
// newest first. A completed card on the patient list opens this page.
export default async function HistoryPage({ params }: Props) {
  const { id } = await params;
  const [scenario, sessions] = await Promise.all([getScenario(id), getSessions(id)]);
  if (!scenario) notFound();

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
          <p className="eyebrow">Past sessions</p>
          <h1>{scenario.patientName}</h1>
          <div className="intro-meta">
            <span className={`difficulty difficulty-${scenario.difficulty}`}>
              {DIFFICULTY_LABEL[scenario.difficulty]}
            </span>
            <span>{scenario.ageLabel} · <span className="capitalize">{scenario.sex}</span></span>
          </div>
        </div>
        <div className="history-intro-side">
          <Link className="button button-primary" href={`/interview/${scenario.id}`}>
            Retry interview
            <svg viewBox="0 0 20 20" fill="none" aria-hidden="true">
              <path d="M4 10h12M11 5l5 5-5 5" />
            </svg>
          </Link>
          <p className="intro-copy">
            <strong>Your task.</strong> {scenario.task}
          </p>
        </div>
      </section>

      <div className="list-toolbar">
        <div>
          <span className="section-kicker">Your sessions</span>
          <h2>
            {sessions.length} {sessions.length === 1 ? "session" : "sessions"}
          </h2>
        </div>
      </div>

      {sessions.length === 0 ? (
        <p className="list-empty">No finished sessions with this patient yet.</p>
      ) : (
        <ol className="session-list">
          {sessions.map((session) => (
            <li key={session.id}>
              <Link className="session-row" href={`/history/${scenario.id}/${session.id}`}>
                <div className="session-row-text">
                  <span className="session-date">{formatSessionDate(session.createdAt)}</span>
                  <p>{session.summary}</p>
                </div>
                {session.totalScore !== null && (
                  <span className={`session-score score-${scoreBand(session.totalScore)}`}>
                    <strong>{session.totalScore}</strong>
                    <small>/100</small>
                  </span>
                )}
                <svg className="session-arrow" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                  <path d="M8 5l5 5-5 5" />
                </svg>
              </Link>
            </li>
          ))}
        </ol>
      )}

      <footer className="footer">
        <span>A.V.E. clinical simulation</span>
        <span>Use Chrome or Edge for the best voice experience</span>
      </footer>
    </main>
  );
}
