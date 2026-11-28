"""The patient's emotion per reply, and how the D-ID voice delivers it.

OpenAI returns each patient reply with an emotion label and an intensity
(conversation.py). voice_delivery() turns that into the D-ID TTS provider for
speak(), for the case's voice (avatars.py: tts_voice()):

- Microsoft (default): an Azure speaking style when the voice has one that
  fits, plus rate and pitch scaled by intensity.
- ElevenLabs: the voice acts the emotion from the words itself; we only lower
  `stability` (more expressive) the stronger the emotion is.
"""

from __future__ import annotations

from typing import Any

EMOTIONS = (
    "neutral",
    "worried",
    "scared",
    "sad",
    "irritated",
    "embarrassed",
    "relieved",
    "cheerful",
    "tired",
)
DEFAULT_EMOTION = "neutral"

# Below this intensity the style is left out: a hint of emotion is carried by
# rate and pitch alone, so mild moods do not sound acted.
STYLE_MIN_INTENSITY = 0.35

# Azure speaking styles per voice (Microsoft's voice gallery). A voice missing
# here, e.g. one set through DID_*_VOICE_ID, gets prosody only, never a style
# it may not support.
_US_EXPRESSIVE = frozenset({
    "angry", "cheerful", "excited", "friendly", "hopeful", "sad",
    "shouting", "terrified", "unfriendly", "whispering",
})
VOICE_STYLES: dict[str, frozenset[str]] = {
    "en-US-JennyNeural": _US_EXPRESSIVE,
    "en-US-GuyNeural": _US_EXPRESSIVE,
    "en-US-AriaNeural": _US_EXPRESSIVE | {"empathetic"},
    "en-US-DavisNeural": _US_EXPRESSIVE,
    "en-US-JasonNeural": _US_EXPRESSIVE,
    "en-US-NancyNeural": _US_EXPRESSIVE,
    "en-US-SaraNeural": _US_EXPRESSIVE,
    "en-US-TonyNeural": _US_EXPRESSIVE,
    "en-GB-SoniaNeural": frozenset({"cheerful", "sad"}),
    "en-GB-RyanNeural": frozenset({"cheerful", "chat"}),
}

# Per emotion: styles to try in order (the first one the voice has wins, and
# the second entry of a pair only above its intensity), and the rate and pitch
# change at full intensity.
_DELIVERY: dict[str, dict[str, Any]] = {
    "neutral": {"styles": (), "rate": 0.0, "pitch": 0.0},
    "worried": {"styles": (), "rate": 0.08, "pitch": 1.0},
    "scared": {"styles": (("terrified", 0.6),), "rate": 0.12, "pitch": 2.0},
    "sad": {"styles": (("sad", 0.0),), "rate": -0.12, "pitch": -1.5},
    "irritated": {"styles": (("angry", 0.8), ("unfriendly", 0.0)), "rate": 0.05, "pitch": -0.5},
    "embarrassed": {"styles": (), "rate": -0.08, "pitch": -1.0},
    "relieved": {"styles": (("hopeful", 0.0), ("friendly", 0.0)), "rate": -0.03, "pitch": 0.5},
    "cheerful": {"styles": (("cheerful", 0.0), ("friendly", 0.0), ("chat", 0.0)), "rate": 0.04, "pitch": 1.0},
    "tired": {"styles": (), "rate": -0.18, "pitch": -2.0},
}


def normalise(emotion: Any, intensity: Any) -> tuple[str, float]:
    label = emotion if emotion in EMOTIONS else DEFAULT_EMOTION
    try:
        level = float(intensity)
    except (TypeError, ValueError):
        level = 0.0
    level = min(max(level, 0.0), 1.0)
    return label, (0.0 if label == DEFAULT_EMOTION else round(level, 2))


def pick_style(voice_id: str, emotion: str, intensity: float) -> str | None:
    if intensity < STYLE_MIN_INTENSITY:
        return None
    available = VOICE_STYLES.get(voice_id, frozenset())
    for style, min_intensity in _DELIVERY[emotion]["styles"]:
        if style in available and intensity >= min_intensity:
            return style
    return None


# ElevenLabs: calm speech uses the voice's own stability (its temperament's,
# else ELEVENLABS_BASE_STABILITY); each emotion lowers it by up to this much
# at full intensity. Lower stability = more expressive and less even.
ELEVENLABS_BASE_STABILITY = 0.55
ELEVENLABS_SIMILARITY = 0.75
_ELEVENLABS_DROP = {
    "neutral": 0.0,
    "worried": 0.17,
    "scared": 0.33,
    "sad": 0.23,
    "irritated": 0.25,
    "embarrassed": 0.13,
    "relieved": 0.05,
    "cheerful": 0.15,
    "tired": -0.05,
}


def elevenlabs_delivery(voice_id: str, emotion: str, intensity: float, base: float | None = None) -> dict[str, Any]:
    base = ELEVENLABS_BASE_STABILITY if base is None else base
    stability = min(max(base - _ELEVENLABS_DROP[emotion] * intensity, 0.15), 0.9)
    return {
        "type": "elevenlabs",
        "voice_id": voice_id,
        "voice_config": {"stability": round(stability, 2), "similarity_boost": ELEVENLABS_SIMILARITY},
    }


def voice_delivery(tts: dict[str, Any] | None, emotion: str, intensity: float) -> dict[str, Any] | None:
    """The D-ID `provider` for speak(), or None to speak with the agent's own voice.

    `tts` is {"provider": "microsoft" | "elevenlabs", "voice_id": ..., "stability"?: float}
    (avatars.tts_voice())."""
    if not tts or not tts.get("voice_id"):
        return None
    voice_id = tts["voice_id"]
    emotion, intensity = normalise(emotion, intensity)
    if tts.get("provider") == "elevenlabs":
        # Always sent, even when calm: the agent's own voice is a Microsoft one.
        return elevenlabs_delivery(voice_id, emotion, intensity, tts.get("stability"))
    delivery = _DELIVERY[emotion]
    config: dict[str, str] = {}
    style = pick_style(voice_id, emotion, intensity)
    if style:
        config["style"] = style
    rate = 1 + delivery["rate"] * intensity
    if abs(rate - 1) >= 0.01:
        config["rate"] = f"{rate:.2f}"
    pitch = delivery["pitch"] * intensity
    if abs(pitch) >= 0.1:
        config["pitch"] = f"{pitch:+.1f}st"
    if not config:
        return None  # nothing to change: the agent's own voice says it
    return {"type": "microsoft", "voice_id": voice_id, "voice_config": config}
