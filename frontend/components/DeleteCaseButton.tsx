"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { PUBLIC_BACKEND_URL } from "@/lib/backend";

type Props = { caseId: string; title: string; published: boolean };

// Trash button on an admin case row; deleting needs a second, explicit confirmation.
export function DeleteCaseButton({ caseId, title, published }: Props) {
  const router = useRouter();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function open() {
    setError(null);
    dialogRef.current?.showModal();
  }

  function close() {
    if (!busy) dialogRef.current?.close();
  }

  async function confirmDelete() {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`${PUBLIC_BACKEND_URL}/api/v1/authoring/cases/${encodeURIComponent(caseId)}`, {
        method: "DELETE",
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: { message?: string } };
        setError(body.error?.message ?? `Delete failed (${response.status}).`);
        return;
      }
      dialogRef.current?.close();
      router.refresh();
    } catch {
      setError("Could not reach the server.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button type="button" className="icon-button icon-button-danger" onClick={open} aria-label={`Delete ${title}`} title="Delete case">
        <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path d="M4 7h16M10 11v6M14 11v6M5.5 7l1 12a2 2 0 0 0 2 1.8h7a2 2 0 0 0 2-1.8l1-12M9 7V4.8A.8.8 0 0 1 9.8 4h4.4a.8.8 0 0 1 .8.8V7" />
        </svg>
      </button>

      <dialog
        ref={dialogRef}
        className="confirm-dialog"
        aria-labelledby={`delete-title-${caseId}`}
        onCancel={(event) => {
          if (busy) event.preventDefault();
        }}
        onClick={(event) => {
          if (event.target === event.currentTarget) close();
        }}
      >
        <div className="confirm-dialog-body">
          <h2 id={`delete-title-${caseId}`}>Delete this case?</h2>
          <p>
            <strong>{title}</strong> will be deleted permanently
            {published ? " and removed from the student view" : ""}. This cannot be undone.
          </p>
          {error && <p className="confirm-dialog-error" role="alert">{error}</p>}
          <div className="confirm-dialog-actions">
            <button type="button" className="button button-quiet" onClick={close} disabled={busy}>
              Cancel
            </button>
            <button type="button" className="button button-danger" onClick={() => void confirmDelete()} disabled={busy}>
              {busy ? "Deleting…" : "Delete case"}
            </button>
          </div>
        </div>
      </dialog>
    </>
  );
}
