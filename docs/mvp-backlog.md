# A.V.E. - Artificial Virtual Examinee: MVP & Backlog

HackaTUM 2026 · Avelios challenge · Nov 28, 2026 · @Gianmarco

## Goal

We build a virtual patient that medical students can talk to by voice, and that feels like a real person rather than a form. Avelios judges how real the conversation feels: fast replies, no invented or contradictory facts, a distinct personality, and a demo that works. So the conversation comes first; the face comes after.

Core principle: the patient knows the whole case but reveals each fact only when the student asks the right question, in everyday words ("my chest feels tight", not "angina").

## MVP

The MVP is a voice conversation with a coherent, selective, characterful patient, plus proof that it behaves correctly. Every row maps to an Avelios must-have or judging criterion.

| # | Goal | Done when | Status (Nov 28) |
| --- | --- | --- | --- |
| 1 | **Voice conversation** — the student speaks, the patient answers out loud in English | A full interview runs by voice only, with no typing | 🟡 Partial: speech in and avatar voice out work through D-ID; push-to-talk button, full interview not yet tried |
| 2 | **Fast and natural turn-taking** — short pauses, handles interruptions, pauses and topic changes mid-sentence | Reply delay feels like a person; the student can cut the patient off and it reacts | 🟡 Partial: hands-free (one tap, a pause ends the turn, pauses mid-question are merged); speaking over the patient interrupts it and it reacts to being cut off; not yet tried in a loud room |
| 3 | **Emotion in the voice** — tone matches the patient's state (worried, dismissive, joking) | A listener can tell the patient's mood without seeing the text | 🔴 Not started: voice is whatever the D-ID agent is set to |
| 4 | **Credible case sheet** — symptoms, history, medication and life story, all fixed in advance by the team | One complete case reviewed for medical plausibility (ask the Avelios doctors) | 🔴 Not started: no case file in the repo |
| 5 | **Selective disclosure** — each fact has a vague answer and a full answer; the full one comes only when asked properly | Smoking, medication and key symptoms come out only after a direct question | 🔴 Not started |
| 6 | **Patient language** — lay words, never clinical terms | No medical jargon in the patient's lines during a full interview | 🔴 Not started: depends on the persona prompt, which lives in D-ID Studio |
| 7 | **Consistency** — no invented symptoms, no contradictions | A 15-minute interview with repeated questions produces no contradiction | 🔴 Not started |
| 8 | **Two patients, same disease, different personalities** — e.g. one anxious, one who minimises with dry humour | Same questions to both give clearly different answers in content and tone | 🔴 Not started: one agent ID, set in `frontend/.env.local` |
| 9 | **Proof it works** — a repeatable test set of student questions that checks disclosure, consistency and language | The test set runs and reports pass/fail per fact, not just one lucky demo | 🔴 Not started: no tests in the repo |
| 10 | **Latency measured** — every turn timed end to end from the first prototype | A per-turn delay figure is shown or logged during the demo | 🔴 Not started: no per-turn timing yet |
| 11 | **Minimal access point** — a simple page to pick a patient, talk, and end the session | A judge can start a conversation without our help | 🟡 Partial: one page with connect, talk and disconnect; no patient picker |
| 12 | **Reliable demo** — live at the table with a headset mic, plus a recorded backup video and a text-chat fallback | All three are ready before judging | 🟡 Partial: text-chat fallback works; no backup video, headset not tested |

## Current state (Nov 28)

What is built (by the team, see [README](../README.md)):

- **Next.js web app** in `frontend/`, with a case picker and interview route.
- **Real-time D-ID avatar**: the page connects to a D-ID agent over WebRTC with `@d-id/client-sdk`. The answer streams as video and voice, no rendered MP4 wait.
- **Voice input**: Expressive (V4) agents take the microphone directly; other agents go through browser speech-to-text (Web Speech API, Chrome/Edge) and `agent.chat()`.
- **Text-chat fallback**: typed messages use the same live session.
- **Unused**: the older rendered-MP4 path (`frontend/app/api/talk/*`, `frontend/lib/did.ts`) and a pass-through `frontend/lib/process.ts` hook.

Open decisions for the team:

- **Where the patient brain lives.** Today the LLM and persona are configured in D-ID Studio, so the case facts are not in the repo, cannot be versioned, and cannot be checked by the test set (MVP 4, 5, 7, 9). Option: keep our own patient engine (case file + prompt, OpenAI) in the repo and use D-ID only to speak and animate our text.
- **Photorealistic avatar.** The D-ID avatar is photorealistic, which the out-of-scope list keeps out of the MVP. Keep it only if it does not slow replies (MVP 2, 10).

## Backlog

In priority order. Start an item only when the whole MVP works end to end.

1. **Feedback coach** — after the interview, show the student which case facts they uncovered and which they missed, plus a short assessment of how they communicated (empathy, open questions, clarity) and an overall score.
   - Includes structured history extraction from the conversation, so the student sees the history they collected next to the real case.
2. **Difficulty levels (easy / medium / hard)** — the same case played with different reticence, not just fewer words:
   - Easy: the patient volunteers more and answers vague questions fully.
   - Medium: the patient answers only what is asked.
   - Hard: the patient minimises, deflects or gets emotional; the student must probe and handle the reaction. The top level can be a breaking-bad-news scenario.
3. **Simple face with expressions** — *partly ahead: a realistic D-ID avatar already talks; expressions do not follow emotion yet.* A stylised avatar whose expression (neutral, worried, uneasy, relieved) follows the patient's emotion, without slowing replies. A more realistic avatar only if time remains.
4. **Case creator for teachers** — a way to build a new patient (facts, what to reveal when, personality) without touching code.

## Out of scope

We will not build these, so nobody spends time on them:

- Login, user accounts or user management
- A polished UI beyond the minimal access point
- Coverage of many medical specialties: one or two cases done well
- A photorealistic avatar in the MVP
- Searching for a dialogue dataset: cases are written by the team
- Business plan or pitch slides
