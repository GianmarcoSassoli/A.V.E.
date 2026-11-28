import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { BrandLink } from "@/components/BrandLink";
import { SessionReport } from "@/components/SessionReport";
import { getScenario } from "@/lib/scenarios";
import { formatSessionDate, getSession } from "@/lib/sessions";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ id: string; sessionId: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const scenario = await getScenario((await params).id).catch(() => null);
  return { title: scenario ? `${scenario.patientName} · session report | A.V.E.` : "A.V.E." };
}

// The full feedback report of one past session.
export default async function SessionReportPage({ params }: Props) {
  const { id, sessionId } = await params;
  const [scenario, session] = await Promise.all([getScenario(id), getSession(sessionId)]);
  if (!scenario || !session || session.scenarioId !== scenario.id) notFound();

  return (
    <main className="app-shell">
      <header className="topbar">
        <BrandLink />
        <div className="session-meta">
          <Link className="back-link" href={`/history/${scenario.id}`}>
            <svg viewBox="0 0 20 20" fill="none" aria-hidden="true">
              <path d="M12 5l-5 5 5 5" />
            </svg>
            All sessions
          </Link>
          <span className="session-label">{formatSessionDate(session.createdAt)}</span>
        </div>
      </header>

      <SessionReport scenario={scenario} turns={session.turns} report={session.report} />

      <footer className="footer">
        <span>A.V.E. clinical simulation</span>
        <span>Use Chrome or Edge for the best voice experience</span>
      </footer>
    </main>
  );
}
