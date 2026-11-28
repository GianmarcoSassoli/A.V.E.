// AnonymizedText is the only kind of content the OpenAI client accepts.
//
// It cannot be built from a plain string by ordinary code. There are exactly
// two ways to get one:
//   1. the local anonymizer (lib/pipeline/local-anonymizer.ts), which mints it
//      from the output of the Presidio step; this is the only importer of
//      ANONYMIZER_MINT;
//   2. AnonymizedText.fromModelOutput(), from a result the OpenAI client
//      returned. The model only ever saw anonymized input, so its output is
//      anonymized too.
// This is a guard against mistakes, not a security boundary: do not import
// ANONYMIZER_MINT anywhere else.

const MODEL_OUTPUT = Symbol("model-output");
export const ANONYMIZER_MINT = Symbol("anonymizer-mint");

export class AnonymizedText {
  readonly text: string;

  private constructor(text: string) {
    this.text = text;
  }

  /** Only for the local anonymizer. */
  static mint(token: typeof ANONYMIZER_MINT, text: string): AnonymizedText {
    if (token !== ANONYMIZER_MINT) throw new Error("AnonymizedText can only be minted by the local anonymizer.");
    return new AnonymizedText(text);
  }

  /**
   * Wraps text produced by the OpenAI client from anonymized input. `derived`
   * may be a re-serialisation of that output (e.g. parsed and re-formatted JSON);
   * the real result object must still be passed as proof of provenance.
   */
  static fromModelOutput(output: { readonly [MODEL_OUTPUT]: true; text: string }, derived?: string): AnonymizedText {
    if (output?.[MODEL_OUTPUT] !== true) throw new Error("Not a model output.");
    return new AnonymizedText(derived ?? output.text);
  }

  toString(): string {
    return this.text;
  }
}

/** Brand that the OpenAI client stamps on its results. Only lib/openai/client.ts may call this. */
export function stampModelOutput<T extends { text: string }>(result: T): T & { readonly [MODEL_OUTPUT]: true } {
  return Object.assign(result, { [MODEL_OUTPUT]: true as const });
}

// System prompts are developer-written constants. The tag refuses
// interpolation, so record text cannot slip into a system prompt.
export type SystemPrompt = { readonly kind: "system-prompt"; readonly text: string };

export function systemPrompt(strings: TemplateStringsArray, ...values: unknown[]): SystemPrompt {
  if (values.length > 0) {
    throw new Error("systemPrompt`` must be a constant: pass data as AnonymizedText messages instead.");
  }
  return Object.freeze({ kind: "system-prompt" as const, text: strings.raw.join("").trim() });
}
