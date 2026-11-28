# Real-time D-ID Avatar

A Next.js interface for live conversations with a D-ID agent. The avatar connects through WebRTC and streams its answers instead of waiting for a rendered MP4.

## Real-time flow

```text
user microphone → speech/agent → agent LLM → streaming avatar response
```

- **Expressive (V4) agent:** the D-ID SDK receives microphone audio directly.
- **Talks/Clips agent:** the browser transcribes the microphone, then sends the text to the connected agent with `agent.chat()`.
- Typed messages use the same live agent session.

See D-ID's [Agent Sessions guide](https://docs.d-id.com/docs/agent-session-quickstart) and [SDK API reference](https://sdk.d-id.com/). Documentation descriptions in this README are paraphrased.

## D-ID setup

1. In [D-ID Studio](https://studio.d-id.com), create and publish an agent.
2. Copy the agent ID. It usually begins with `agt_`.
3. Create a client key for the agent.
4. Add these origins to that key's allowed domains:
   - `http://localhost:3000`
   - Your production origin, such as `https://example.com`
5. Add the values to `.env.local`:

   ```env
   NEXT_PUBLIC_DID_AGENT_ID=agt_your_agent_id
   NEXT_PUBLIC_DID_CLIENT_KEY=your_domain_restricted_client_key
   ```

The `NEXT_PUBLIC_` prefix intentionally exposes these values to browser code. D-ID client keys are intended for frontend use and are restricted by agent and allowed origin. Do not place the account API key in a `NEXT_PUBLIC_` variable.

The older `DID_API_KEY` variable belongs to the rendered-video API routes and is not used by the real-time screen.

## Run

```bash
npm install
npm run dev
```

Restart the dev server whenever you change `.env.local`, then open [http://localhost:3000](http://localhost:3000).

1. Click **Connect avatar**.
2. Allow microphone access when prompted.
3. Click **Talk to agent**, speak, then click **Stop listening**.
4. The response appears as a real-time avatar stream.

You can also type a message and click **Send**.

## Relevant code

- `app/page.tsx` initializes `@d-id/client-sdk`, manages the WebRTC stream, microphone, messages, and connection lifecycle.
- `lib/stt.ts` provides browser speech-to-text for agents that cannot accept direct microphone streams.
- `app/api/talk/*` and `lib/did.ts` are the previous rendered-MP4 implementation. The real-time page no longer calls them.
