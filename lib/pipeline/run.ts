// Clinical record → pending case file. Used by the upload route and the CLI.
//   1-2. extract + anonymize locally (Python, Presidio)   no OpenAI
//   3.   structured extraction                             OpenAI (SMART, temperature 0)
//   4.   persona enrichment                                OpenAI (SMART, temperature 0)
//   5.   save as pending; the teacher reviews and approves  no OpenAI
import { createPersona, extractCase } from "./build-case";
import { newCaseId, saveCase, saveCaseArtifacts } from "./case-store";
import { extractAndAnonymize } from "./local-anonymizer";

export type PipelineStep = "extracting" | "anonymizing" | "building_case" | "creating_persona" | "saving";

export const STEP_LABELS: Record<PipelineStep, string> = {
  extracting: "Extracting text…",
  anonymizing: "Anonymizing…",
  building_case: "Building case…",
  creating_persona: "Creating persona…",
  saving: "Saving…",
};

export async function runPipeline(filePath: string, onStep: (step: PipelineStep) => void = () => {}) {
  const local = await extractAndAnonymize(filePath, onStep);

  onStep("building_case");
  const { extraction, modelOutput } = await extractCase(local.anonymized);

  onStep("creating_persona");
  const content = await createPersona(extraction, modelOutput);

  onStep("saving");
  const caseId = newCaseId();
  saveCaseArtifacts(caseId, local.anonymized.text, local.report);
  saveCase({
    schema_version: "ave-upload-1",
    case_id: caseId,
    status: "pending",
    created_at: new Date().toISOString(),
    approved_at: null,
    difficulty: null,
    source: { kind: "uploaded", language: local.language, model: modelOutput.model },
    case: content,
  });
  return { caseId, replacements: local.report.replacement_count, language: local.language };
}
