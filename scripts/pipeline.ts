// Runs the record → case pipeline from the terminal.
// Usage: npm run pipeline -- path/to/record.pdf
import fs from "node:fs";
import { assertOpenAIConfig } from "../lib/openai/config";
import { STEP_LABELS, runPipeline } from "../lib/pipeline/run";

if (fs.existsSync(".env")) process.loadEnvFile(".env");

const input = process.argv[2];
if (!input || !fs.existsSync(input)) {
  console.error("Usage: npm run pipeline -- path/to/record.(pdf|txt)");
  process.exit(1);
}

async function main() {
  const config = assertOpenAIConfig();
  console.log(`OpenAI: ${config.mock ? "MOCK" : "live"}, model ${config.modelSmart}`);
  const started = performance.now();
  const result = await runPipeline(input, (step) => console.log(STEP_LABELS[step]));
  console.log(
    `\nDone in ${Math.round(performance.now() - started)} ms: case ${result.caseId} (${result.language}, ` +
      `${result.replacements} replacements). Review it at http://localhost:3000/review/${result.caseId}`,
  );
}

main().catch((error) => {
  console.error(`\n✖ ${error instanceof Error ? error.message : error}`);
  process.exit(1);
});
