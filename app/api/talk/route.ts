import { NextRequest, NextResponse } from "next/server";
import { createTalk } from "@/lib/did";
import { processTranscript } from "@/lib/process";

export async function POST(request: NextRequest) {
  let body: { text?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const text = typeof body.text === "string" ? body.text.trim() : "";
  if (!text) {
    return NextResponse.json({ error: "No text to speak." }, { status: 400 });
  }

  try {
    const spoken = await processTranscript(text);
    const { id } = await createTalk(spoken);
    return NextResponse.json({ id });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
