# A.V.E. backend

Flask REST service with four parts:

- **Case catalogue**: student-safe summaries of the built-in case and approved uploads, each with its D-ID avatar (agent id + client key) or none.
- **Record → case pipeline**: turns an uploaded clinical record into a practice case (anonymized locally, structured by OpenAI, approved by a teacher).
- **Patient engine** (`/respond`): OpenAI (`OPENAI_MODEL_FAST`) answers as the patient from the case sheet (`ave_engine/conversation.py`, prompt `prompts/patient_conversation.md`). The diagnosis and test results are never sent. The browser sends the conversation history each turn.
- **Feedback coach** (`/feedback`): after the interview, OpenAI (`OPENAI_MODEL_SMART`, temperature 0) classifies the transcript against the case facts (`ave_engine/feedback.py`, prompt `prompts/feedback_coach.md`); the scores are computed in code. The report never contains a fact's clinical truth.
- **Avatars** (`ave_engine/avatars.py`): approving a case creates its own D-ID agent (an unused stock face matching the patient's sex, a voice by sex and age) and a client key restricted to that agent. Saved in `data/avatars.json`. `.venv/bin/python -m ave_engine.avatars` creates missing ones (e.g. for the built-in case); `--list` and `--presenters` inspect.

## Setup

Needs [uv](https://docs.astral.sh/uv/) (`brew install uv`). The script creates `.venv` with Python 3.12 (spaCy has no wheels for newer versions), installs `requirements.txt` and the spaCy models `en_core_web_md` and `de_core_news_md` (~45 MB each):

```bash
cd backend
scripts/setup.sh
```

The large models are more accurate at spotting names (~1 GB). The anonymizer uses them automatically once installed:

```bash
cd backend
SPACY_SIZE=lg scripts/setup.sh
```

For scanned PDFs, also install OCR with German language data:

```bash
brew install tesseract tesseract-lang
```

### Configure `.env`

```bash
cd backend
cp .env.example .env
```

`backend/.env` is loaded at startup and is git-ignored. Real environment variables win over it.

| Variable | Default | Meaning |
| --- | --- | --- |
| `DID_API_KEY` | (empty: text-only interviews) | D-ID account API key used only by Flask to create agents |
| `DID_{YOUNG,MIDDLE,OLDER}_{FEMALE,MALE}_PRESENTER_ID` | (empty: automatic) | Optional presenter pinned per sex and age group (young < 40, middle 40–59, older 60+). Used only while no other case has it |
| `DID_DEFAULT_PRESENTER_ID` | (empty) | Optional presenter when no group-specific one is set or sex is unknown |
| `DID_FEMALE_VOICE_ID`, `DID_MALE_VOICE_ID`, `DID_DEFAULT_VOICE_ID` | Azure voices by sex and age | Optional voice overrides |
| `DID_ALLOWED_DOMAINS` | `FRONTEND_ORIGINS` | Browser origins included in each agent's client key |
| `OPENAI_API_KEY` | (required) | The server refuses to start without it unless `OPENAI_MOCK=1`. |
| `OPENAI_MODEL_SMART` | `gpt-6-luna` | Case pipeline (extraction + persona) |
| `OPENAI_MODEL_FAST` | `gpt-6-luna` | Live patient conversation (every interview reply) |
| `OPENAI_REASONING_EFFORT` | `none` | `none` is the cheapest setting and the only one where `gpt-6-luna` accepts `temperature: 0`. With any other value, temperature is not sent. Leave it empty for models without reasoning (e.g. `gpt-4o-mini`). |
| `OPENAI_MAX_SPEND_USD` | `2` | Budget guard: new calls are refused once the logged spend reaches this |
| `OPENAI_MOCK` | `0` | `1` = fake answers, no API calls, no key needed |
| `FRONTEND_ORIGINS` | `http://localhost:3000` | Browser origins allowed by CORS |

Why `gpt-6-luna`: it is the cheapest current model ($0.10 input / $0.01 cached input / $0.50 output per 1M tokens, [OpenAI pricing](https://developers.openai.com/api/docs/pricing), checked 2026-11-28). The older cheap models (`gpt-4o-mini`, `gpt-4.1-mini`, `gpt-5-mini`, `gpt-5-nano`) are deprecated. If extraction quality is not good enough, set `OPENAI_MODEL_SMART=gpt-6.1-terra` ($1 / $5). One case costs about $0.002 with `gpt-6-luna`.

## Run

```bash
cd backend
.venv/bin/python run.py
```

The API listens at `http://127.0.0.1:5001`.

## Record → practice case pipeline

```text
record (PDF/.txt, English or German)
  1. extract text (PyMuPDF; tesseract OCR only for pages without text)   local
  2. anonymize with Microsoft Presidio + spaCy                           local  → AnonymizedText
  3. structured extraction → facts (strict JSON schema, temperature 0)   OpenAI (OPENAI_MODEL_SMART)
  4. persona: personality, life story, speaking style                    OpenAI (OPENAI_MODEL_SMART)
  5. saved as pending in data/cases/ → teacher edits and picks a level
  6. approval creates the case's own D-ID agent (face + voice only) and client key
  7. the approved case appears in the student catalogue (text-only if the avatar failed)
```

- **Anonymization** replaces names, doctors, hospitals, addresses, phones, emails, ID numbers and dates of birth with placeholders (`[PERSON]`, `[HOSPITAL]`, …). All other dates move by one fixed, secret per-document offset, so intervals stay correct. Ages become 10-year bands, places below country level become `[PLACE]`, and specific professions become broad categories (e.g. "air traffic controller" → "transport worker"). Every replacement is listed in `data/cases/<id>.anonymization-report.json` without the original values. The uploaded file is deleted after the run.
- **Only anonymized text reaches OpenAI**: the client in `ave_engine/llm` accepts `AnonymizedText` only (minted by the local anonymizer, the live interview or the feedback coach, or derived from a model result), and system prompts can only be loaded from `ave_engine/prompts/*.md`.
- **No invented clinical facts**: every fact from the record has `source: "record"`. The persona step may only add non-clinical social details, which get `source: "generated"`.
- **Free regeneration**: anonymization is deterministic per file and both OpenAI calls use temperature 0, so running the same file again is answered from the disk cache (`.cache/openai/`).
- Pending cases are never playable. An approved case whose avatar could not be created runs as text chat; approving again retries.
- Agent IDs and domain-restricted client keys are stored in git-ignored `data/avatars.json`.

Run it from the app (**Upload clinical record** on the home page) or from the terminal:

```bash
cd backend
.venv/bin/python -m ave_engine.pipeline.cli samples/arztbrief-fiktiv.txt
```

`samples/` has two fictional records (German and English) full of fake personal data, for testing the anonymizer.

### OpenAI usage and costs

Every call (cache hits, mock calls and errors included) is one line in `logs/openai_usage.jsonl`: model, input/output tokens, estimated cost, latency in ms, attempts. Print the totals:

```bash
cd backend
.venv/bin/python -m ave_engine.llm.usage
```

### Mock mode

Set `OPENAI_MOCK=1` in `backend/.env`, or for one command:

```bash
cd backend
OPENAI_MOCK=1 .venv/bin/python -m ave_engine.pipeline.cli samples/discharge-letter-fictional.txt
```

The client returns placeholder answers that match the requested JSON schema, so the whole flow (upload → review → approve) runs without a key and at no cost. Extraction and anonymization still run locally for real.

## Endpoints

All under `/api/v1`.

| Method and path | What it does |
| --- | --- |
| `GET /health` | Health check |
| `GET /cases` | Student-visible cases with their avatar (or `null`). No facts, answers, diagnoses or test data. |
| `GET /cases/:scenario_id` | One student-visible case |
| `POST /respond` | `{"scenario_id", "message", "history", "interview_session_id"?}` → structured patient-engine reply, opaque session id and timing. Send the returned session id on later turns so disclosure state is preserved. |
| `POST /feedback` | `{"scenario_id", "turns": [{"role": "student"\|"patient", "text"}]}` (opening line included) → `{"data": report}`: total and area scores, facts covered (with the patient's words) and missed (topic + suggested question only), communication and structure ratings, strengths, tips with verified quotes, timing in `meta`. 400 if the student asked nothing. |
| `POST /authoring/avatars/<scenario_id>` | Create the case's D-ID agent if it has none |
| `POST /cases/uploads` | Multipart `file` (PDF/.txt, max 15 MB). Streams NDJSON: `{"type":"step","step":…}` then `{"type":"done","caseId":…}` or `{"type":"error","message":…}` |
| `GET /authoring/cases?status=pending` | Uploaded cases (id, title, status, level) |
| `GET /authoring/cases/:id` | Full uploaded case file, anonymization report and anonymized text, for the teacher |
| `PUT /authoring/cases/:id` | `{"markdown": "<editable case document>", "difficulty", "approve"}`: validate, save and publish. The older `content` JSON field remains supported. |

`/authoring/*` returns full case data and has no login (out of scope for the hackathon). Never link it from student pages.

## Code map

| Path | What it does |
| --- | --- |
| `ave_engine/api.py` | REST endpoints |
| `ave_engine/cases.py` | Student catalogue of published uploads; source-controlled seed cases can be enabled explicitly for tests |
| `ave_engine/conversation.py` | Live interview: one structured fast-model call per turn, difficulty policy and local terminology guard |
| `ave_engine/interview_state.py` | One-hour in-memory disclosure and emotion state for active interviews |
| `ave_engine/feedback.py` | Feedback coach: one classification call, deterministic scoring, quote checks |
| `ave_engine/avatars.py` | One D-ID agent per case (create, store, CLI) |
| `ave_engine/llm/` | The only OpenAI client: config, budget guard, cache, retries, usage log, prices, `AnonymizedText` |
| `ave_engine/pipeline/` | Record → case pipeline: anonymizer, schema, OpenAI steps, case store, CLI |
| `ave_engine/prompts/` | System prompts (pipeline, patient conversation, feedback coach) |
| `tests/` | Patient-engine state/terminology tests, feedback coach tests and fixtures, and the patient test set (`patient_eval.py`, paid, run by hand) |
| `scripts/setup.sh` | Creates `.venv` and installs everything |

## Tests

```bash
cd backend
.venv/bin/python -m unittest discover -s tests -t .
```

The suite forces `OPENAI_MOCK=1` and makes no API calls. The feedback scoring tests use hand-written model classifications stored with the fixtures in `tests/fixtures/feedback/`.

To check the real model on the same fixtures (one paid call per fixture, about $0.001 each with `gpt-6-luna`; re-runs come from the cache):

```bash
cd backend
.venv/bin/python -m tests.feedback_live
```

It passes when every "good" interview scores higher than every "poor" one.

Patient test set (MVP 9): asks the real patient engine the student questions in each case's `tests`
(`cases/cases.json`) and checks every reply in code: disclosure, withholding, no invented symptoms,
consistency between turn 2 and turn 12, lay language, persona contrast and, for breaking bad news,
the patient's reactions. It writes `../docs/patient-eval.md`. Replies are cached, so re-running an
unchanged engine is free; `--dry-run` lists the tests and the number of calls first.

```bash
.venv/bin/python -m tests.patient_eval --case chest-02 --dry-run
.venv/bin/python -m tests.patient_eval --case chest-02
```
