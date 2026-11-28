// Single source of truth for OpenAI settings. Read from process.env, which
// Next.js fills from .env at startup (scripts load .env themselves).
import path from "node:path";

export type ReasoningEffort = "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

export type OpenAIConfig = {
  apiKey: string | null;
  mock: boolean;
  modelSmart: string;
  modelFast: string;
  reasoningEffort: ReasoningEffort | null;
  maxSpendUsd: number;
  usageLogFile: string;
  cacheDir: string;
};

export const DEFAULT_MODEL_SMART = "gpt-6-luna";
export const DEFAULT_MODEL_FAST = "gpt-6-luna";
const DEFAULT_MAX_SPEND_USD = 2;
const EFFORTS: ReasoningEffort[] = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];

export class OpenAIConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OpenAIConfigError";
  }
}

function env(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value ? value : undefined;
}

export function loadOpenAIConfig(): OpenAIConfig {
  const effortRaw = process.env.OPENAI_REASONING_EFFORT;
  let reasoningEffort: ReasoningEffort | null = "none";
  if (effortRaw !== undefined) {
    const effort = effortRaw.trim();
    if (effort === "") reasoningEffort = null;
    else if (EFFORTS.includes(effort as ReasoningEffort)) reasoningEffort = effort as ReasoningEffort;
    else {
      throw new OpenAIConfigError(
        `OPENAI_REASONING_EFFORT="${effort}" is not valid. Use one of ${EFFORTS.join(", ")}, or leave it empty.`,
      );
    }
  }

  const spendRaw = env("OPENAI_MAX_SPEND_USD");
  const maxSpendUsd = spendRaw === undefined ? DEFAULT_MAX_SPEND_USD : Number(spendRaw);
  if (!Number.isFinite(maxSpendUsd) || maxSpendUsd < 0) {
    throw new OpenAIConfigError(`OPENAI_MAX_SPEND_USD="${spendRaw}" must be a non-negative number of dollars.`);
  }

  return {
    apiKey: env("OPENAI_API_KEY") ?? null,
    mock: env("OPENAI_MOCK") === "1",
    modelSmart: env("OPENAI_MODEL_SMART") ?? DEFAULT_MODEL_SMART,
    modelFast: env("OPENAI_MODEL_FAST") ?? DEFAULT_MODEL_FAST,
    reasoningEffort,
    maxSpendUsd,
    usageLogFile: path.resolve(/*turbopackIgnore: true*/ env("OPENAI_USAGE_LOG") ?? "logs/openai_usage.jsonl"),
    cacheDir: path.resolve(/*turbopackIgnore: true*/ env("OPENAI_CACHE_DIR") ?? ".cache/openai"),
  };
}

/** Throws a readable error if the app cannot talk to OpenAI. Called at startup. */
export function assertOpenAIConfig(): OpenAIConfig {
  const config = loadOpenAIConfig();
  if (!config.mock && !config.apiKey) {
    throw new OpenAIConfigError(
      "OPENAI_API_KEY is missing. Copy .env.example to .env and set OPENAI_API_KEY " +
        "(or set OPENAI_MOCK=1 to run without OpenAI).",
    );
  }
  return config;
}
