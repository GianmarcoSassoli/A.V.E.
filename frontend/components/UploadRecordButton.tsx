"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { PUBLIC_BACKEND_URL } from "@/lib/backend";

type Step = "uploading" | "extracting" | "anonymizing" | "building_case" | "creating_persona" | "saving";

const STEPS: { id: Step; label: string }[] = [
  { id: "uploading", label: "Uploading…" },
  { id: "extracting", label: "Extracting text…" },
  { id: "anonymizing", label: "Anonymizing…" },
  { id: "building_case", label: "Building case…" },
  { id: "creating_persona", label: "Creating persona…" },
  { id: "saving", label: "Saving…" },
];

type ServerEvent =
  | { type: "step"; step: Step }
  | { type: "done"; caseId: string }
  | { type: "error"; message: string };

export function UploadRecordButton() {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const [step, setStep] = useState<Step | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fileName, setFileName] = useState("");
  const running = step !== null;

  async function upload(file: File) {
    setError(null);
    setFileName(file.name);
    setStep("uploading");
    const started = performance.now();
    try {
      const form = new FormData();
      form.append("file", file);
      let response: Response;
      try {
        response = await fetch(`${PUBLIC_BACKEND_URL}/api/v1/cases/uploads`, { method: "POST", body: form });
      } catch {
        throw new Error(`The backend is not reachable at ${PUBLIC_BACKEND_URL}.`);
      }
      if (!response.ok) {
        // Validation errors (wrong file type, too large) come back as one JSON object.
        const body = (await response.json().catch(() => null)) as { error?: { message?: string } } | null;
        throw new Error(body?.error?.message ?? `Upload failed (${response.status}).`);
      }
      if (!response.body) throw new Error(`Upload failed (${response.status}).`);

      // The server streams one JSON event per line while the pipeline runs.
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = "";
      for (;;) {
        const { value, done } = await reader.read();
        buffer += value ?? "";
        const lines = buffer.split("\n");
        // Keep a partial line for the next chunk; at the end, parse whatever is left.
        buffer = done ? "" : (lines.pop() ?? "");
        for (const line of lines) {
          if (!line.trim()) continue;
          const event = JSON.parse(line) as ServerEvent;
          if (event.type === "step") setStep(event.step);
          if (event.type === "error") throw new Error(event.message);
          if (event.type === "done") {
            console.info(`[pipeline] ${Math.round(performance.now() - started)} ms`);
            router.push(`/admin/cases/${event.caseId}`);
            return;
          }
        }
        if (done) break;
      }
      throw new Error("The pipeline stopped without a result.");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Upload failed.");
      setStep(null);
    } finally {
      if (inputRef.current) inputRef.current.value = "";
    }
  }

  const currentIndex = STEPS.findIndex((item) => item.id === step);

  return (
    <div className="upload-area">
      <input
        ref={inputRef}
        type="file"
        accept=".pdf,.txt,application/pdf,text/plain"
        className="sr-only"
        id="record-upload"
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) void upload(file);
        }}
        disabled={running}
      />
      <button
        className="button button-primary upload-button"
        onClick={() => inputRef.current?.click()}
        disabled={running}
      >
        {running ? (
          <span className="spinner" aria-hidden="true" />
        ) : (
          <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path d="M12 16V4M7 9l5-5 5 5M5 15v3a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-3" />
          </svg>
        )}
        {running ? "Processing record…" : "Upload clinical record"}
      </button>

      {running && (
        <div className="upload-progress" role="status" aria-live="polite">
          <strong>{fileName}</strong>
          <ol>
            {STEPS.map((item, index) => (
              <li
                key={item.id}
                className={index < currentIndex ? "done" : index === currentIndex ? "active" : ""}
              >
                {item.label}
              </li>
            ))}
          </ol>
        </div>
      )}

      {error && (
        <div className="notice notice-error upload-error" role="alert">
          <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <circle cx="12" cy="12" r="9" /><path d="M12 7v6M12 17h.01" />
          </svg>
          <div>
            <strong>Could not build the case</strong>
            <p>{error}</p>
          </div>
        </div>
      )}
    </div>
  );
}
