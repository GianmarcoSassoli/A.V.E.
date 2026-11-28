# A.V.E. – Artificial Virtual Examinee

HackaTUM 2026, Avelios challenge. A virtual patient that medical students talk to by voice to practise history-taking. The jury judges how real the conversation feels, not how polished the app looks.

Read these before planning or building anything:
- @docs/challenge.md: the official challenge brief, requirements and judging criteria
- @docs/mvp-backlog.md: our MVP (with done criteria), backlog and out-of-scope list

## Priorities
- Work on MVP items first. Do not start a backlog item until the MVP works end to end.
- Never build anything listed under "Out of scope" unless the team explicitly asks.
- When a choice trades realism of the conversation against visuals or polish, pick the conversation.

## Patient behaviour rules (apply to every case and prompt)
- The patient speaks English, in lay language. Never clinical terms ("my chest feels tight", not "angina").
- Facts are fixed in the case file. The patient never invents symptoms and never contradicts the case.
- Selective disclosure: a fact comes out fully only when the student asks for it; otherwise the patient stays vague, as the case defines.
- Personality is shown through how the patient talks, never stated ("I'm an anxious person").
- The patient is not an assistant: it does not explain, summarise, or help the student.

## Engineering rules
- Measure end-to-end latency of every conversation turn from the first prototype on, and keep it visible.
- The OpenAI API key is capped: test cheaply, cache where possible, never run large loops against paid APIs without asking.
- Keep a text-chat fallback working alongside voice.
- Every change to the patient engine must keep the disclosure and consistency test set passing.
- Never commit secrets. API keys go in `.env`, which is git-ignored.

## Tech stack
- Next.js 16 (App Router) + React 19 + TypeScript, at the repo root (no subfolder).
- Avatar and voice: D-ID real-time agent via `@d-id/client-sdk` (WebRTC). The agent's LLM and persona are currently set in D-ID Studio.
- Speech-to-text: browser Web Speech API (`lib/stt.ts`, swappable `SttEngine` interface).
- Config: `NEXT_PUBLIC_DID_AGENT_ID` and `NEXT_PUBLIC_DID_CLIENT_KEY` in `.env.local`; `OPENAI_API_KEY` in `.env`. Only D-ID client keys may use the `NEXT_PUBLIC_` prefix.
- Install: `npm install`. Run: `npm run dev` (http://localhost:3000). Check: `npm run build`.
- Tests: none yet; the disclosure/consistency test set (MVP 9) still has to be built.
- Routes: `/` lists the patients (`app/page.tsx`); `/interview/[id]` is the interview (`components/InterviewRoom.tsx`). The patient list comes from `lib/scenarios.ts` (server-only, reads `cases/cases.json`); never import it into a client component, or the case facts end up in the browser bundle. Client code imports labels from `lib/difficulty.ts` instead.
- Every OpenAI call goes through `lib/openai/client.ts` (budget guard, cache, retries, usage log, mock mode). Never import the `openai` SDK anywhere else. The client only accepts `AnonymizedText` (minted only by `lib/pipeline/local-anonymizer.ts`) and `systemPrompt` constants.
- Record → case pipeline: `lib/pipeline/run.ts`. Steps 1–2 run locally in `anonymizer/local_pipeline.py` (Presidio, `.venv` from `npm run setup:anonymizer`). Uploaded cases live in git-ignored `data/cases/`; only `status: "approved"` cases are playable.
- Test the pipeline with `OPENAI_MOCK=1` first; `npm run usage` shows what real calls cost.
- `app/api/talk/*` and `lib/did.ts` are the old rendered-MP4 path, unused by the page.
