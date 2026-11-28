# A.V.E. – Artificial Virtual Examinee

A virtual patient that medical students can talk to by voice to practise history-taking on demand. Built for the Avelios Medical challenge at HackaTUM 2026.

- [Challenge brief](docs/challenge.md)
- [MVP and backlog](docs/mvp-backlog.md)

## Project structure

```text
frontend/   Next.js UI: patient list, interview with the D-ID avatar, teacher review
backend/    Flask REST API: case catalogue, record → case pipeline, OpenAI client, patient engine
docs/       Challenge and product documentation
```

```text
browser ──► frontend (Next.js, :3000) ──► backend (Flask, :5001) ──► OpenAI (only anonymized text)
   │                                         │
   └──► D-ID agent of this case (face + voice)  └──► local Presidio anonymizer, backend/data/cases, D-ID API (creates agents)
```

- **Patient list** (`/`): the frontend asks Flask for student-safe summaries (`GET /api/v1/cases`): the built-in case plus uploaded cases a teacher approved.
- **Interview** (`/interview/[id]`): every question goes to Flask (`POST /api/v1/respond`), where OpenAI answers as the patient from the case sheet. The case's own D-ID agent then speaks and animates that answer. Each case has its own face: the backend creates a D-ID agent when a teacher approves a case. A case without one runs as text chat.
- **Upload clinical record** (button on `/`): the browser posts the file to Flask, which runs the pipeline and streams progress back. When it finishes, `/review/[id]` opens: the teacher edits the case JSON, picks a level (Easy/Medium/Hard) and approves. Approved cases appear in the list with an **Uploaded** badge.

## Quick start

Two terminals. Backend first (the frontend reads the patient list from it).

### 1. Backend

Needs [uv](https://docs.astral.sh/uv/) (`brew install uv`).

```bash
cd backend
scripts/setup.sh
cp .env.example .env
```

Put your `OPENAI_API_KEY` in `backend/.env` (or set `OPENAI_MOCK=1` to run without OpenAI). Then:

```bash
cd backend
.venv/bin/python run.py
```

The API runs at [http://127.0.0.1:5001](http://127.0.0.1:5001). Without a key (and without mock mode) it refuses to start and says why. Details on the pipeline, costs and mock mode: [backend/README.md](backend/README.md).

### 2. Frontend

Requires Node.js 20 or newer.

```bash
cd frontend
cp .env.example .env.local
npm ci
npm run dev
```

There are no D-ID values in `frontend/.env.local`: put `DID_API_KEY` in `backend/.env` and the backend creates one agent per case, with a client key restricted to that agent and to `FRONTEND_ORIGINS`. For the built-in case, run `cd backend && .venv/bin/python -m ave_engine.avatars` once. Never put a D-ID account API key or an OpenAI key in a `NEXT_PUBLIC_` variable.

Open [http://localhost:3000](http://localhost:3000). Chrome or Edge provides the best browser speech-recognition support.

Build check:

```bash
cd frontend
npm run build
```

## Current conversation flow

```text
student text or browser speech recognition
    → D-ID agent's configured LLM and persona
    → streamed D-ID avatar response
```

The Flask `/api/v1/respond` engine (keyword matching on the built-in cough case) and `OPENAI_MODEL_FAST` are there for the later case-driven patient. Complete case facts stay server-side so students cannot read them from the browser bundle.
