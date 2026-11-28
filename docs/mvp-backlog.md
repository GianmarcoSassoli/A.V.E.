# A.V.E. - Artificial Virtual Examinee: MVP & Backlog

HackaTUM 2026 · Avelios challenge · Nov 28, 2026 · @Gianmarco

## Goal

We build a virtual patient that medical students can talk to by voice, and that feels like a real person rather than a form. Avelios judges how real the conversation feels: fast replies, no invented or contradictory facts, a distinct personality, and a demo that works. So the conversation comes first; the face comes after.

Core principle: the patient knows the whole case but reveals each fact only when the student asks the right question, in everyday words ("my chest feels tight", not "angina").

## MVP

The MVP is a voice conversation with a coherent, selective, characterful patient, plus proof that it behaves correctly. Every row maps to an Avelios must-have or judging criterion.

| # | Goal | Done when |
| --- | --- | --- |
| 1 | **Voice conversation** — the student speaks, the patient answers out loud in English | A full interview runs by voice only, with no typing |
| 2 | **Fast and natural turn-taking** — short pauses, handles interruptions, pauses and topic changes mid-sentence | Reply delay feels like a person; the student can cut the patient off and it reacts |
| 3 | **Emotion in the voice** — tone matches the patient's state (worried, dismissive, joking) | A listener can tell the patient's mood without seeing the text |
| 4 | **Credible case sheet** — symptoms, history, medication and life story, all fixed in advance by the team | One complete case reviewed for medical plausibility (ask the Avelios doctors) |
| 5 | **Selective disclosure** — each fact has a vague answer and a full answer; the full one comes only when asked properly | Smoking, medication and key symptoms come out only after a direct question |
| 6 | **Patient language** — lay words, never clinical terms | No medical jargon in the patient's lines during a full interview |
| 7 | **Consistency** — no invented symptoms, no contradictions | A 15-minute interview with repeated questions produces no contradiction |
| 8 | **Two patients, same disease, different personalities** — e.g. one anxious, one who minimises with dry humour | Same questions to both give clearly different answers in content and tone |
| 9 | **Proof it works** — a repeatable test set of student questions that checks disclosure, consistency and language | The test set runs and reports pass/fail per fact, not just one lucky demo |
| 10 | **Latency measured** — every turn timed end to end from the first prototype | A per-turn delay figure is shown or logged during the demo |
| 11 | **Minimal access point** — a simple page to pick a patient, talk, and end the session | A judge can start a conversation without our help |
| 12 | **Reliable demo** — live at the table with a headset mic, plus a recorded backup video and a text-chat fallback | All three are ready before judging |

## Backlog

In priority order. Start an item only when the whole MVP works end to end.

1. **Feedback coach** — after the interview, show the student which case facts they uncovered and which they missed, plus a short assessment of how they communicated (empathy, open questions, clarity) and an overall score.
   - Includes structured history extraction from the conversation, so the student sees the history they collected next to the real case.
2. **Difficulty levels (easy / medium / hard)** — the same case played with different reticence, not just fewer words:
   - Easy: the patient volunteers more and answers vague questions fully.
   - Medium: the patient answers only what is asked.
   - Hard: the patient minimises, deflects or gets emotional; the student must probe and handle the reaction. The top level can be a breaking-bad-news scenario.
3. **Simple face with expressions** — a stylised avatar whose expression (neutral, worried, uneasy, relieved) follows the patient's emotion, without slowing replies. A more realistic avatar only if time remains.
4. **Case creator for teachers** — a way to build a new patient (facts, what to reveal when, personality) without touching code.

## Out of scope

We will not build these, so nobody spends time on them:

- Login, user accounts or user management
- A polished UI beyond the minimal access point
- Coverage of many medical specialties: one or two cases done well
- A photorealistic avatar in the MVP
- Searching for a dialogue dataset: cases are written by the team
- Business plan or pitch slides
