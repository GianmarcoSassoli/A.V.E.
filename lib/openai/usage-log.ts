// Append-only JSONL log of every OpenAI call (one line per call), also used
// by the budget guard to know how much has been spent so far.
import fs from "node:fs";
import path from "node:path";

export type UsageEntry = {
  ts: string;
  purpose: string;
  model: string;
  outcome: "ok" | "error";
  source: "api" | "cache" | "mock";
  stream: boolean;
  input_tokens: number;
  cached_input_tokens: number;
  output_tokens: number;
  cost_usd: number;
  price_known: boolean;
  latency_ms: number;
  attempts: number;
  error?: string;
};

export function appendUsage(file: string, entry: UsageEntry): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `${JSON.stringify(entry)}\n`);
}

export function readUsage(file: string): UsageEntry[] {
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line.trim())
    .flatMap((line) => {
      try {
        return [JSON.parse(line) as UsageEntry];
      } catch {
        return [];
      }
    });
}

export function totalSpendUsd(file: string): number {
  return readUsage(file).reduce((sum, entry) => sum + (entry.cost_usd || 0), 0);
}
