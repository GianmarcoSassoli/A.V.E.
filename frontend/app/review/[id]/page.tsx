import Link from "next/link";
import { notFound } from "next/navigation";
import { BrandLink } from "@/components/BrandLink";
import { CaseReview } from "@/components/CaseReview";
import { backendGet } from "@/lib/backend";
import type { Difficulty } from "@/lib/difficulty";
import type { Temperament } from "@/lib/temperament";

export const dynamic = "force-dynamic";

// Teacher view of an uploaded case, from the Flask authoring API.
type AuthoringCase = {
  caseFile: {
    case_id: string;
    status: "pending" | "approved";
    difficulty: Difficulty | null;
    temperament?: Temperament | null;
    case: { title: string; suggested_difficulty: { level: Difficulty; reason: string } } & Record<string, unknown>;
  };
  anonymizedText: string | null;
  report: ({ replacement_count?: number; counts_by_type?: Record<string, number> } & Record<string, unknown>) | null;
};

export default async function ReviewPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const data = await backendGet<AuthoringCase>(`/authoring/cases/${encodeURIComponent(id)}`);
  if (!data) notFound();
  const { caseFile, anonymizedText, report } = data;
  const counts = report?.counts_by_type ?? {};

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

      <section className="intro review-intro">
        <div>
          <p className="eyebrow">Teacher review · {caseFile.status === "approved" ? "Approved" : "Pending approval"}</p>
          <h1>{caseFile.case.title}</h1>
        </div>
        <p className="intro-copy">
          Check the case against the anonymized record, correct the JSON, choose a level and a temperament, and approve.
          Approval creates the case's D-ID avatar if it has none, which uses D-ID credits. Only approved cases appear in the patient list.
        </p>
      </section>

      <CaseReview
        caseId={caseFile.case_id}
        initialJson={JSON.stringify(caseFile.case, null, 2)}
        initialDifficulty={caseFile.difficulty}
        initialTemperament={caseFile.temperament ?? null}
        suggested={caseFile.case.suggested_difficulty}
        status={caseFile.status}
      />

      <details className="review-panel">
        <summary>
          Anonymization report: {String(report?.replacement_count ?? 0)} replacements
          {Object.keys(counts).length > 0 &&
            ` (${Object.entries(counts).map(([type, count]) => `${type} ${count}`).join(", ")})`}
        </summary>
        <pre>{JSON.stringify(report, null, 2)}</pre>
      </details>
      <details className="review-panel">
        <summary>Anonymized record (what OpenAI received)</summary>
        <pre>{anonymizedText}</pre>
      </details>
    </main>
  );
}
