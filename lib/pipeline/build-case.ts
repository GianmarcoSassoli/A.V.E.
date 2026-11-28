// Steps 3 and 4 of the pipeline: the only steps that call OpenAI, always via
// lib/openai/client.ts and always with AnonymizedText.
import { chat } from "../openai/client";
import { loadOpenAIConfig } from "../openai/config";
import { AnonymizedText, systemPrompt } from "./anonymized-text";
import {
  ExtractionSchema,
  PersonaSchema,
  formatIssues,
  toStrictJsonSchema,
  type CaseContent,
  type Extraction,
  type Fact,
} from "./case-schema";

const EXTRACTION_PROMPT = systemPrompt`
You turn an anonymized clinical record into a case file for a history-taking exercise.
Medical students will interview an AI patient who plays this case, in English.

The record may be in German or English. Write every field of the case file in English.

Anonymization: the record contains placeholders such as [PERSON], [DOCTOR], [HOSPITAL], [PLACE],
[ADDRESS], [ID], [PHONE], [ORGANIZATION], [DATE], age bands like 50-59, and dates that were all
shifted by the same offset. Never guess what a placeholder hides. Never copy a placeholder into a
patient answer: say "the hospital", "my doctor", "where I live" instead. Turn shifted dates into
durations relative to the visit ("for about three weeks", "about ten years ago"), never absolute dates.

Facts:
- Only facts stated in the record. Never invent, infer or embellish a symptom, diagnosis, drug,
  dose, habit or relative. If a category has nothing in the record, leave it out.
- One atomic fact per entry. source is always "record". ids are F1, F2, F3… in order.
- category: chief_complaint (reason for the visit), present_illness (history of the current
  illness: onset, course, character, triggers, associated symptoms), past_medical_history,
  medications (including adherence if stated), allergies, family_history, habits (smoking,
  alcohol, drugs, diet, exercise), social_history (living situation, work, support).
- fact: the clinical truth, concise; medical terms allowed.
- surface_answer: what the patient says when the question is vague or broad. First person, plain
  spoken English, no medical terms, vaguer than the fact (e.g. fact "Exertional dyspnoea after one
  flight of stairs" -> surface_answer "I get a bit puffed out sometimes.").
- reveal_when: the specific kind of question that gets the full fact (e.g. "Asks how far they
  can walk or climb stairs before getting breathless").
- Exam, lab and imaging results are not facts the patient knows: put them in
  hidden_from_patient.findings. The diagnosis goes in hidden_from_patient.diagnosis.

Other fields:
- demographics: the age band from the record (e.g. "50-59"; "unknown" if absent) and sex.
- denials: symptoms the record explicitly says are absent, phrased as the patient would deny them.
- jargon: medical terms from this case the patient must never say.
- title and student_task must not reveal the diagnosis.
- suggested_difficulty: easy for a clear single-problem story with few facts; medium for several
  relevant facts or a moderately complex story; hard for many facts, sensitive topics (substance
  use, mental health, sexual history, adherence problems) or a misleading presentation.
`;

const PERSONA_PROMPT = systemPrompt`
You create the persona of a simulated patient for a medical history-taking exercise.
You receive a case file in JSON. Its facts are fixed and must stay true.

Create:
- name: an invented full name that fits the age band and sex. Never reuse anything that looks like
  a placeholder.
- personality: how this patient behaves in the interview (for example anxious, talkative,
  minimising, guarded, irritable, stoic). Pick something that makes the interview realistic.
- speaking_style: word choice, sentence length, verbal habits. Lay English only.
- life_story: a short invented background (family situation, daily life) consistent with the case.
- emotional_state: how the patient feels about the problem today.
- opening_line: the first thing the patient says to the student, in character, vague, about the
  chief complaint only.
- extra_facts: a few invented social details the student might ask about (living situation,
  hobbies, family roles, job type if the record gives none). Category social_history, source
  "generated", ids G1, G2… Each needs fact, surface_answer and reveal_when like the case facts.

Hard rules:
- Never invent clinical facts: no new symptoms, diagnoses, medications, allergies, illnesses in the
  family, or habits such as smoking, alcohol or drug use. Those come only from the case file.
- Nothing you invent may contradict or duplicate a case fact.
- Show the personality through how the patient talks; never have the patient state it.
`;

function parseJson<T>(raw: string, schema: { safeParse: (value: unknown) => { success: true; data: T } | { success: false; error: import("zod").ZodError } }, step: string): T {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new Error(`${step}: the model did not return valid JSON.`);
  }
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new Error(`${step}: the model's JSON does not match the schema (${formatIssues(parsed.error).slice(0, 3).join("; ")}).`);
  }
  return parsed.data;
}

/** Step 3: anonymized record → structured case facts. */
export async function extractCase(record: AnonymizedText) {
  const { modelSmart } = loadOpenAIConfig();
  const result = await chat({
    purpose: "case.extract",
    model: modelSmart,
    system: EXTRACTION_PROMPT,
    messages: [{ role: "user", content: record }],
    temperature: 0,
    jsonSchema: { name: "case_extraction", schema: toStrictJsonSchema(ExtractionSchema) },
    maxOutputTokens: 12_000,
  });
  const extraction = parseJson(result.text, ExtractionSchema, "Building case");
  // Everything from this step comes from the record; ids are renumbered to be safe.
  extraction.facts = extraction.facts.map((fact, index) => ({ ...fact, id: `F${index + 1}`, source: "record" }));
  return { extraction, modelOutput: result };
}

/** Step 4: case facts → persona. Record facts are never handed back to the model to rewrite. */
export async function createPersona(
  extraction: Extraction,
  modelOutput: Awaited<ReturnType<typeof chat>>,
): Promise<CaseContent> {
  // The input is step 3's model output (from AnonymizedText), so it is anonymized too.
  const caseJson = AnonymizedText.fromModelOutput(modelOutput, JSON.stringify(extraction, null, 2));
  const result = await chat({
    purpose: "case.persona",
    model: loadOpenAIConfig().modelSmart,
    system: PERSONA_PROMPT,
    messages: [{ role: "user", content: caseJson }],
    temperature: 0,
    jsonSchema: { name: "case_persona", schema: toStrictJsonSchema(PersonaSchema) },
    maxOutputTokens: 6_000,
  });
  const persona = parseJson(result.text, PersonaSchema, "Creating persona");

  // Guard: the persona step may only add invented, non-clinical social details.
  const generated: Fact[] = persona.extra_facts.map((fact, index) => ({
    ...fact,
    id: `G${index + 1}`,
    category: "social_history",
    source: "generated",
  }));
  const { extra_facts: _ignored, ...personaFields } = persona;
  return {
    ...extraction,
    persona: { ...personaFields, source: "generated" },
    facts: [...extraction.facts, ...generated],
  };
}
