// Steps 1-2 of the pipeline: text extraction and anonymization, both run
// locally by anonymizer/local_pipeline.py (Presidio + spaCy). No OpenAI call.
// This is the only place that mints AnonymizedText.
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { ANONYMIZER_MINT, AnonymizedText } from "./anonymized-text";

export type AnonymizationReport = {
  language: "en" | "de";
  replacement_count: number;
  counts_by_type: Record<string, number>;
  replacements: { type: string; replacement: string; original: string; position: number; score: number; recognizer: string }[];
  [key: string]: unknown;
};

export type LocalResult = {
  anonymized: AnonymizedText;
  language: "en" | "de";
  report: AnonymizationReport;
};

export type LocalStep = "extracting" | "anonymizing";

const ROOT = process.cwd();
const PYTHON = path.join(ROOT, ".venv", "bin", "python");
const SCRIPT = path.join(ROOT, "anonymizer", "local_pipeline.py");
const SALT_FILE = path.join(ROOT, "data", ".anonymizer_salt");

/** Per-installation secret that makes the date offset unpredictable but stable per document. */
function ensureSalt(): string {
  if (!fs.existsSync(SALT_FILE)) {
    fs.mkdirSync(path.dirname(SALT_FILE), { recursive: true });
    fs.writeFileSync(SALT_FILE, crypto.randomBytes(32), { mode: 0o600 });
  }
  return SALT_FILE;
}

export async function extractAndAnonymize(filePath: string, onStep: (step: LocalStep) => void): Promise<LocalResult> {
  if (!fs.existsSync(PYTHON)) {
    throw new Error("The local anonymizer is not installed. Run: npm run setup:anonymizer");
  }
  const salt = ensureSalt();

  return new Promise((resolve, reject) => {
    const child = spawn(PYTHON, [SCRIPT, "--input", filePath, "--salt-file", salt], {
      // Make sure Homebrew's tesseract is found even when PATH is minimal.
      env: { ...process.env, PATH: `${process.env.PATH ?? ""}:/opt/homebrew/bin:/usr/local/bin`, PYTHONIOENCODING: "utf-8" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let buffer = "";
    let stderr = "";
    let result: LocalResult | null = null;
    let failure: string | null = null;

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      buffer += chunk;
      let newline: number;
      while ((newline = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (!line) continue;
        let event: { event: string; step?: LocalStep; message?: string; text?: string; language?: "en" | "de"; report?: AnonymizationReport };
        try {
          event = JSON.parse(line);
        } catch {
          continue;
        }
        if (event.event === "progress" && event.step) onStep(event.step);
        if (event.event === "error") failure = event.message ?? "The local anonymizer failed.";
        if (event.event === "result" && event.text !== undefined && event.report && event.language) {
          result = {
            anonymized: AnonymizedText.mint(ANONYMIZER_MINT, event.text),
            language: event.language,
            report: event.report,
          };
        }
      }
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      stderr = (stderr + chunk).slice(-4000);
    });
    child.on("error", (error) => reject(new Error(`Could not start the local anonymizer: ${error.message}`)));
    child.on("close", (code) => {
      if (result && code === 0) resolve(result);
      else reject(new Error(failure ?? `The local anonymizer exited with code ${code}. ${stderr.split("\n").slice(-3).join(" ")}`));
    });
  });
}
