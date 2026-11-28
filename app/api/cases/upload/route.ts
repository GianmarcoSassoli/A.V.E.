// POST a clinical record (PDF or .txt). Streams newline-delimited JSON events
// while the pipeline runs: {type:"step"}, then {type:"done"} or {type:"error"}.
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { BudgetExceededError } from "@/lib/openai/client";
import { runPipeline } from "@/lib/pipeline/run";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const MAX_BYTES = 15 * 1024 * 1024;
const ALLOWED = new Set([".pdf", ".txt"]);

function friendly(error: unknown): string {
  if (error instanceof BudgetExceededError) return error.message;
  return error instanceof Error ? error.message : "Unexpected error while building the case.";
}

export async function POST(request: Request) {
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return Response.json({ type: "error", message: "Expected a file upload." }, { status: 400 });
  }
  const file = form.get("file");
  if (!(file instanceof File)) return Response.json({ type: "error", message: "No file received." }, { status: 400 });
  const extension = path.extname(file.name).toLowerCase();
  if (!ALLOWED.has(extension)) {
    return Response.json({ type: "error", message: "Only PDF and .txt files are supported." }, { status: 400 });
  }
  if (file.size > MAX_BYTES) {
    return Response.json({ type: "error", message: "The file is larger than 15 MB." }, { status: 400 });
  }

  // The original record only lives in a private temp folder for the duration of the run.
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "ave-record-"));
  const tempFile = path.join(tempDir, `record-${crypto.randomUUID()}${extension}`);
  await fs.writeFile(tempFile, Buffer.from(await file.arrayBuffer()), { mode: 0o600 });

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (event: object) => controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
      try {
        const result = await runPipeline(tempFile, (step) => send({ type: "step", step }));
        send({ type: "done", caseId: result.caseId });
      } catch (error) {
        console.error("[pipeline]", error);
        send({ type: "error", message: friendly(error) });
      } finally {
        await fs.rm(tempDir, { recursive: true, force: true });
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store" },
  });
}
