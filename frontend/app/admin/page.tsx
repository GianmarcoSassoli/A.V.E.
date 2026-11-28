import Link from "next/link";
import { BrandLink } from "@/components/BrandLink";
import { DeleteCaseButton } from "@/components/DeleteCaseButton";
import { DifficultyFilter, countByLevel, filterHref, parseLevel } from "@/components/DifficultyFilter";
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

type Status = AdminCase["status"];
const STATUS_OPTIONS: { value: Status | null; label: string }[] = [
  { value: null, label: "All cases" },
  { value: "pending", label: "Pending" },
  { value: "approved", label: "Published" },
];

function parseStatus(value: string | string[] | undefined): Status | null {
  if (value === "pending") return "pending";
  if (value === "published" || value === "approved") return "approved";
  return null;
}

export default async function AdminPage({
  searchParams,
}: {
  searchParams: Promise<{
    level?: string | string[];
    status?: string | string[];
    published?: string | string[];
    avatarError?: string | string[];
  }>;
}) {
  const params = await searchParams;
  const level = parseLevel(params.level);
  const status = parseStatus(params.status);
  const statusParam = status === "approved" ? "published" : status;
  let cases: AdminCase[] = [];
  let backendError: string | null = null;

  try {
    cases = (await backendGet<AdminCase[]>("/authoring/cases")) ?? [];
  } catch (error) {
    backendError = error instanceof Error ? error.message : "The backend is not reachable.";
  }

  const pendingCount = cases.filter((item) => item.status === "pending").length;
  const publishedCount = cases.filter((item) => item.status === "approved").length;
  // Each filter's counts reflect the other filter, so the numbers match what a click shows.
  const byLevel = level ? cases.filter((item) => item.difficulty === level) : cases;
  const byStatus = status ? cases.filter((item) => item.status === status) : cases;
  const visible = byLevel.filter((item) => !status || item.status === status);
  // Set by the review page after "Publish": which case, and why its avatar failed (if it did).
  const publishedCase = typeof params.published === "string" ? cases.find((item) => item.id === params.published) : undefined;
  const avatarError = typeof params.avatarError === "string" ? params.avatarError : null;

  return (
    <main className="app-shell">
      <header className="topbar">
        <BrandLink />
        <div className="session-meta">
          <span className="session-label">Teacher admin</span>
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

      {cases.length > 0 && (
        <div className="filter-row">
          <nav className="level-filter" aria-label="Filter by status">
            {STATUS_OPTIONS.map((option) => (
              <Link
                key={option.label}
                href={filterHref("/admin", { status: option.value === "approved" ? "published" : option.value, level })}
                className={`level-chip status-chip-${option.value ?? "all"} ${status === option.value ? "selected" : ""}`}
                aria-current={status === option.value ? "page" : undefined}
              >
                {option.label}{" "}
                <span>{option.value ? byLevel.filter((item) => item.status === option.value).length : byLevel.length}</span>
              </Link>
            ))}
          </nav>
          <DifficultyFilter
            basePath="/admin"
            keep={{ status: statusParam }}
            allLabel="All levels"
            current={level}
            counts={countByLevel(byStatus)}
            total={byStatus.length}
          />
        </div>
      )}

      {publishedCase && (
        <div className={`notice ${avatarError ? "notice-warning" : "notice-success"}`} role="status">
          <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
            {avatarError ? (
              <>
                <circle cx="12" cy="12" r="9" /><path d="M12 8v5M12 16.5v.5" />
              </>
            ) : (
              <>
                <circle cx="12" cy="12" r="9" /><path d="M8 12.5l2.8 2.8L16 9.8" />
              </>
            )}
          </svg>
          <div>
            <strong>“{publishedCase.title}” is published</strong>
            {avatarError ? (
              <p>
                Its avatar could not be created, so students talk to it in text only. {avatarError}{" "}
                <Link href={`/admin/cases/${publishedCase.id}`}>Open the case</Link> and publish again to retry.
              </p>
            ) : (
              <p>Students can now find this patient in the student view.</p>
            )}
          </div>
        </div>
      )}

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

      {cases.length > 0 && visible.length === 0 && (
        <p className="list-empty">No {status === "pending" ? "pending " : status === "approved" ? "published " : ""}{level ? `${DIFFICULTY_LABEL[level].toLowerCase()} ` : ""}cases.</p>
      )}

      {visible.length > 0 && (
        <section className="admin-case-list" aria-label="Patient cases">
          {visible.map((item) => (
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
              <div className="admin-case-actions">
                <Link className="button button-quiet" href={`/admin/cases/${item.id}`}>
                  {item.status === "approved" ? "Edit case" : "Review case"}
                </Link>
                <DeleteCaseButton caseId={item.id} title={item.title} published={item.status === "approved"} />
              </div>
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
