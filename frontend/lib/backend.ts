// Flask API addresses. Server components use BACKEND_API_URL; browser code
// (upload, review save) uses NEXT_PUBLIC_BACKEND_API_URL and relies on Flask's CORS.
const DEFAULT_URL = "http://127.0.0.1:5001";

export const SERVER_BACKEND_URL = (process.env.BACKEND_API_URL ?? DEFAULT_URL).replace(/\/$/, "");
export const PUBLIC_BACKEND_URL = (process.env.NEXT_PUBLIC_BACKEND_API_URL ?? DEFAULT_URL).replace(/\/$/, "");

export class BackendUnavailableError extends Error {
  constructor(url: string, cause?: unknown) {
    super(`The A.V.E. backend is not reachable at ${url}. Start it with: cd backend && .venv/bin/python run.py`);
    this.name = "BackendUnavailableError";
    this.cause = cause;
  }
}

/** Server-side GET against the Flask API. Returns null on 404. */
export async function backendGet<T>(path: string): Promise<T | null> {
  const url = `${SERVER_BACKEND_URL}/api/v1${path}`;
  let response: Response;
  try {
    response = await fetch(url, { cache: "no-store" });
  } catch (error) {
    throw new BackendUnavailableError(SERVER_BACKEND_URL, error);
  }
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Backend request failed (${response.status}): ${path}`);
  return ((await response.json()) as { data: T }).data;
}
