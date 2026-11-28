# A.V.E. – Artificial Virtual Examinee

A virtual patient that medical students can talk to by voice, to practise history-taking on demand. Built at HackaTUM 2026 for the Avelios Medical challenge.

- [Challenge brief](docs/challenge.md)
- [MVP & backlog (with current status)](docs/mvp-backlog.md)

## What runs today

A Next.js web app with a real-time talking avatar from [D-ID](https://www.d-id.com). The avatar connects over WebRTC and streams its answer instead of waiting for a rendered video.

```text
student microphone → speech-to-text → D-ID agent (its own LLM + persona) → streamed avatar video + voice
```

- **Expressive (V4) agent:** the D-ID SDK takes microphone audio directly.
- **Talks/Clips agent:** the browser transcribes the microphone (Web Speech API, Chrome/Edge), then sends the text with `agent.chat()`.
- **Text fallback:** typed messages go to the same live session.

The patient's persona and LLM are currently configured inside D-ID Studio, not in this repo.

## Setup

Requires Node 20+.

### 1. D-ID agent

1. In [D-ID Studio](https://studio.d-id.com), create and publish an agent. Copy its ID (starts with `agt_`).
2. Create a client key for that agent and add these origins to its allowed domains:
   - `http://localhost:3000`
   - the production origin, if any
3. Put the values in `.env.local` at the repo root (git-ignored):

   ```env
   NEXT_PUBLIC_DID_AGENT_ID=agt_your_agent_id
   NEXT_PUBLIC_DID_CLIENT_KEY=your_domain_restricted_client_key
   ```

The `NEXT_PUBLIC_` prefix exposes these values to the browser on purpose: D-ID client keys are meant for frontend use and are restricted by agent and origin. Never put an account API key or `OPENAI_API_KEY` in a `NEXT_PUBLIC_` variable.

`DID_API_KEY` (and optional `DID_SOURCE_URL`) are only used by the older rendered-MP4 routes, which the page no longer calls.

### 2. Run

```bash
npm install
```

```bash
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). Restart the dev server after changing `.env.local`.

1. Click **Connect avatar**.
2. Allow microphone access.
3. Click **Talk to agent**, speak, then **Stop listening**. Or type a message and click **Send**.

### Build check

```bash
npm run build
```

There are no automated tests yet (the disclosure/consistency test set is MVP item 9).

## Clinical record → practice case

A teacher uploads a clinical record (PDF or `.txt`, English or German) with **Upload clinical record** on the home page. The pipeline turns it into a case file, the teacher reviews and approves it, and the new patient appears in the list with an **Uploaded** badge.

```text
record (PDF/.txt)
  1. extract text (PyMuPDF, tesseract OCR only for pages without text)   local
  2. anonymize with Microsoft Presidio + spaCy (en/de)                   local  → AnonymizedText
  3. structured extraction → facts (JSON schema, temperature 0)          OpenAI (OPENAI_MODEL_SMART)
  4. persona: personality, life story, speaking style                    OpenAI (OPENAI_MODEL_SMART)
  5. saved as pending in data/cases/ → teacher edits, picks level, approves
```

- **Anonymization (step 2)** replaces names, doctors, hospitals, addresses, phones, emails, ID numbers and dates of birth with placeholders (`[PERSON]`, `[HOSPITAL]`, …). All other dates move by one fixed, secret per-document offset, so intervals stay correct. Ages become 10-year bands, places below country level become `[PLACE]`, and specific professions become broad categories (e.g. "air traffic controller" → "transport worker"). Every replacement is listed in `data/cases/<id>.anonymization-report.json` without the original values. The original upload is deleted after the run.
- Only `AnonymizedText` can be sent to OpenAI: the client rejects plain strings, and system prompts must be constants.
- Steps 3–4 never invent clinical facts. Every fact has `source: "record"`; invented persona details have `source: "generated"`.
- Pending cases never appear among the playable patients. The review page is at `/review/<id>`, also linked from the home page under "Awaiting teacher review".
- Uploaded cases, reports and the anonymized text live in `data/`, which is git-ignored.

### 1. Set up `.env`

```bash
cp .env.example .env
```

| Variable | Default | Meaning |
| --- | --- | --- |
| `OPENAI_API_KEY` | (required) | Server-side key. The app refuses to start without it unless `OPENAI_MOCK=1`. |
| `OPENAI_MODEL_SMART` | `gpt-6-luna` | Case pipeline (steps 3–4) |
| `OPENAI_MODEL_FAST` | `gpt-6-luna` | Reserved for the live patient conversation (not wired yet) |
| `OPENAI_REASONING_EFFORT` | `none` | `none` is the cheapest setting and the only one where `gpt-6-luna` accepts `temperature: 0`. With any other value, temperature is not sent. Leave it empty for models without reasoning (e.g. `gpt-4o-mini`). |
| `OPENAI_MAX_SPEND_USD` | `2` | Budget guard: new calls are refused once the logged spend reaches this |
| `OPENAI_MOCK` | `0` | `1` = fake answers, no API calls, no key needed |

Why `gpt-6-luna`: the current cheapest model ($0.10 input / $0.01 cached input / $0.50 output per 1M tokens, [OpenAI pricing](https://developers.openai.com/api/docs/pricing), checked 2026-11-28). The older cheap models (`gpt-4o-mini`, `gpt-4.1-mini`, `gpt-5-mini`, `gpt-5-nano`) are deprecated. If extraction quality is not good enough, set `OPENAI_MODEL_SMART=gpt-6.1-terra` ($1 / $5). A case costs well under one cent with `gpt-6-luna`.

### 2. Install the local anonymizer (once)

Needs [uv](https://docs.astral.sh/uv/) (`brew install uv`). It creates `.venv` with Python 3.12, Presidio, PyMuPDF and the medium spaCy models `en_core_web_md` and `de_core_news_md` (~45 MB each):

```bash
npm run setup:anonymizer
```

The large models are more accurate at spotting names (~1 GB in total). The anonymizer uses them automatically once installed:

```bash
SPACY_SIZE=lg npm run setup:anonymizer
```

For scanned PDFs, also install OCR with German language data:

```bash
brew install tesseract tesseract-lang
```

### 3. Run the pipeline

From the app: `npm run dev`, open the home page, click **Upload clinical record**. Progress is shown step by step, and the review page opens at the end.

From the terminal (same pipeline, prints the review link):

```bash
npm run pipeline -- samples/arztbrief-fiktiv.txt
```

`samples/` has two fictional records (German and English) full of fake personal data, for testing the anonymizer.

Regenerating the same file costs nothing: anonymization is deterministic per file, and both OpenAI calls use temperature 0, so their answers come from the disk cache in `.cache/openai/`.

### 4. See the OpenAI usage

Every call (including cache hits, mock calls and errors) is one line in `logs/openai_usage.jsonl`: model, input/output tokens, estimated cost, latency in ms, attempts. Print the totals:

```bash
npm run usage
```

### 5. Mock mode

Set `OPENAI_MOCK=1` in `.env` (or for one command: `OPENAI_MOCK=1 npm run pipeline -- samples/discharge-letter-fictional.txt`). The client returns placeholder answers that match the requested JSON schema, so the whole flow (upload → review → approve) runs without a key and without cost. Extraction and anonymization still run locally for real.

## Code map

| Path | What it does |
| --- | --- |
| `app/page.tsx` | Patient list (built-in + approved uploads), upload button, cases awaiting review |
| `app/interview/[id]/page.tsx`, `components/InterviewRoom.tsx` | The interview: `@d-id/client-sdk`, the WebRTC stream, microphone, messages and connection lifecycle |
| `app/review/[id]/page.tsx`, `components/CaseReview.tsx` | Teacher review: JSON editor, level choice, approval |
| `app/api/cases/*` | Upload (streams pipeline progress) and save/approve |
| `lib/openai/` | The only OpenAI client: config, budget guard, cache, retries, usage log, prices |
| `lib/pipeline/` | Record → case pipeline: local anonymizer wrapper, `AnonymizedText`, case schema, extraction and persona steps, case store |
| `anonymizer/local_pipeline.py` | Text extraction and Presidio anonymization (runs offline) |
| `scripts/` | `pipeline.ts`, `usage.ts`, `setup-anonymizer.sh` |
| `lib/scenarios.ts` | Server-only list of playable patients |
| `lib/stt.ts` | Browser speech-to-text behind an `SttEngine` interface, so Whisper/Deepgram can be swapped in later |
| `lib/process.ts` | Hook for transforming text before the avatar speaks it (currently identity) |
| `app/api/talk/*`, `lib/did.ts` | Previous rendered-MP4 implementation via the D-ID Talks API; unused by the page |

D-ID docs: [Agent Sessions guide](https://docs.d-id.com/docs/agent-session-quickstart), [SDK reference](https://sdk.d-id.com/).
