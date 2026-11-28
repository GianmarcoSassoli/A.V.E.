// Prints OpenAI usage totals from logs/openai_usage.jsonl.
// Usage: npm run usage
import fs from "node:fs";
import { loadOpenAIConfig } from "../lib/openai/config";
import { readUsage } from "../lib/openai/usage-log";

if (fs.existsSync(".env")) process.loadEnvFile(".env");
const config = loadOpenAIConfig();
const entries = readUsage(config.usageLogFile);

if (entries.length === 0) {
  console.log(`No OpenAI calls logged yet (${config.usageLogFile}).`);
  process.exit(0);
}

type Row = { calls: number; api: number; cache: number; mock: number; errors: number; input: number; output: number; cost: number; latency: number[] };
const empty = (): Row => ({ calls: 0, api: 0, cache: 0, mock: 0, errors: 0, input: 0, output: 0, cost: 0, latency: [] });
const byModel = new Map<string, Row>();
const total = empty();

for (const entry of entries) {
  for (const row of [total, byModel.get(entry.model) ?? byModel.set(entry.model, empty()).get(entry.model)!]) {
    row.calls++;
    row[entry.source]++;
    if (entry.outcome === "error") row.errors++;
    row.input += entry.input_tokens;
    row.output += entry.output_tokens;
    row.cost += entry.cost_usd;
    if (entry.source === "api" && entry.outcome === "ok") row.latency.push(entry.latency_ms);
  }
}

const avg = (values: number[]) => (values.length ? Math.round(values.reduce((a, b) => a + b, 0) / values.length) : 0);
const table = [...byModel.entries(), ["TOTAL", total] as const].map(([model, row]) => ({
  model,
  calls: row.calls,
  "api/cache/mock": `${row.api}/${row.cache}/${row.mock}`,
  errors: row.errors,
  "input tok": row.input,
  "output tok": row.output,
  "cost $": row.cost.toFixed(6),
  "avg api ms": avg(row.latency),
}));

console.log(`OpenAI usage from ${config.usageLogFile} (${entries[0].ts} → ${entries.at(-1)!.ts})`);
console.table(table);
const unknown = entries.filter((entry) => !entry.price_known).length;
if (unknown) console.log(`${unknown} call(s) used a model without a known price; priced at the flagship rate.`);
console.log(
  `Budget: $${total.cost.toFixed(6)} of $${config.maxSpendUsd} spent (${((total.cost / (config.maxSpendUsd || 1)) * 100).toFixed(1)}%).`,
);
