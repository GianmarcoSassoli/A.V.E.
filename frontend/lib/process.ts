// Processing seam.
//
// This is where the transcript gets transformed before the avatar speaks it.
// For the MVP it is identity ("repeat what I said"). Later, replace the body
// with an LLM call, a command router, a translation step, etc. The rest of the
// app does not need to change.

export async function processTranscript(text: string): Promise<string> {
  return text;
}
