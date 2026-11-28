# A.V.E. – Artificial Virtual Examinee

HackaTUM 2026, Avelios challenge. A virtual patient that medical students talk to by voice to practise history-taking. The jury judges how real the conversation feels, not how polished the app looks.

Read these before planning or building anything:
- @docs/challenge.md: the official challenge brief, requirements and judging criteria
- @docs/mvp-backlog.md: our MVP (with done criteria), backlog and out-of-scope list

## Priorities
- Work on MVP items first. Do not start a backlog item until the MVP works end to end.
- Never build anything listed under "Out of scope" unless the team explicitly asks.
- When a choice trades realism of the conversation against visuals or polish, pick the conversation.

## Patient behaviour rules (apply to every case and prompt)
- The patient speaks English, in lay language. Never clinical terms ("my chest feels tight", not "angina").
- Facts are fixed in the case file. The patient never invents symptoms and never contradicts the case.
- Selective disclosure: a fact comes out fully only when the student asks for it; otherwise the patient stays vague, as the case defines.
- Personality is shown through how the patient talks, never stated ("I'm an anxious person").
- The patient is not an assistant: it does not explain, summarise, or help the student.

## Engineering rules
- Measure end-to-end latency of every conversation turn from the first prototype on, and keep it visible.
- The OpenAI API key is capped: test cheaply, cache where possible, never run large loops against paid APIs without asking.
- Keep a text-chat fallback working alongside voice.
- Every change to the patient engine must keep the disclosure and consistency test set passing.
- Never commit secrets. API keys go in `.env`, which is git-ignored.

## Tech stack
Not decided yet. Update this section once the team picks it, with how to install, run and test.
