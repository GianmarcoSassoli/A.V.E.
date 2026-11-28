# A.V.E. backend

Small Flask REST service for the patient engine. The current engine uses simple topic matching to select prepared answers from one cough case; it does not call an LLM or D-ID.

## Setup

Requires Python 3.11 or newer.

```bash
cd backend
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
```

Optional configuration:

```bash
cp .env.example .env
```

The service reads environment variables from the shell. It does not load `.env` automatically yet.

## Run

```bash
python run.py
```

The API listens at `http://127.0.0.1:5001` by default.

## Endpoints

### Health check

```http
GET /api/v1/health
```

### List student-visible cases

```http
GET /api/v1/cases
```

### Get one student-visible case

```http
GET /api/v1/cases/:scenario_id
```

These endpoints deliberately omit clinical facts, answers, diagnoses, and test data. Full records remain in `backend/cases/cases.json` for the patient engine.

### Generate a prepared patient response

```http
POST /api/v1/respond
Content-Type: application/json

{
  "scenario_id": "cough-01-anxious-easy",
  "message": "When did the cough start?"
}
```

The response is selected from the case persona's prepared answers. This first version has no conversation memory or LLM reasoning.
