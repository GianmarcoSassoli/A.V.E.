import Link from "next/link";
import { BrandLink } from "@/components/BrandLink";
import { UploadRecordButton } from "@/components/UploadRecordButton";
import { backendGet } from "@/lib/backend";
import { DIFFICULTY_LABEL, type Difficulty } from "@/lib/difficulty";

export const dynamic = "force-dynamic";

type AdminCase = {
  id: string;
  title: string;
  status: "pending" | "approved";
  difficulty: Difficulty | null;
  createdAt: string;
};

export default async function AdminPage() {
  let cases: AdminCase[] = [];
  let backendError: string | null = null;

  try {
    cases = (await backendGet<AdminCase[]>("/authoring/cases")) ?? [];
  } catch (error) {
    backendError = error instanceof Error ? error.message : "The backend is not reachable.";
  }

  const pendingCount = cases.filter((item) => item.status === "pending").length;
  const publishedCount = cases.filter((item) => item.status === "approved").length;

  return (
    <main className="app-shell">
      <header className="topbar">
        <BrandLink />
        <div className="session-meta">
          <Link className="back-link" href="/">Student view</Link>
        </div>
      </header>

      <section className="intro admin-intro">
        <div>
          <p className="eyebrow">Teacher admin</p>
          <h1>Manage patient cases.</h1>
        </div>
        <p className="intro-copy">
          Upload a clinical record, review the generated patient, and publish it for students.
          Only published patients appear in the student view.
        </p>
      </section>

      <div className="list-toolbar">
        <div>
          <span className="section-kicker">Patient cases</span>
          <h2>{pendingCount} pending · {publishedCount} published</h2>
        </div>
        <UploadRecordButton />
      </div>

      {backendError && (
        <div className="notice notice-warning" role="alert">
          <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <circle cx="12" cy="12" r="9" /><path d="M12 8v5M12 16.5v.5" />
          </svg>
          <div>
            <strong>Cases could not be loaded</strong>
            <p>{backendError}</p>
          </div>
        </div>
      )}

      {!backendError && cases.length === 0 && (
        <section className="admin-empty">
          <h2>No patient cases yet</h2>
          <p>Upload a PDF or text clinical record to create the first patient.</p>
        </section>
      )}

      {cases.length > 0 && (
        <section className="admin-case-list" aria-label="Patient cases">
          {cases.map((item) => (
            <article className="admin-case-row" key={item.id}>
              <div>
                <div className="admin-case-meta">
                  <span className={`case-status case-status-${item.status}`}>
                    {item.status === "approved" ? "Published" : "Pending review"}
                  </span>
                  {item.difficulty && (
                    <span className={`difficulty difficulty-${item.difficulty}`}>
                      {DIFFICULTY_LABEL[item.difficulty]}
                    </span>
                  )}
                </div>
                <h2>{item.title}</h2>
                <p>Created {new Date(item.createdAt).toLocaleString("en-GB")}</p>
              </div>
              <Link className="button button-quiet" href={`/admin/cases/${item.id}`}>
                {item.status === "approved" ? "Edit case" : "Review case"}
              </Link>
            </article>
          ))}
        </section>
      )}

      <footer className="footer">
        <span>A.V.E. teacher administration</span>
        <Link href="/">Open student view</Link>
      </footer>
    </main>
  );
}
