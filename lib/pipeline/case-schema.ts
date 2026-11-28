// Schema of an uploaded case file. The same zod schemas produce the JSON
// Schema sent to OpenAI (structured output) and validate the model's answer
// and the teacher's edits.
import { z } from "zod";

export const DIFFICULTIES = ["easy", "medium", "hard"] as const;
export const FACT_CATEGORIES = [
  "chief_complaint",
  "present_illness",
  "past_medical_history",
  "medications",
  "allergies",
  "family_history",
  "habits",
  "social_history",
] as const;

export const FactSchema = z.object({
  id: z.string().describe("Stable id, e.g. F1, F2…"),
  category: z.enum(FACT_CATEGORIES),
  fact: z.string().describe("The clinical truth, concise, in English, may use medical terms."),
  surface_answer: z
    .string()
    .describe("What the patient says when the question is vague: first person, lay English, no medical terms, vaguer than the fact."),
  reveal_when: z.string().describe("The kind of question that makes the patient give the full fact."),
  source: z.enum(["record", "generated"]),
});

const Demographics = z.object({
  age_band: z.string().describe("Age band only, e.g. '50-59'."),
  sex: z.enum(["female", "male", "unknown"]),
});

const HiddenFromPatient = z.object({
  diagnosis: z.string().describe("Working or final diagnosis from the record. The patient never says it."),
  findings: z.array(z.string()).describe("Exam, lab and imaging results. The patient does not know them."),
});

const SuggestedDifficulty = z.object({
  level: z.enum(DIFFICULTIES),
  reason: z.string().describe("One sentence on why, based on the case's complexity."),
});

/** Step 3 output: structured extraction from the anonymized record. */
export const ExtractionSchema = z.object({
  title: z.string().describe("Short neutral title naming the main complaint, without the diagnosis."),
  student_task: z.string().describe("One sentence task for the student, e.g. 'Take a focused history from a woman in her 50s with…'"),
  demographics: Demographics,
  facts: z.array(FactSchema),
  denials: z.array(z.string()).describe("Symptoms the record says are absent, as the patient would deny them."),
  jargon: z.array(z.string()).describe("Medical terms from this case the patient must never use."),
  hidden_from_patient: HiddenFromPatient,
  suggested_difficulty: SuggestedDifficulty,
});

const PersonaCore = {
  name: z.string().describe("Invented full name that fits age band and sex."),
  personality: z.string().describe("How the patient behaves in the conversation."),
  speaking_style: z.string().describe("Word choice, sentence length, verbal habits."),
  life_story: z.string().describe("Short invented background that does not add clinical facts."),
  emotional_state: z.string(),
  opening_line: z.string().describe("First words to the student: vague, lay language, about the chief complaint."),
};

/** Step 4 output: persona enrichment. */
export const PersonaSchema = z.object({
  ...PersonaCore,
  extra_facts: z
    .array(FactSchema)
    .describe("Only invented NON-clinical social details (category social_history, source generated)."),
});

export const PersonaFieldsSchema = z.object({ ...PersonaCore, source: z.literal("generated") });

/** The editable part of a case, shown to the teacher. */
export const CaseContentSchema = ExtractionSchema.omit({ facts: true })
  .extend({ persona: PersonaFieldsSchema, facts: z.array(FactSchema) })
  .superRefine((content, ctx) => {
    if (content.facts.length === 0) ctx.addIssue({ code: "custom", path: ["facts"], message: "At least one fact is required." });
    const seen = new Set<string>();
    content.facts.forEach((fact, index) => {
      if (seen.has(fact.id)) ctx.addIssue({ code: "custom", path: ["facts", index, "id"], message: `Duplicate fact id ${fact.id}.` });
      seen.add(fact.id);
      for (const key of ["fact", "surface_answer", "reveal_when"] as const) {
        if (!fact[key].trim()) ctx.addIssue({ code: "custom", path: ["facts", index, key], message: "Must not be empty." });
      }
    });
    for (const key of ["name", "opening_line"] as const) {
      if (!content.persona[key].trim()) ctx.addIssue({ code: "custom", path: ["persona", key], message: "Must not be empty." });
    }
  });

export const CaseFileSchema = z.object({
  schema_version: z.literal("ave-upload-1"),
  case_id: z.string(),
  status: z.enum(["pending", "approved"]),
  created_at: z.string(),
  approved_at: z.string().nullable(),
  difficulty: z.enum(DIFFICULTIES).nullable(),
  source: z.object({ kind: z.literal("uploaded"), language: z.enum(["en", "de"]), model: z.string() }),
  case: CaseContentSchema,
});

export type Fact = z.infer<typeof FactSchema>;
export type Extraction = z.infer<typeof ExtractionSchema>;
export type Persona = z.infer<typeof PersonaSchema>;
export type CaseContent = z.infer<typeof CaseContentSchema>;
export type CaseFile = z.infer<typeof CaseFileSchema>;

/** JSON Schema in the shape OpenAI strict structured outputs require. */
export function toStrictJsonSchema(schema: z.ZodType): Record<string, unknown> {
  const json = z.toJSONSchema(schema, { target: "draft-7", unrepresentable: "throw" }) as Record<string, unknown>;
  delete json.$schema;
  const strictify = (node: unknown): void => {
    if (Array.isArray(node)) return node.forEach(strictify);
    if (!node || typeof node !== "object") return;
    const record = node as Record<string, unknown>;
    if (record.type === "object" && record.properties) {
      record.additionalProperties = false;
      record.required = Object.keys(record.properties as object);
    }
    Object.values(record).forEach(strictify);
  };
  strictify(json);
  return json;
}

/** Readable list of validation problems, one per line. */
export function formatIssues(error: z.ZodError): string[] {
  return error.issues.map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`);
}
