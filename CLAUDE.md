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
- Monorepo layout: the Next.js app is in `frontend/`; the Flask patient-engine API is in `backend/`.
- Frontend: Next.js 16 (App Router) + React 19 + TypeScript.
- Avatar and voice: D-ID real-time agents via `@d-id/client-sdk` (WebRTC). Flask automatically creates or updates one agent per approved case, with instructions compiled from the reviewed case and persona.
- Speech-to-text: browser Web Speech API (`frontend/lib/stt.ts`, swappable `SttEngine` interface).
- Frontend config: `frontend/.env.local` holds `BACKEND_API_URL` and `NEXT_PUBLIC_BACKEND_API_URL`. D-ID account credentials must never be stored in the frontend.
- Backend config: `OPENAI_API_KEY` and `DID_API_KEY` belong in `backend/.env` (loaded at startup). D-ID presenter, voice and allowed client-key domains are configured there. Without `OPENAI_API_KEY` the backend refuses to start unless `OPENAI_MOCK=1`.
- Frontend: `cd frontend && npm install`; run with `npm run dev` (http://localhost:3000); check with `npm run build`.
- Backend: `cd backend && scripts/setup.sh` (uv, Python 3.12, Presidio, spaCy models); run with `.venv/bin/python run.py` (http://localhost:5001).
- The disclosure/consistency test set (MVP 9) still has to be built.
- Frontend routes: `/` lists patients, `/interview/[id]` runs the interview, `/review/[id]` is the teacher review of an uploaded case. All data comes from the Flask REST API (`frontend/lib/backend.ts`, `frontend/lib/scenarios.ts`).
- Full case records live only in the backend: `backend/cases/cases.json` (built-in) and git-ignored `backend/data/cases/` (uploaded). The student endpoints (`/api/v1/cases`) must never expose facts, answers, diagnoses, tests, or other hidden case data. `/api/v1/authoring/*` returns full uploaded cases for the teacher review; there is no login, so never link it from student pages.
- Every OpenAI call goes through `backend/ave_engine/llm` (budget guard, cache, retries, usage log, mock mode). Never import the `openai` SDK anywhere else. The client only accepts `AnonymizedText` (minted only by `backend/ave_engine/pipeline/local.py`) and system prompts loaded from `backend/ave_engine/prompts/*.md`.
- Record → case pipeline: `backend/ave_engine/pipeline/run.py`. Steps 1–2 (extraction, Presidio anonymization) run locally; approving a reviewed case provisions or updates its D-ID agent. Only approved cases with a `ready` avatar sidecar are playable.
- D-ID provisioning: `backend/ave_engine/did.py`. It classifies the reviewed age band as young (<40), middle (40–59), or older (60+), selects a configured female/male presenter and voice, compiles the facts/persona/difficulty into agent instructions, creates a scoped client key, and stores identifiers in git-ignored `backend/data/cases/*.avatar.json`. Never call provisioning in loops or at server startup.
- Test the pipeline with `OPENAI_MOCK=1` first; `cd backend && .venv/bin/python -m ave_engine.llm.usage` shows what real calls cost.
- `frontend/app/api/talk/*` and `frontend/lib/did.ts` are the old rendered-MP4 path, unused by the page.
