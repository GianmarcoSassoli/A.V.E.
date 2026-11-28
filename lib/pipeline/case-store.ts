// Uploaded cases on disk (data/cases, git-ignored). Each case has:
//   <id>.json                       the case file (pending or approved)
//   <id>.anonymization-report.json  what the local anonymizer replaced
//   <id>.anonymized.txt             the anonymized record, for the teacher's review
// The original upload is never stored.
import fs from "node:fs";
import path from "node:path";
import { CaseFileSchema, type CaseFile } from "./case-schema";

const DIR = path.join(process.cwd(), "data", "cases");
const ID_RE = /^up-[a-z0-9-]+$/;

function file(id: string, suffix: string): string {
  if (!ID_RE.test(id)) throw new Error("Invalid case id.");
  return path.join(DIR, `${id}${suffix}`);
}

export function newCaseId(): string {
  const date = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  return `up-${date}-${Math.random().toString(36).slice(2, 8)}`;
}

export function saveCase(caseFile: CaseFile): void {
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(file(caseFile.case_id, ".json"), `${JSON.stringify(CaseFileSchema.parse(caseFile), null, 2)}\n`);
}

export function saveCaseArtifacts(id: string, anonymizedText: string, report: unknown): void {
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(file(id, ".anonymized.txt"), anonymizedText);
  fs.writeFileSync(file(id, ".anonymization-report.json"), `${JSON.stringify(report, null, 2)}\n`);
}

export function getCase(id: string): CaseFile | null {
  if (!ID_RE.test(id)) return null;
  const target = file(id, ".json");
  if (!fs.existsSync(target)) return null;
  const parsed = CaseFileSchema.safeParse(JSON.parse(fs.readFileSync(target, "utf8")));
  return parsed.success ? parsed.data : null;
}

export function getCaseArtifacts(id: string): { anonymizedText: string | null; report: Record<string, unknown> | null } {
  const read = (suffix: string) => (fs.existsSync(file(id, suffix)) ? fs.readFileSync(file(id, suffix), "utf8") : null);
  const report = read(".anonymization-report.json");
  return { anonymizedText: read(".anonymized.txt"), report: report ? JSON.parse(report) : null };
}

export function listCases(): CaseFile[] {
  if (!fs.existsSync(DIR)) return [];
  return fs
    .readdirSync(DIR)
    .filter((name) => /^up-[a-z0-9-]+\.json$/.test(name))
    .map((name) => getCase(name.replace(/\.json$/, "")))
    .filter((c): c is CaseFile => c !== null)
    .sort((a, b) => a.created_at.localeCompare(b.created_at));
}
