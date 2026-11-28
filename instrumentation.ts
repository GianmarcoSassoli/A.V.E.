// Runs once when the Next.js server starts. Fail fast with a clear message if
// the OpenAI configuration is unusable, instead of failing on the first upload.
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    await import("./instrumentation-node");
  }
}
