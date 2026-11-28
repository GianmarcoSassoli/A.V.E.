"""Temperament presets a teacher picks for an uploaded case (next to difficulty).

A temperament makes a patient reliably furious, panicking, withdrawn... on top
of the persona the pipeline wrote. It sets:

- how the patient starts and how strong their feelings may get (conversation.py
  adds it to the case sheet and caps the intensity),
- how that temperament sounds in words, what makes it worse and what calms it,
  so the student can de-escalate (that is part of the exercise),
- the ElevenLabs voice and how expressive it is (avatars.apply_temperament_voice);
  a case without a temperament gets default_voice() by sex and age.

The facts and the difficulty rules stay as they are: an angry or panicking
patient still answers what is asked, through the emotion.

Keep TEMPERAMENTS in sync with pipeline/schema.py (Temperament) and
frontend/lib/temperament.ts (labels and hints).
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any


@dataclass(frozen=True)
class Preset:
    label: str
    behaviour: str  # how it shows in the words, for the model
    start_emotion: str
    start_intensity: float
    max_intensity: float
    gets_worse_when: str
    calms_down_when: str
    # ElevenLabs voices by sex (D-ID's stock list, see `avatars --voices elevenlabs`)
    # and the stability of calm speech: lower is more expressive.
    voices: dict[str, str]
    stability: float


# D-ID's ElevenLabs stock voices.
_HARRY = "SOYHLrjzK2X1ezoPC6cr"     # Fierce Warrior
_SARAH = "EXAVITQu4vr4xnSDxMaL"     # Mature, Reassuring, Confident
_CHRIS = "iP95p4xoKVk53GoZ742B"     # Charming, Down-to-Earth
_LAURA = "FGY2WhTYpPnrIDTdsKH5"     # Enthusiast, Quirky Attitude
_BILL = "pqHfZKP75CvOlQylNhV4"      # Wise, Mature, Balanced
_LILY = "pFZP5JQG7iQjIQuC4Bku"      # Velvety Actress
_ROGER = "CwhRBWXzGAHq8TQ4Fs17"     # Laid-Back, Casual, Resonant
_JESSICA = "cgSgspJ2msm6clMCkdW9"   # Playful, Bright, Warm
_ERIC = "cjVigY5qzO86Huf0OWal"      # Smooth, Trustworthy
_MATILDA = "XrExE9yKIg1WjnnlVkGX"   # Knowledgable, Professional
_RIVER = "SAz9YHcvj6GT2YYXdXww"     # Relaxed, Neutral (sex unknown)

TEMPERAMENTS: dict[str, Preset] = {
    "calm": Preset(
        label="Calm",
        behaviour="Composed and matter-of-fact, even about worrying things. Answers plainly, "
        "rarely shows strong feeling, at most a quiet concern.",
        start_emotion="neutral", start_intensity=0.0, max_intensity=0.4,
        gets_worse_when="The student is careless or alarming.",
        calms_down_when="Stays calm anyway; clear explanations are appreciated.",
        voices={"male": _ERIC, "female": _MATILDA}, stability=0.6,
    ),
    "anxious": Preset(
        label="Anxious → panicking",
        behaviour="Frightened and close to panic, convinced something terrible is happening. "
        "Talks fast in short, breathless fragments, repeats words, starts over ('I— I just—'), "
        "asks again and again whether it is serious or whether they are dying, drifts back to "
        "the fear when asked something else.",
        start_emotion="worried", start_intensity=0.6, max_intensity=1.0,
        gets_worse_when="Serious-sounding words, silence, rushing, or not answering their worried questions.",
        calms_down_when="The student slows down, acknowledges the fear, explains what happens next and "
        "reassures them that they are being looked after; then the sentences get longer and steadier.",
        voices={"male": _CHRIS, "female": _LAURA}, stability=0.35,
    ),
    "angry": Preset(
        label="Angry → hostile",
        behaviour="Furious and fed up: has waited a long time, feels no one listens and doctors "
        "keep wasting their time. Short, sharp sentences, sarcasm, complaints about the wait, "
        "challenges the student ('Is that really relevant?', 'I already told the nurse'), cuts "
        "questions off. Never swears at the student and never threatens.",
        start_emotion="irritated", start_intensity=0.7, max_intensity=1.0,
        gets_worse_when="Being ignored, repeated questions, jargon, being told to calm down, being rushed.",
        calms_down_when="The student apologises for the wait, acknowledges the frustration without "
        "getting defensive and explains why each question matters; then the anger turns into "
        "grudging cooperation and, underneath, worry.",
        voices={"male": _HARRY, "female": _SARAH}, stability=0.38,
    ),
    "sad": Preset(
        label="Sad / withdrawn",
        behaviour="Low and withdrawn, worn out by the problem. Speaks slowly and quietly, long "
        "pauses, short answers, trails off, sometimes says it doesn't matter anyway.",
        start_emotion="sad", start_intensity=0.5, max_intensity=0.9,
        gets_worse_when="Coldness, rushing, or questions that make them feel a burden.",
        calms_down_when="Warmth and patience: the student gives time, shows they care and that the "
        "patient is not a bother; then they open up a little more.",
        voices={"male": _BILL, "female": _LILY}, stability=0.45,
    ),
    "dismissive": Preset(
        label="Dismissive / joking",
        behaviour="Plays everything down and jokes it away: 'it's nothing', 'my wife made me "
        "come'. Light, casual tone, deflects with humour, mild impatience to get going.",
        start_emotion="cheerful", start_intensity=0.4, max_intensity=0.6,
        gets_worse_when="Lectures or being told off; then a flash of irritation.",
        calms_down_when="The student takes them seriously without lecturing; then, briefly, the "
        "real worry shows.",
        voices={"male": _ROGER, "female": _JESSICA}, stability=0.5,
    ),
}


# Without a temperament a case still speaks with an ElevenLabs stock voice, which
# sounds far more human than the agent's own Microsoft voice: picked by sex and age
# group (young < 40 <= middle < 60 <= older), with moderate expressiveness.
DEFAULT_VOICES = {
    ("female", "young"): _JESSICA,
    ("female", "middle"): _SARAH,
    ("female", "older"): _LILY,
    ("male", "young"): _CHRIS,
    ("male", "middle"): _ROGER,
    ("male", "older"): _BILL,
}
DEFAULT_STABILITY = 0.5


def age_group(age: int | None) -> str:
    if age is None or age < 40:
        return "young"
    return "middle" if age < 60 else "older"


def default_voice(sex: str | None, age: int | None) -> dict[str, Any]:
    """The ElevenLabs voice ("tts" entry in avatars.json) of a case without a temperament."""
    return {
        "provider": "elevenlabs",
        "voice_id": DEFAULT_VOICES.get((sex or "", age_group(age)), _RIVER),
        "stability": DEFAULT_STABILITY,
        "source": "default",
    }


def preset(temperament: str | None) -> Preset | None:
    return TEMPERAMENTS.get(temperament or "")


def sheet_section(temperament: str | None) -> dict[str, Any] | None:
    """The case sheet's temperament block for the model, or None."""
    p = preset(temperament)
    if p is None:
        return None
    return {
        "type": p.label,
        "how_it_sounds": p.behaviour,
        "mood_at_start": {"emotion": p.start_emotion, "intensity": p.start_intensity},
        "max_intensity": p.max_intensity,
        "gets_worse_when": p.gets_worse_when,
        "calms_down_when": p.calms_down_when,
    }


def voice_for(temperament: str | None, sex: str | None) -> dict[str, Any] | None:
    """The ElevenLabs voice ("tts" entry in avatars.json) for a temperament, or None."""
    p = preset(temperament)
    if p is None:
        return None
    return {
        "provider": "elevenlabs",
        "voice_id": p.voices.get(sex or "", _RIVER),
        "stability": p.stability,
        "source": "temperament",
    }
