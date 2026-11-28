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
browser ──► frontend (Next.js, :3000) ──► backend (Flask, :5001) ──► OpenAI (anonymized case creation)
   │                                         │
   └──► D-ID agent of this case (face + voice)  └──► local Presidio anonymizer, backend/data/cases, D-ID API (creates agents)
```

- **Student patient list** (`/`): the frontend asks Flask for student-safe summaries (`GET /api/v1/cases`). A fresh installation starts empty; teacher-published uploads appear here.
- **Teacher admin** (`/admin`): upload PDF or text clinical records, see pending and published cases, and open a case for review. There is no authentication in the current demo.
- **Interview** (`/interview/[id]`): every question goes to Flask (`POST /api/v1/respond`), where OpenAI answers as the patient from the case sheet. The case's own D-ID agent then speaks and animates that answer. Each case has its own face: the backend creates a D-ID agent when a teacher publishes a case. A case without one runs as text chat.
- **Case review** (`/admin/cases/[id]`): the teacher edits the case as Markdown, picks a level (Easy/Medium/Hard), and publishes. Publishing creates the case's D-ID avatar when needed. The original `/review/[id]` route redirects here for compatibility.

## Quick start

Two terminals. Backend first (the frontend reads the patient list from it).

### 1. Backend

Needs [uv](https://docs.astral.sh/uv/) (`brew install uv`).

```bash
cd backend
scripts/setup.sh
cp .env.example .env
```

Put the server-side `DID_API_KEY` in `backend/.env`. Each approved case gets its own unused stock presenter matching the patient's sex; you can pin presenters per sex and age group and override voices there. Put your `OPENAI_API_KEY` there for the patient replies and record extraction, or use `OPENAI_MOCK=1` while developing. Then:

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
teacher approves case
    → Flask creates the case's D-ID agent (face + voice) and a scoped client key

student asks a question (typed, or by microphone via browser speech recognition)
    → Flask loads the interview's in-memory disclosure state
    → one fast OpenAI call chooses hint/partial/full disclosure and writes a natural patient reply
    → Flask records the disclosed fact levels and replaces blocked medical terminology locally
    → browser calls the D-ID agent's speak() with that reply
    → streamed D-ID avatar video and voice
```

Complete case facts and D-ID account credentials stay server-side. Uploaded, compiled patient cases are stored in `backend/data/cases/<case-id>.json`. Active interview disclosure state is held in backend memory for one hour and is addressed by an opaque session ID; it is intentionally lost when the single-process demo server restarts. The browser receives only a client key restricted to one agent and the configured frontend domains.
