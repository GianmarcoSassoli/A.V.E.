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
- Avatar and voice: D-ID real-time agent via `@d-id/client-sdk` (WebRTC). The agent's LLM and persona are currently set in D-ID Studio.
- Speech-to-text: browser Web Speech API (`frontend/lib/stt.ts`, swappable `SttEngine` interface).
- Frontend config: `NEXT_PUBLIC_DID_AGENT_ID` and `NEXT_PUBLIC_DID_CLIENT_KEY` in `frontend/.env.local`. Only D-ID client keys may use the `NEXT_PUBLIC_` prefix.
- Backend config: server secrets such as `OPENAI_API_KEY` and `DID_API_KEY` belong in `backend/.env` and must never be exposed to the browser.
- Frontend: `cd frontend && npm install`; run with `npm run dev` (http://localhost:3000); check with `npm run build`.
- Backend: `cd backend && python3 -m venv .venv`; install with `python -m pip install -r requirements.txt`; run with `python run.py` (http://localhost:5001).
- The disclosure/consistency test set (MVP 9) still has to be built.
- Frontend routes: `/` lists patients and `/interview/[id]` runs the interview. Both load student-safe scenario data from the Flask REST API through `frontend/lib/scenarios.ts`.
- Full case records live only in `backend/cases/cases.json`. The Flask case endpoints must never expose facts, answers, diagnoses, tests, or other hidden case data to the browser.
- `frontend/app/api/talk/*` and `frontend/lib/did.ts` are the old rendered-MP4 path, unused by the page.
