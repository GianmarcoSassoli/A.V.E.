// The only module in the project that talks to OpenAI. Everything else calls
// chat() or chatStream() from here.
//
// Every call: accepts only AnonymizedText as content, checks the budget,
// uses the disk cache when temperature is 0, retries network/rate-limit
// errors (max 3 attempts), logs usage and cost to logs/openai_usage.jsonl,
// and returns fake answers when OPENAI_MOCK=1.
import OpenAI from "openai";
import type {
  ChatCompletionCreateParamsNonStreaming,
  ChatCompletionMessageParam,
} from "openai/resources/chat/completions";
import { AnonymizedText, stampModelOutput, type SystemPrompt } from "../pipeline/anonymized-text";
import { cacheKey, readCache, writeCache } from "./cache";
import { assertOpenAIConfig, type OpenAIConfig } from "./config";
import { estimateCostUsd } from "./pricing";
import { appendUsage, totalSpendUsd, type UsageEntry } from "./usage-log";

export type ChatMessage = { role: "user" | "assistant"; content: AnonymizedText };

export type ChatRequest = {
  /** Short label for the usage log, e.g. "case.extract". */
  purpose: string;
  model: string;
  system: SystemPrompt;
  messages: ChatMessage[];
  /** 0 makes the call deterministic and cacheable. */
  temperature?: number;
  /** Structured output: the answer is JSON matching this (strict) schema. */
  jsonSchema?: { name: string; schema: Record<string, unknown> };
  maxOutputTokens?: number;
};

export type ChatResult = {
  text: string;
  model: string;
  source: "api" | "cache" | "mock";
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  costUsd: number;
  latencyMs: number;
  attempts: number;
};

export class BudgetExceededError extends Error {
  constructor(
    readonly spentUsd: number,
    readonly limitUsd: number,
  ) {
    super(
      `OpenAI budget reached: $${spentUsd.toFixed(4)} spent of the $${limitUsd} limit (OPENAI_MAX_SPEND_USD). ` +
        "New calls are blocked. Raise the limit in .env if this is intended.",
    );
    this.name = "BudgetExceededError";
  }
}

export class OpenAICallError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "OpenAICallError";
  }
}

const MAX_ATTEMPTS = 3;
let sdkClient: { key: string; client: OpenAI } | null = null;

function getClient(config: OpenAIConfig): OpenAI {
  const key = config.apiKey ?? "";
  if (!sdkClient || sdkClient.key !== key) {
    // SDK retries are off: retry policy lives in withRetry() below.
    sdkClient = { key, client: new OpenAI({ apiKey: key, maxRetries: 0, timeout: 120_000 }) };
  }
  return sdkClient.client;
}

function validateRequest(request: ChatRequest): void {
  if (request.system?.kind !== "system-prompt") {
    throw new Error("system must be created with the systemPrompt`` tag.");
  }
  if (request.messages.length === 0) throw new Error("At least one message is required.");
  for (const message of request.messages) {
    if (!(message.content instanceof AnonymizedText)) {
      throw new Error(
        "The OpenAI client only accepts AnonymizedText. Run the text through the local anonymizer first.",
      );
    }
  }
}

function buildParams(request: ChatRequest, config: OpenAIConfig): ChatCompletionCreateParamsNonStreaming {
  const messages: ChatCompletionMessageParam[] = [
    { role: "system", content: request.system.text },
    ...request.messages.map((message) => ({ role: message.role, content: message.content.text })),
  ];
  const params: ChatCompletionCreateParamsNonStreaming = { model: request.model, messages };
  const effort = config.reasoningEffort;
  if (effort) params.reasoning_effort = effort;
  // Reasoning models only accept temperature when reasoning is off ("none").
  if (request.temperature !== undefined && (effort === null || effort === "none")) {
    params.temperature = request.temperature;
  }
  if (request.jsonSchema) {
    params.response_format = {
      type: "json_schema",
      json_schema: { name: request.jsonSchema.name, schema: request.jsonSchema.schema, strict: true },
    };
  }
  if (request.maxOutputTokens) params.max_completion_tokens = request.maxOutputTokens;
  return params;
}

function isRetryable(error: unknown): boolean {
  if (error instanceof OpenAI.APIConnectionError) return true; // includes timeouts
  if (error instanceof OpenAI.RateLimitError) return error.code !== "insufficient_quota";
  return false;
}

function backoffMs(attempt: number, error: unknown): number {
  if (error instanceof OpenAI.APIError && error.headers) {
    const retryAfterMs = Number(error.headers.get("retry-after-ms"));
    if (retryAfterMs > 0) return Math.min(retryAfterMs, 20_000);
    const retryAfter = Number(error.headers.get("retry-after"));
    if (retryAfter > 0) return Math.min(retryAfter * 1000, 20_000);
  }
  return Math.min(1000 * 2 ** (attempt - 1), 8000) + Math.random() * 250;
}

async function withRetry<T>(run: () => Promise<T>, onAttempt: (attempt: number) => void): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    onAttempt(attempt);
    try {
      return await run();
    } catch (error) {
      if (attempt >= MAX_ATTEMPTS || !isRetryable(error)) throw error;
      await new Promise((resolve) => setTimeout(resolve, backoffMs(attempt, error)));
    }
  }
}

function friendlyError(error: unknown, attempts: number): Error {
  if (error instanceof BudgetExceededError || error instanceof OpenAICallError) return error;
  if (error instanceof OpenAI.AuthenticationError) {
    return new OpenAICallError("OpenAI rejected the API key (401). Check OPENAI_API_KEY in .env.", 401);
  }
  if (error instanceof OpenAI.RateLimitError) {
    return error.code === "insufficient_quota"
      ? new OpenAICallError("The OpenAI account has no quota left (insufficient_quota).", 429)
      : new OpenAICallError(`OpenAI rate limit: still limited after ${attempts} attempts. Try again in a minute.`, 429);
  }
  if (error instanceof OpenAI.APIConnectionError) {
    return new OpenAICallError(`Could not reach OpenAI after ${attempts} attempts (network error or timeout).`);
  }
  if (error instanceof OpenAI.APIError) {
    return new OpenAICallError(`OpenAI error ${error.status ?? ""}: ${error.message}`, error.status);
  }
  return error instanceof Error ? error : new Error(String(error));
}

function assertBudget(config: OpenAIConfig): void {
  const spent = totalSpendUsd(config.usageLogFile);
  if (spent >= config.maxSpendUsd) throw new BudgetExceededError(spent, config.maxSpendUsd);
}

function log(config: OpenAIConfig, entry: Omit<UsageEntry, "ts">): void {
  appendUsage(config.usageLogFile, { ts: new Date().toISOString(), ...entry });
}

function makeResult(partial: Omit<ChatResult, "costUsd"> & { costUsd?: number }) {
  return stampModelOutput<ChatResult>({ costUsd: 0, ...partial });
}

// ---------------------------------------------------------------------------
// Mock answers

type JsonSchema = Record<string, unknown>;

function mockFromSchema(schema: JsonSchema, root: JsonSchema, name: string): unknown {
  if (typeof schema.$ref === "string") {
    const target = schema.$ref
      .replace(/^#\//, "")
      .split("/")
      .reduce<unknown>((node, key) => (node as JsonSchema)?.[key], root);
    return mockFromSchema(target as JsonSchema, root, name);
  }
  if (Array.isArray(schema.enum)) return schema.enum[0];
  if (schema.const !== undefined) return schema.const;
  const variants = (schema.anyOf ?? schema.oneOf) as JsonSchema[] | undefined;
  if (variants) return mockFromSchema(variants.find((v) => v.type !== "null") ?? variants[0], root, name);
  const type = Array.isArray(schema.type) ? schema.type.find((t) => t !== "null") : schema.type;
  switch (type) {
    case "object": {
      const properties = (schema.properties ?? {}) as Record<string, JsonSchema>;
      return Object.fromEntries(
        Object.entries(properties).map(([key, value]) => [key, mockFromSchema(value, root, key)]),
      );
    }
    case "array":
      return [mockFromSchema((schema.items ?? {}) as JsonSchema, root, name)];
    case "number":
    case "integer":
      return 0;
    case "boolean":
      return false;
    case "null":
      return null;
    default:
      return `[mock ${name.replace(/_/g, " ")}]`;
  }
}

function mockText(request: ChatRequest): string {
  if (request.jsonSchema) {
    const schema = request.jsonSchema.schema;
    return JSON.stringify(mockFromSchema(schema, schema, request.jsonSchema.name));
  }
  return "This is a mock answer (OPENAI_MOCK=1). No API call was made.";
}

// ---------------------------------------------------------------------------
// Public API

export async function chat(request: ChatRequest) {
  validateRequest(request);
  const config = assertOpenAIConfig();
  const params = buildParams(request, config);
  const started = performance.now();
  const base = { purpose: request.purpose, model: request.model, stream: false };
  const zeroUsage = { input_tokens: 0, cached_input_tokens: 0, output_tokens: 0, cost_usd: 0, price_known: true };

  if (config.mock) {
    const latencyMs = Math.round(performance.now() - started);
    log(config, { ...base, ...zeroUsage, outcome: "ok", source: "mock", latency_ms: latencyMs, attempts: 0 });
    return makeResult({
      text: mockText(request), model: request.model, source: "mock",
      inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, latencyMs, attempts: 0,
    });
  }

  const key = request.temperature === 0 ? cacheKey(params) : null;
  const cached = key ? readCache(config.cacheDir, key) : null;
  if (cached) {
    const latencyMs = Math.round(performance.now() - started);
    log(config, { ...base, ...zeroUsage, outcome: "ok", source: "cache", latency_ms: latencyMs, attempts: 0 });
    return makeResult({
      text: cached.text, model: cached.model, source: "cache",
      inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, latencyMs, attempts: 0,
    });
  }

  let attempts = 0;
  try {
    assertBudget(config);
    const client = getClient(config);
    const completion = await withRetry(() => client.chat.completions.create(params), (n) => (attempts = n));
    const latencyMs = Math.round(performance.now() - started);
    const usage = {
      inputTokens: completion.usage?.prompt_tokens ?? 0,
      cachedInputTokens: completion.usage?.prompt_tokens_details?.cached_tokens ?? 0,
      outputTokens: completion.usage?.completion_tokens ?? 0,
    };
    const { costUsd, priceKnown } = estimateCostUsd(completion.model, usage);
    const choice = completion.choices[0];
    const problem =
      choice?.finish_reason === "length"
        ? "The model hit the output token limit before finishing."
        : choice?.message.refusal
          ? `The model refused: ${choice.message.refusal}`
          : null;
    log(config, {
      ...base, model: completion.model, outcome: problem ? "error" : "ok", source: "api",
      input_tokens: usage.inputTokens, cached_input_tokens: usage.cachedInputTokens,
      output_tokens: usage.outputTokens, cost_usd: costUsd, price_known: priceKnown,
      latency_ms: latencyMs, attempts, ...(problem ? { error: problem } : {}),
    });
    if (problem) throw new OpenAICallError(problem);

    const text = choice?.message.content ?? "";
    if (key) writeCache(config.cacheDir, key, { text, model: completion.model, created_at: new Date().toISOString() });
    return makeResult({ text, model: completion.model, source: "api", ...usage, costUsd, latencyMs, attempts });
  } catch (error) {
    const friendly = friendlyError(error, attempts);
    if (!(error instanceof OpenAICallError)) {
      log(config, {
        ...base, ...zeroUsage, outcome: "error", source: "api",
        latency_ms: Math.round(performance.now() - started), attempts, error: friendly.message,
      });
    }
    throw friendly;
  }
}

/**
 * Streaming variant: yields text deltas as they arrive; the generator's return
 * value is the full result (with usage and cost). Retries only cover opening
 * the stream, never a stream that already produced text.
 */
export async function* chatStream(request: ChatRequest) {
  validateRequest(request);
  const config = assertOpenAIConfig();
  const params = buildParams(request, config);
  const started = performance.now();
  const base = { purpose: request.purpose, model: request.model, stream: true };
  const zeroUsage = { input_tokens: 0, cached_input_tokens: 0, output_tokens: 0, cost_usd: 0, price_known: true };

  if (config.mock) {
    const text = mockText(request);
    for (const word of text.split(/(?<= )/)) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      yield word;
    }
    const latencyMs = Math.round(performance.now() - started);
    log(config, { ...base, ...zeroUsage, outcome: "ok", source: "mock", latency_ms: latencyMs, attempts: 0 });
    return makeResult({
      text, model: request.model, source: "mock",
      inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, latencyMs, attempts: 0,
    });
  }

  const key = request.temperature === 0 ? cacheKey(params) : null;
  const cached = key ? readCache(config.cacheDir, key) : null;
  if (cached) {
    yield cached.text;
    const latencyMs = Math.round(performance.now() - started);
    log(config, { ...base, ...zeroUsage, outcome: "ok", source: "cache", latency_ms: latencyMs, attempts: 0 });
    return makeResult({
      text: cached.text, model: cached.model, source: "cache",
      inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, latencyMs, attempts: 0,
    });
  }

  let attempts = 0;
  let text = "";
  let model = request.model;
  let usage = { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 };
  try {
    assertBudget(config);
    const client = getClient(config);
    const stream = await withRetry(
      () => client.chat.completions.create({ ...params, stream: true, stream_options: { include_usage: true } }),
      (n) => (attempts = n),
    );
    for await (const chunk of stream) {
      model = chunk.model || model;
      const delta = chunk.choices[0]?.delta?.content;
      if (delta) {
        text += delta;
        yield delta;
      }
      if (chunk.usage) {
        usage = {
          inputTokens: chunk.usage.prompt_tokens,
          cachedInputTokens: chunk.usage.prompt_tokens_details?.cached_tokens ?? 0,
          outputTokens: chunk.usage.completion_tokens,
        };
      }
    }
  } catch (error) {
    const friendly = friendlyError(error, attempts);
    const { costUsd, priceKnown } = estimateCostUsd(model, usage);
    log(config, {
      ...base, model, outcome: "error", source: "api",
      input_tokens: usage.inputTokens, cached_input_tokens: usage.cachedInputTokens,
      output_tokens: usage.outputTokens, cost_usd: costUsd, price_known: priceKnown,
      latency_ms: Math.round(performance.now() - started), attempts, error: friendly.message,
    });
    throw friendly;
  }

  const latencyMs = Math.round(performance.now() - started);
  const { costUsd, priceKnown } = estimateCostUsd(model, usage);
  log(config, {
    ...base, model, outcome: "ok", source: "api",
    input_tokens: usage.inputTokens, cached_input_tokens: usage.cachedInputTokens,
    output_tokens: usage.outputTokens, cost_usd: costUsd, price_known: priceKnown, latency_ms: latencyMs, attempts,
  });
  if (key) writeCache(config.cacheDir, key, { text, model, created_at: new Date().toISOString() });
  return makeResult({ text, model, source: "api", ...usage, costUsd, latencyMs, attempts });
}
