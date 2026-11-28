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
- Patient replies: OpenAI via `POST /api/v1/respond` (`backend/ave_engine/conversation.py`, prompt `prompts/patient_conversation.md`). The browser sends the history each turn; the case sheet given to the model leaves out diagnosis and test results. The student speaks first, like a real consultation: the opening line is in the case sheet as `what_you_came_in_with`, and the patient says it in answer to the greeting. There is no start button: the D-ID connection opens in the background on the student's first action (talk button or focusing the text box), never on page load (each open page would hold a D-ID session); only speaking an answer waits for it. "End session" closes it.
- Avatar and voice: D-ID real-time agent via `@d-id/client-sdk` (WebRTC), used only to speak and animate the OpenAI reply (`speak()`, never `chat()`). Each case has its own agent (new case, new face), created by `backend/ave_engine/avatars.py` when a teacher approves the case and stored in git-ignored `backend/data/avatars.json`. A case without an avatar runs text-only. Built-in cases: `cd backend && .venv/bin/python -m ave_engine.avatars`.
- Emotion in the voice: each reply comes back as JSON `{text, emotion, intensity}`; `backend/ave_engine/emotion.py` turns it into a D-ID TTS provider for the case's voice, returned as `voice` by `/respond` and passed to `speak()`: Microsoft (style when the voice has it, plus rate and pitch) or ElevenLabs (lower `stability` the stronger the emotion). A case can be switched to an ElevenLabs voice with `python -m ave_engine.avatars --set-voice CASE elevenlabs VOICE_ID` (`--voices elevenlabs` lists them). If D-ID rejects a voice, the frontend speaks the line plainly with the agent's own voice.
- Temperament: the teacher picks one per uploaded case on the review page (calm, anxious, angry, sad, dismissive, or "as written"). `backend/ave_engine/temperaments.py` holds each preset: starting mood, intensity cap, how it sounds, what makes it worse and calms it (added to the case sheet), and its ElevenLabs voice and stability (set on save, unless a voice was set by hand with `--set-voice`). Keep it in sync with `pipeline/schema.py` and `frontend/lib/temperament.ts`.
- Speech-to-text: browser Web Speech API (`frontend/lib/stt.ts`, swappable `SttEngine` interface).
- Frontend config: `frontend/.env.local` holds `BACKEND_API_URL` and `NEXT_PUBLIC_BACKEND_API_URL`. A case's D-ID agent id and client key come from the backend with the case; a client key works for one agent and only from the allowed origins, so it is browser-safe. Never expose `DID_API_KEY` or `OPENAI_API_KEY`.
- Backend config: server secrets such as `OPENAI_API_KEY` and `DID_API_KEY` belong in `backend/.env` (loaded at startup) and must never be exposed to the browser. Without `OPENAI_API_KEY` the backend refuses to start, unless `OPENAI_MOCK=1`.
- Frontend: `cd frontend && npm install`; run with `npm run dev` (http://localhost:3000); check with `npm run build`.
- Backend: `cd backend && scripts/setup.sh` (uv, Python 3.12, Presidio, spaCy models); run with `.venv/bin/python run.py` (http://localhost:5001).
- Feedback coach: "End session" in `InterviewRoom.tsx` closes the D-ID session and shows the report in place of the interview (no page change). The browser posts the transcript to `POST /api/v1/feedback` (`backend/ave_engine/feedback.py`, prompt `prompts/feedback_coach.md`): the model only classifies, the scores are computed in code. Tests: `cd backend && .venv/bin/python -m unittest discover -s tests -t .` (mock mode, no API calls); `.venv/bin/python -m tests.feedback_live` checks the real model on the fixtures (2 paid calls, cached afterwards).
- The disclosure/consistency test set (MVP 9) still has to be built.
- Frontend routes: `/` lists patients (a patient with a finished session is "Completed" and opens its history), `/interview/[id]` runs the interview, `/history/[id]` lists past sessions with a patient and `/history/[id]/[sessionId]` shows one session's feedback report, `/progress` shows the student's progress (score over time, first vs latest attempt per area, most missed topics, by level, per patient; opened from the strip on `/`), `/admin` is the teacher area (`/admin/cases/[id]` reviews a case; `/review/[id]` redirects there). All data comes from the Flask REST API (`frontend/lib/backend.ts`, `frontend/lib/scenarios.ts`, `frontend/lib/sessions.ts`).
- Past sessions: `POST /api/v1/feedback` saves each finished session (transcript + report) in git-ignored `backend/data/sessions/` (`backend/ave_engine/sessions.py`); `GET /api/v1/sessions` and `/api/v1/sessions/<id>` read them. `GET /api/v1/progress` (`progress()` in `sessions.py`) adds them up for the progress strip on `/` (`frontend/components/ProgressStrip.tsx`): averages use each patient's latest session, and missed topics are counted by topic name only, never the fact itself. No login, so it is one shared history.
- Full case records live only in the backend: `backend/cases/cases.json` (built-in) and git-ignored `backend/data/cases/` (uploaded). The student endpoints (`/api/v1/cases`, `/api/v1/respond`, `/api/v1/feedback`) must never expose facts, answers, diagnoses, tests, or other hidden case data. The one exception is `/api/v1/feedback`, after the interview: covered facts may carry the patient's own words from the transcript, missed facts only their topic and a suggested question, never the clinical truth. `/api/v1/authoring/*` returns full uploaded cases for the teacher review; there is no login, so never link it from student pages.
- Every OpenAI call goes through `backend/ave_engine/llm` (budget guard, cache, retries, usage log, mock mode). Never import the `openai` SDK anywhere else. The client only accepts `AnonymizedText` (minted only by `backend/ave_engine/pipeline/local.py`, by `backend/ave_engine/conversation.py` for the case sheet and the student's questions (`CONVERSATION_MINT`), and by `backend/ave_engine/feedback.py` for the case facts and the finished transcript (`FEEDBACK_MINT`); each mint token has exactly one importer) and system prompts loaded from `backend/ave_engine/prompts/*.md`.
- Record → case pipeline: `backend/ave_engine/pipeline/run.py`. Steps 1–2 (extraction, Presidio anonymization) run locally; only `status: "approved"` uploaded cases are playable.
- Test the pipeline with `OPENAI_MOCK=1` first; `cd backend && .venv/bin/python -m ave_engine.llm.usage` shows what real calls cost.
- `frontend/app/api/talk/*` and `frontend/lib/did.ts` are the old rendered-MP4 path, unused by the page.
