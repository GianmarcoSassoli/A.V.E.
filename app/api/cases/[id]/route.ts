// PUT the teacher's edited case. Body: { content: string (JSON), difficulty, approve }.
// Saving keeps the case pending; approving makes it playable. No OpenAI call.
import { CaseContentSchema, DIFFICULTIES, formatIssues } from "@/lib/pipeline/case-schema";
import { getCase, saveCase } from "@/lib/pipeline/case-store";

export const runtime = "nodejs";

type Body = { content?: unknown; difficulty?: unknown; approve?: unknown };

export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const existing = getCase(id);
  if (!existing) return Response.json({ errors: ["Case not found."] }, { status: 404 });

  const body = (await request.json().catch(() => ({}))) as Body;
  if (typeof body.content !== "string") return Response.json({ errors: ["Missing case JSON."] }, { status: 400 });

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(body.content);
  } catch (error) {
    return Response.json({ errors: [`Invalid JSON: ${(error as Error).message}`] }, { status: 400 });
  }
  const content = CaseContentSchema.safeParse(parsedJson);
  if (!content.success) return Response.json({ errors: formatIssues(content.error) }, { status: 400 });

  const difficulty = DIFFICULTIES.find((level) => level === body.difficulty) ?? null;
  const approve = body.approve === true;
  if (approve && !difficulty) {
    return Response.json({ errors: ["Choose a difficulty level before approving."] }, { status: 400 });
  }

  saveCase({
    ...existing,
    case: content.data,
    difficulty,
    status: approve ? "approved" : existing.status,
    approved_at: approve ? new Date().toISOString() : existing.approved_at,
  });
  return Response.json({ ok: true, status: approve ? "approved" : existing.status });
}
