import Link from "next/link";
import { notFound } from "next/navigation";
import { BrandLink } from "@/components/BrandLink";
import { CaseReview } from "@/components/CaseReview";
import { backendGet } from "@/lib/backend";
import type { Difficulty } from "@/lib/difficulty";
import type { Temperament } from "@/lib/temperament";

export const dynamic = "force-dynamic";

type AuthoringCase = {
  caseFile: {
    case_id: string;
    status: "pending" | "approved";
    difficulty: Difficulty | null;
    temperament?: Temperament | null;
    case: { title: string; suggested_difficulty: { level: Difficulty; reason: string } } & Record<string, unknown>;
  };
  markdown: string;
};

export default async function AdminCasePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const data = await backendGet<AuthoringCase>(`/authoring/cases/${encodeURIComponent(id)}`);
  if (!data) notFound();

  const { caseFile, markdown } = data;

  return (
    <main className="app-shell">
      <header className="topbar">
        <BrandLink />
        <div className="session-meta">
          <Link className="back-link" href="/admin">
            <svg viewBox="0 0 20 20" fill="none" aria-hidden="true">
              <path d="M12 5l-5 5 5 5" />
            </svg>
            All cases
          </Link>
        </div>
      </header>

      <section className="intro review-intro">
        <div>
          <p className="eyebrow">Teacher admin · {caseFile.status === "approved" ? "Published" : "Pending review"}</p>
          <h1>{caseFile.case.title}</h1>
        </div>
        <p className="intro-copy">
          Check and correct the case text, choose a level and a temperament, and publish.
          Publishing creates the patient&apos;s D-ID avatar if it has none. Only published cases appear in the student view.
        </p>
      </section>

      <CaseReview
        caseId={caseFile.case_id}
        initialMarkdown={markdown}
        initialDifficulty={caseFile.difficulty}
        initialTemperament={caseFile.temperament ?? null}
        suggested={caseFile.case.suggested_difficulty}
        status={caseFile.status}
      />
    </main>
  );
}
