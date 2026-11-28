# A.V.E. backend

Flask REST service with four parts:

- **Case catalogue**: student-safe summaries of approved cases that have a ready D-ID agent.
- **Record → case pipeline**: turns an uploaded clinical record into a practice case (anonymized locally, structured by OpenAI, approved by a teacher).
- **D-ID provisioning**: approval classifies the reviewed age band as young (under 40), middle-aged (40–59), or older (60+), chooses a matching female/male presenter and voice, compiles the case and persona into agent instructions, then creates a domain-restricted browser client key.
- **Prototype patient engine** (`/respond`): retained for later backend-controlled conversations; current interviews use each D-ID agent's configured LLM.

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
| `DID_API_KEY` | (required to approve) | D-ID account API key used only by Flask to create and update agents |
| `DID_*_PRESENTER_ID` | bundled stock IDs | Young/middle/older female/male presenter pool selected from case demographics |
| `DID_FEMALE_VOICE_ID`, `DID_MALE_VOICE_ID` | Microsoft Jenny/Guy | Voice selected from the reviewed sex |
| `DID_DEFAULT_PRESENTER_ID`, `DID_DEFAULT_VOICE_ID` | public Amber/Jenny | Fallback when sex or age is unknown |
| `DID_ALLOWED_DOMAINS` | `http://localhost:3000` | Browser origins included in generated per-agent client keys |
| `OPENAI_API_KEY` | (required) | The server refuses to start without it unless `OPENAI_MOCK=1`. |
| `OPENAI_MODEL_SMART` | `gpt-6-luna` | Case pipeline (extraction + persona) |
| `OPENAI_MODEL_FAST` | `gpt-6-luna` | Reserved for the live patient conversation (not wired yet) |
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
  6. approval creates a D-ID agent with the generated patient prompt and client key
  7. only the approved case with a ready avatar appears in the student catalogue
```

- **Anonymization** replaces names, doctors, hospitals, addresses, phones, emails, ID numbers and dates of birth with placeholders (`[PERSON]`, `[HOSPITAL]`, …). All other dates move by one fixed, secret per-document offset, so intervals stay correct. Ages become 10-year bands, places below country level become `[PLACE]`, and specific professions become broad categories (e.g. "air traffic controller" → "transport worker"). Every replacement is listed in `data/cases/<id>.anonymization-report.json` without the original values. The uploaded file is deleted after the run.
- **Only anonymized text reaches OpenAI**: the client in `ave_engine/llm` accepts `AnonymizedText` only (minted by the local anonymizer or derived from a model result), and system prompts can only be loaded from `ave_engine/prompts/*.md`.
- **No invented clinical facts**: every fact from the record has `source: "record"`. The persona step may only add non-clinical social details, which get `source: "generated"`.
- **Free regeneration**: anonymization is deterministic per file and both OpenAI calls use temperature 0, so running the same file again is answered from the disk cache (`.cache/openai/`).
- Pending cases and cases whose D-ID provisioning failed are never playable.
- Agent IDs and domain-restricted client keys are stored in git-ignored `data/cases/<id>.avatar.json`.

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
| `GET /cases` | Student-visible cases with completed D-ID provisioning. No facts, answers, diagnoses or test data. |
| `GET /cases/:scenario_id` | One student-visible case |
| `GET /cases/:scenario_id/avatar` | The selected case's agent ID and domain-restricted browser client key |
| `POST /respond` | Legacy prototype patient engine |
| `POST /cases/uploads` | Multipart `file` (PDF/.txt, max 15 MB). Streams NDJSON progress. |
| `GET /authoring/cases?status=pending` | Uploaded cases awaiting review |
| `GET /authoring/cases/:id` | Full uploaded case and local anonymization artifacts |
| `PUT /authoring/cases/:id` | Validate/save; `approve: true` also creates or updates its D-ID agent |

`/authoring/*` returns full case data and has no login (out of scope for the hackathon). Never link it from student pages.

## Code map

| Path | What it does |
| --- | --- |
| `ave_engine/api.py` | REST endpoints |
| `ave_engine/did.py` | Patient prompt compiler and D-ID agent/client-key provisioning |
| `ave_engine/cases.py` | Catalogue of approved, provisioned cases |
| `ave_engine/engine.py` | Keyword-matching patient engine |
| `ave_engine/llm/` | The only OpenAI client: config, budget guard, cache, retries, usage log, prices, `AnonymizedText` |
| `ave_engine/pipeline/` | Record → case pipeline: anonymizer, schema, OpenAI steps, case store, CLI |
| `ave_engine/prompts/` | System prompts for the pipeline |
| `scripts/setup.sh` | Creates `.venv` and installs everything |
