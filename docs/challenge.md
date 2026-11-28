# Challenge brief: Avelios "VIP – Virtual Interview Patient" (HackaTUM 2026)

Source: official Avelios presentation. This is the reference for what the jury expects.

## Who is Avelios
- Munich company building "the AI-native OS for hospitals". 300+ employees, over half are developers and doctors.
- The Avelios team (technical, with medical background) is on site all weekend and answers questions.

## The problem
- In medical training, actors playing simulated patients are the bottleneck.
- Students need to practise history-taking and breaking bad news.
- Trained actors are paid by the hour and hard to schedule. Slots are few, every session counts, students arrive nervous.
- There is no way to practise on demand, as often as you like, at 11 pm, with nobody watching.

## The goal
Build a virtual patient students can actually talk to, with:
1. **A medical history**: symptoms, past illnesses, medication, a life story.
2. **A distinct personality**: e.g. anxious, chatty, or someone who downplays everything.
3. **A fluid conversation**: it should feel like talking to a person, not filling in a form.

### Key principle: the patient reveals the real story only when asked

| Student asks | Patient says | Reality |
|---|---|---|
| What brings you in today? | "Just a bit tired lately." | Chest tightness on the stairs since Tuesday |
| Any medication? | "Nothing special." | Blood-pressure pills, often forgotten |
| Do you smoke? | "Now and then." | 20 cigarettes a day for 30 years |

These are illustrative; no dialogue dataset is provided.

### How the patient should sound (official example)
- Patient language: "tightness on the stairs", not "exertional angina".
- Personality (dry humour, downplaying) is shown, never stated.
- Facts only on request: smoking comes up only if the student asks.
- Patients and cases are designed by the team.

> Student: What brings you in today?
> Patient: Honestly, it's probably nothing. My wife made me come.
> Student: What does "nothing" feel like?
> Patient: A tightness in my chest. Mostly on the stairs at the depot.
> Student: Does it spread anywhere?
> Patient: Sometimes into my left arm. I blame the steering wheel.
> Student: Do you smoke?
> Patient: Twenty a day, for thirty years. I'm very good at it.

## Possible directions (starting points, not rules)
1. Voice-first realism: voice in and out, low latency, interruptions and pauses.
2. Patient engine: consistent persona that reveals facts only to the right questions.
3. Feedback coach: after the interview, what was covered, missed, and how the student communicated.
4. Embodiment: avatar, facial expressions, emotion in the voice.
5. Case creator: a tool for teachers to build new patients quickly.

Own ideas are welcome ("surprise us"), including ML work such as extracting the history from the conversation.

## Main difficulties (according to Avelios)
1. **Latency**: every stage adds delay; a long pause breaks the illusion.
2. **Selective disclosure**: knows the whole case, reveals facts only when asked, in lay words.
3. **Consistency**: no invented symptoms, no contradictions, even after 15 minutes.
4. **Turn-taking**: students interrupt, pause, think aloud, change topic mid-sentence.
5. **Evaluation**: prove the patient behaves correctly, beyond one lucky demo.

## Official advice
- Talk like a patient: "my chest feels tight", not "angina".
- Keep the story straight: fix the facts in advance, never contradict them.
- Measure latency: time every turn end to end, from the first prototype.
- Watch API costs: keys are capped; test cheaply, cache where possible.
- Expect a noisy room: headset mic, recorded backup video, text fallback.
- Cut scope early: decide on day one what you will not build.

## Requirements
**Must have**: credible medical history · English · distinct personality with emotion in the voice · fluid conversation that reveals facts only when asked · a working demo (recorded or live).

**Nice to have**: structured history extraction · student feedback · teacher tool to create patients · avatar or facial expressions.

**Not needed**: login or user management, polished UI · all medical specialties · business plan or pitch slides.

"A working patient, not a polished deck."

## Judging criteria
How real the conversation feels:
- **Naturalness**: quick replies, patient stays in character.
- **Medical consistency**: no invented or contradictory facts.
- **Personality**: two patients with the same disease must feel different.
- **A demo that works**: someone talking to the patient, recorded or live.

## Resources
- A capped OpenAI API key on request (via Discord: team name, all members, one contact person).
- No dialogue dataset is provided.
