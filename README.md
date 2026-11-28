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
   └──► per-case D-ID agent ◄────────────────┘ agent + prompt provisioning
```

- **Patient list** (`/`): the frontend asks Flask for student-safe summaries (`GET /api/v1/cases`). Only approved cases with a ready D-ID agent appear.
- **Interview** (`/interview/[id]`): fetches that case's domain-restricted D-ID credentials from Flask, then connects to its generated agent. D-ID's LLM uses the case and persona instructions compiled by Flask.
- **Upload clinical record** (button on `/`): Flask anonymizes and structures the record. On `/review/[id]`, the teacher edits the JSON, chooses Easy/Medium/Hard, and approves. Approval automatically creates the D-ID agent, injects the patient prompt, and creates its browser client key.

## Quick start

Two terminals. Backend first (the frontend reads the patient list from it).

### 1. Backend

Needs [uv](https://docs.astral.sh/uv/) (`brew install uv`).

```bash
cd backend
scripts/setup.sh
cp .env.example .env
```

Put the server-side `DID_API_KEY` in `backend/.env`. The backend selects a young, middle-aged or older female/male stock presenter from the reviewed demographics; every mapping and voice can be overridden there. Set `DID_ALLOWED_DOMAINS` to the frontend origins that may use generated agents. Put your `OPENAI_API_KEY` there for real record extraction, or use `OPENAI_MOCK=1` while developing. Then:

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

The frontend environment contains only the Flask URLs. D-ID account credentials and generated agent credentials stay managed by Flask; do not put the D-ID account API key in the frontend.

Open [http://localhost:3000](http://localhost:3000). Chrome or Edge provides the best browser speech-recognition support.

Build check:

```bash
cd frontend
npm run build
```

## Current conversation flow

```text
teacher approves case
    → Flask compiles case + persona prompt
    → Flask creates D-ID agent and scoped client key

student selects case
    → frontend fetches that case's D-ID credentials from Flask
    → D-ID agent's configured LLM and persona
    → streamed D-ID avatar response
```

Complete case facts and D-ID account credentials stay server-side. The browser receives only a client key restricted to one agent and the configured frontend domains.
