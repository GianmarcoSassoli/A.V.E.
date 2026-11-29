# Demo runbook

How to run the A.V.E. demo at the judging table, and what to do when something breaks. The jury
judges how real the conversation feels: quick replies, a consistent patient, two patients with the
same disease that feel different, and a demo that works (slide 10: plan for a loud room).

## Before judging

1. **Backend config** (`backend/.env`): set `AVE_INCLUDE_SEED_CASES=1`, so the built-in demo
   patients are listed next to the uploaded cases: Martin Hughes and Gary Walsh (the same
   chest-tightness case, anxious vs. dry and dismissive) and Helen Carter (breaking bad news).
2. **Avatars for the built-in patients**: `cd backend && .venv/bin/python -m ave_engine.avatars`
   creates one D-ID agent per playable case that has none (it uses D-ID credits). Without an
   avatar a case runs as text chat. Martin speaks with the anxious ElevenLabs voice and Gary with
   the dismissive one (their temperaments in `ave_engine/cases.py`).
3. **Budget**: `cd backend && .venv/bin/python -m ave_engine.llm.usage` shows what has been spent
   of `OPENAI_MAX_SPEND_USD`. One patient reply costs about $0.0005 on the first turn and about $0.0001 after it (prompt cache).
4. **Proof table**: `docs/patient-eval.md` is the pass/fail table of the patient test set. Re-run
   it after any change to the patient prompt or a case (cached replies are free):
   `cd backend && .venv/bin/python -m tests.patient_eval --case chest-02 --case news-01`.
5. **Run both servers** and open http://localhost:3000 in Chrome or Edge.

## Headset microphone check (do it at the table, in the noise)

- macOS: System Settings → Sound → Input → choose the headset. In Chrome: the camera/microphone
  icon in the address bar → choose the headset, then reload.
- Open any patient, tap **Start talking** and say a sentence. The level meter says
  "Hearing you" only for a close voice; room noise should stay below it. If it does not, move the
  headset mic closer to the mouth or lower the input volume.
- Try one cut-off: talk while the patient is speaking. The patient should stop and react.
- If the room is too loud for speech recognition, keep going in the text box (next section).

## The live script (about 3 minutes)

1. **Same disease, two personalities** (slide 12). Ask Martin, then Gary, the same three questions:
   - "What brings you in today?"
   - "Does it spread anywhere?"
   - "Do you smoke? How many a day?"
   Same facts from both (left arm and jaw, twenty a day for thirty years), told by two different
   people: Martin frightened and over-explaining, Gary deadpan and playing it down.
2. **Fast replies**: point at the "Reply 1.4 s · median …" line under the patient's name. It is
   measured every turn, from sending the question to the patient starting to speak.
   **Hints** (optional, Martin): turn on "Hints" in the patient card. When he gets frightened a tip
   appears under the video; answer it with empathy and the next note says "Well done".
3. **Feedback**: press End session. Show the score, the history the student collected (grouped as
   a doctor writes it up, next to the topics they missed) and the tips.
4. **Breaking bad news** (slide 3): open Helen Carter. Give the news once bluntly ("You have bowel
   cancer.") and once with a warning shot ("I'm afraid the results are not what we were hoping
   for."). She reacts differently; the report scores the warning shot, giving time and empathy.
5. **Proof it works**: show `docs/patient-eval.md`: every row is a student question to the real
   engine with a pass/fail decided in code.
6. **Practice on demand** (slide 3): on the home page, the progress strip shows a retried patient
   scoring higher the second time. Use it in the pitch, not as a feature tour.

## When something breaks

| Problem | What to do |
| --- | --- |
| Speech recognition mishears in the noise | Type the question in the text box. The patient still answers out loud. |
| The avatar video does not connect | Press "Try again" on the video, or keep going: the patient answers in the chat. |
| D-ID rejects the emotional voice | Nothing: the app falls back to the agent's plain voice by itself. |
| OpenAI errors or the budget is reached | Switch to the backup video. |
| No network | Backup video from the laptop's disk, a copy on a phone. |

The text chat needs no microphone and no avatar: check it once before judging by typing a
question to any patient.

## Recording the backup video

- Record the live script above, start to finish, with the headset on, in a quiet room.
- macOS's own screen recording (Cmd-Shift-5) can record the microphone but not the avatar's voice
  coming out of the computer. OBS Studio's "macOS Screen Capture" source records the screen with
  the app's sound (macOS 13 or later); add the headset microphone as a second audio source.
- Keep it under 3 minutes, export as MP4, and keep one copy on the laptop and one on a phone.
- Watch it once to the end before judging, with sound.
