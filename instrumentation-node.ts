// Node-only startup check, loaded by instrumentation.ts.
import { assertOpenAIConfig } from "./lib/openai/config";

try {
  const config = assertOpenAIConfig();
  console.log(
    `[openai] ${config.mock ? "MOCK mode (no API calls)" : "live"} · smart=${config.modelSmart} ` +
      `· fast=${config.modelFast} · budget=$${config.maxSpendUsd}`,
  );
} catch (error) {
  console.error(`\n✖ Startup aborted: ${error instanceof Error ? error.message : error}\n`);
  process.exit(1);
}
