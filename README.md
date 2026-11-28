# A.V.E. – Artificial Virtual Examinee

A virtual patient that medical students can talk to by voice to practise history-taking on demand. Built for the Avelios Medical challenge at HackaTUM 2026.

- [Challenge brief](docs/challenge.md)
- [MVP and backlog](docs/mvp-backlog.md)

## Project structure

```text
frontend/   Next.js user interface and D-ID avatar session
backend/    Flask REST API and patient engine
docs/       Challenge and product documentation
```

The frontend loads its case catalogue from the Flask REST API. Interview audio and text still go directly to the configured D-ID agent; the patient response endpoint is not connected to the interview yet.

## Frontend

Requires Node.js 20 or newer.

### Configure D-ID

Create `frontend/.env.local`:

```env
NEXT_PUBLIC_DID_AGENT_ID=agt_your_agent_id
NEXT_PUBLIC_DID_CLIENT_KEY=your_domain_restricted_client_key
```

The client key must be restricted to the agent and allowed browser origins. Never put a D-ID account API key or an OpenAI key in a `NEXT_PUBLIC_` variable.

### Install and run

```bash
cd frontend
npm ci
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). Chrome or Edge provides the best browser speech-recognition support.

Build check:

```bash
cd frontend
npm run build
```

## Backend

The backend requires Python 3.11 or newer. It currently provides a health endpoint and a deterministic placeholder response endpoint. It does not call an LLM or D-ID yet.

```bash
cd backend
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
python run.py
```

The API runs at [http://127.0.0.1:5001](http://127.0.0.1:5001).

See [backend/README.md](backend/README.md) for the endpoint contract.

## Current flow

```text
student microphone → browser/D-ID speech recognition → D-ID agent → streamed avatar
```

The intended next step is:

```text
student → frontend → Flask patient engine → D-ID voice/avatar
```

The complete case facts must remain server-side so students cannot inspect the browser bundle to reveal them.
