import Link from "next/link";
import { notFound } from "next/navigation";
import { BrandLink } from "@/components/BrandLink";
import { CaseReview } from "@/components/CaseReview";
import { getCase, getCaseArtifacts } from "@/lib/pipeline/case-store";

export const dynamic = "force-dynamic";

export default async function ReviewPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const caseFile = getCase(id);
  if (!caseFile) notFound();
  const { anonymizedText, report } = getCaseArtifacts(id);
  const counts = (report?.counts_by_type ?? {}) as Record<string, number>;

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
          Check the case against the anonymized record, correct the JSON, choose a level and approve.
          Only approved cases appear in the patient list.
        </p>
      </section>

      <CaseReview
        caseId={caseFile.case_id}
        initialJson={JSON.stringify(caseFile.case, null, 2)}
        initialDifficulty={caseFile.difficulty}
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
