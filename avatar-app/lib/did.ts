// Server-side D-ID client. Runs only in API routes so the key never reaches
// the browser. Docs: https://docs.d-id.com/reference/talks

const DID_API_BASE = "https://api.d-id.com";

// A public sample face image that the D-ID API can download. The older
// DefaultPresenters URLs are no longer publicly fetchable and cause a 400.
// Override with DID_SOURCE_URL in .env.local to use your own avatar.
const DEFAULT_SOURCE_URL =
  "https://d-id-public-bucket.s3.us-west-2.amazonaws.com/alice.jpg";

export interface DidTalkResult {
  id: string;
}

function authHeader(): string {
  const key = process.env.DID_API_KEY;
  if (!key) {
    throw new Error("DID_API_KEY is not set. Copy .env.local.example to .env.local and add your key.");
  }
  // D-ID accepts "Basic <key>" where the key is the base64 "email:password"
  // string shown in the dashboard. If your key is already a full token, it may
  // be prefixed with "Bearer "; set DID_API_KEY accordingly.
  return key.startsWith("Bearer ") ? key : `Basic ${key}`;
}

function sourceUrl(): string {
  return process.env.DID_SOURCE_URL || DEFAULT_SOURCE_URL;
}

/** Create a talk: the avatar speaks the given text with a synthesized voice. */
export async function createTalk(text: string): Promise<DidTalkResult> {
  const response = await fetch(`${DID_API_BASE}/talks`, {
    method: "POST",
    headers: {
      Authorization: authHeader(),
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      source_url: sourceUrl(),
      script: {
        type: "text",
        input: text,
        provider: {
          type: "microsoft",
          voice_id: "en-US-JennyNeural",
        },
      },
    }),
  });

  if (!response.ok) {
    const detail = await response.text();
    throw new Error(`D-ID create talk failed (${response.status}): ${detail}`);
  }

  const data = (await response.json()) as { id: string };
  return { id: data.id };
}

export interface DidTalkStatus {
  status: "created" | "started" | "done" | "error" | "rejected";
  resultUrl?: string;
  error?: string;
}

/** Poll a talk by id. When status is "done", resultUrl is the video to play. */
export async function getTalk(id: string): Promise<DidTalkStatus> {
  const response = await fetch(`${DID_API_BASE}/talks/${encodeURIComponent(id)}`, {
    headers: { Authorization: authHeader() },
  });

  if (!response.ok) {
    const detail = await response.text();
    throw new Error(`D-ID get talk failed (${response.status}): ${detail}`);
  }

  const data = (await response.json()) as {
    status: DidTalkStatus["status"];
    result_url?: string;
    error?: unknown;
  };

  return {
    status: data.status,
    resultUrl: data.result_url,
    error: data.error ? JSON.stringify(data.error) : undefined,
  };
}
