// Standard-tier prices in USD per 1M tokens, from
// https://developers.openai.com/api/docs/pricing (checked 2026-11-28).
// Dated snapshots (e.g. gpt-6-luna-2026-...) match by longest prefix.

type Price = { input: number; cachedInput: number; output: number };

const PRICES: Record<string, Price> = {
  "gpt-6-luna": { input: 0.1, cachedInput: 0.01, output: 0.5 },
  "gpt-5.6-luna": { input: 0.2, cachedInput: 0.02, output: 1.2 },
  "gpt-6.1-terra": { input: 1.0, cachedInput: 0.05, output: 5.0 },
  "gpt-6.2-sol": { input: 2.0, cachedInput: 0.1, output: 10.0 },
  "gpt-6.2-astra": { input: 8.0, cachedInput: 0.4, output: 40.0 },
  "gpt-5.4-mini": { input: 0.75, cachedInput: 0.075, output: 4.5 },
  // Deprecated, kept so old logs still price correctly.
  "gpt-5-mini": { input: 0.25, cachedInput: 0.025, output: 2.0 },
  "gpt-5-nano": { input: 0.05, cachedInput: 0.005, output: 0.4 },
  "gpt-4.1-mini": { input: 0.4, cachedInput: 0.1, output: 1.6 },
  "gpt-4o-mini": { input: 0.15, cachedInput: 0.075, output: 0.6 },
};

// Unknown models are priced like the flagship so the budget guard errs on the safe side.
const FALLBACK: Price = PRICES["gpt-6.2-astra"];

export function priceFor(model: string): { price: Price; known: boolean } {
  const key = Object.keys(PRICES)
    .filter((name) => model === name || model.startsWith(`${name}-`))
    .sort((a, b) => b.length - a.length)[0];
  return key ? { price: PRICES[key], known: true } : { price: FALLBACK, known: false };
}

export function estimateCostUsd(
  model: string,
  usage: { inputTokens: number; cachedInputTokens: number; outputTokens: number },
): { costUsd: number; priceKnown: boolean } {
  const { price, known } = priceFor(model);
  const uncached = Math.max(0, usage.inputTokens - usage.cachedInputTokens);
  const costUsd =
    (uncached * price.input + usage.cachedInputTokens * price.cachedInput + usage.outputTokens * price.output) /
    1_000_000;
  return { costUsd, priceKnown: known };
}
