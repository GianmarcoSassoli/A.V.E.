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

## Code map

| Path | What it does |
| --- | --- |
| `app/page.tsx` | The single page: sets up `@d-id/client-sdk`, the WebRTC stream, microphone, messages and connection lifecycle |
| `lib/stt.ts` | Browser speech-to-text behind an `SttEngine` interface, so Whisper/Deepgram can be swapped in later |
| `lib/process.ts` | Hook for transforming text before the avatar speaks it (currently identity) |
| `app/api/talk/*`, `lib/did.ts` | Previous rendered-MP4 implementation via the D-ID Talks API; unused by the page |

D-ID docs: [Agent Sessions guide](https://docs.d-id.com/docs/agent-session-quickstart), [SDK reference](https://sdk.d-id.com/).
