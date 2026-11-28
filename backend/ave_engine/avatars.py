"""One D-ID agent per playable case: a new face (and voice) for every case.

D-ID only animates and speaks the patient; OpenAI writes what the patient says
(ave_engine/conversation.py), so the agents never use their own LLM.

When a teacher approves a case, ensure_avatar() picks a stock D-ID presenter
whose gender fits the patient and that no other case uses yet (or the presenter
pinned for that sex and age group in backend/.env, if still unused), picks a voice
by sex and age, creates the agent, then a client key restricted to that agent and
to DID_ALLOWED_DOMAINS (default: FRONTEND_ORIGINS). The browser gets only the agent id and that client key.

Avatars are saved in backend/data/avatars.json (git-ignored), keyed by scenario id.

CLI (from backend/):
    .venv/bin/python -m ave_engine.avatars              # create missing avatars for all playable cases
    .venv/bin/python -m ave_engine.avatars --list       # show saved avatars
    .venv/bin/python -m ave_engine.avatars --presenters # list D-ID stock presenters
    .venv/bin/python -m ave_engine.avatars --fix-embed  # make saved agents usable from the browser
    .venv/bin/python -m ave_engine.avatars --voices elevenlabs              # list D-ID's ElevenLabs voices
    .venv/bin/python -m ave_engine.avatars --set-voice CASE elevenlabs ID   # speak a case with another voice
    .venv/bin/python -m ave_engine.avatars --set-voice CASE microsoft       # back to the agent's own voice

A case's voice override is saved as "tts" in avatars.json. speak() sends it with
every line (emotion.py), so the agent itself keeps its Microsoft voice. A case's
temperament (temperaments.py) sets it too, unless a voice was set by hand.
"""

from __future__ import annotations

import argparse
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import threading
from typing import Any

import httpx

from .emotion import voice_delivery
from .llm.config import BACKEND_DIR

DID_API_BASE = "https://api.d-id.com"
AVATARS_FILE = BACKEND_DIR / "data" / "avatars.json"

# Microsoft Azure neural voices, by sex and age group (young < 40 <= older).
VOICES = {
    ("female", "young"): "en-US-JennyNeural",
    ("female", "older"): "en-GB-SoniaNeural",
    ("male", "young"): "en-US-GuyNeural",
    ("male", "older"): "en-GB-RyanNeural",
}
DEFAULT_VOICE = "en-US-JennyNeural"

# The agents never answer by themselves (the frontend only calls speak()), but the
# Agents API is documented with an LLM block, so we give it an inert one.
INERT_LLM = {
    "provider": "openai",
    "model": "gpt-4.1-mini",
    "instructions": "You only speak scripted text. Never answer on your own.",
}


class AvatarError(Exception):
    """An avatar could not be created."""


# ---------------------------------------------------------------------------
# Storage


class AvatarStore:
    def __init__(self, path: Path = AVATARS_FILE):
        self.path = path
        self._lock = threading.Lock()

    def _read(self) -> dict[str, dict[str, Any]]:
        if not self.path.exists():
            return {}
        try:
            data = json.loads(self.path.read_text(encoding="utf-8"))
        except json.JSONDecodeError:
            return {}
        return data if isinstance(data, dict) else {}

    def all(self) -> dict[str, dict[str, Any]]:
        return self._read()

    def get(self, scenario_id: str) -> dict[str, Any] | None:
        return self._read().get(scenario_id)

    def save(self, scenario_id: str, avatar: dict[str, Any]) -> None:
        with self._lock:
            data = self._read()
            data[scenario_id] = avatar
            self.path.parent.mkdir(parents=True, exist_ok=True)
            self.path.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
            self.path.chmod(0o600)

    def remove(self, scenario_id: str) -> dict[str, Any] | None:
        """Forget a case's avatar; returns what was stored, or None."""
        with self._lock:
            data = self._read()
            avatar = data.pop(scenario_id, None)
            if avatar is not None:
                self.path.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
            return avatar

    def public(self, scenario_id: str) -> dict[str, Any] | None:
        """What the browser may see: the agent id, its domain-restricted client key, and the
        calm voice for lines spoken without an emotion (the opening line), or None."""
        avatar = self.get(scenario_id)
        if not avatar:
            return None
        return {
            "agentId": avatar["agent_id"],
            "clientKey": avatar["client_key"],
            "voice": voice_delivery(tts_voice(avatar), "neutral", 0.0),
        }


def tts_voice(avatar: dict[str, Any] | None) -> dict[str, Any] | None:
    """The voice a case speaks with: its "tts" override, else the agent's Microsoft voice."""
    if not avatar:
        return None
    tts = avatar.get("tts")
    if isinstance(tts, dict) and tts.get("voice_id"):
        voice = {"provider": tts.get("provider", "microsoft"), "voice_id": tts["voice_id"]}
        if isinstance(tts.get("stability"), (int, float)):
            voice["stability"] = float(tts["stability"])
        return voice
    if avatar.get("voice_id"):
        return {"provider": "microsoft", "voice_id": avatar["voice_id"]}
    return None


def apply_temperament_voice(store: AvatarStore, scenario_id: str, temperament: str | None, sex: str | None) -> None:
    """Give a case the voice of its temperament. A voice set by hand (--set-voice) is kept;
    with no temperament, a temperament voice is removed again (back to the agent's own)."""
    from .temperaments import voice_for

    avatar = store.get(scenario_id)
    if not avatar:
        return
    current = avatar.get("tts")
    if isinstance(current, dict) and current.get("source") != "temperament":
        return
    voice = voice_for(temperament, sex)
    if voice == current:
        return
    if voice:
        avatar["tts"] = voice
    else:
        avatar.pop("tts", None)
    store.save(scenario_id, avatar)


def list_voices(provider: str) -> list[dict[str, Any]]:
    voices = _request("GET", "/tts/voices", params={"provider": provider})
    return voices if isinstance(voices, list) else []


# ---------------------------------------------------------------------------
# D-ID REST client


def _api_key() -> str:
    key = os.environ.get("DID_API_KEY", "").strip()
    if not key:
        raise AvatarError("DID_API_KEY is not set in backend/.env, so no avatar can be created for this case.")
    return key


def _request(method: str, path: str, **kwargs) -> Any:
    key = _api_key()
    headers = {"Authorization": key if key.startswith(("Basic ", "Bearer ")) else f"Basic {key}"}
    try:
        response = httpx.request(method, f"{DID_API_BASE}{path}", headers=headers, timeout=60, **kwargs)
    except httpx.HTTPError as error:
        raise AvatarError(f"Could not reach D-ID: {error}") from error
    if response.status_code == 401:
        raise AvatarError("D-ID rejected DID_API_KEY (401). Check the key in backend/.env.")
    if response.status_code == 402:
        raise AvatarError("The D-ID account has no credits left (402).")
    if not response.is_success:
        raise AvatarError(f"D-ID {method} {path} failed ({response.status_code}): {response.text[:300]}")
    return response.json() if response.content else None


def list_presenters() -> list[dict[str, Any]]:
    presenters: list[dict[str, Any]] = []
    token = None
    for _ in range(20):  # pagination guard
        params = {"limit": 100, **({"token": token} if token else {})}
        page = _request("GET", "/clips/presenters", params=params) or {}
        presenters += page.get("presenters", [])
        token = page.get("token")
        if not token:
            break
    return presenters


def create_agent(name: str, presenter_id: str, voice_id: str) -> str:
    agent = _request("POST", "/agents", json={
        "preview_name": name,
        "presenter": {
            "type": "clip",
            "presenter_id": presenter_id,
            "voice": {"type": "microsoft", "voice_id": voice_id},
        },
        "llm": INERT_LLM,
        # Without embed, D-ID rejects the browser SDK's client key ("non-embed agent").
        "embed": True,
    })
    if not isinstance(agent, dict) or not agent.get("id"):
        raise AvatarError("D-ID created the agent but returned no id.")
    return agent["id"]


def create_client_key(agent_id: str, allowed_domains: list[str]) -> str:
    result = _request("POST", f"/agents/{agent_id}/client-keys", json={
        "allowed_domains": allowed_domains,
        "name": "A.V.E. frontend",
    })
    if not isinstance(result, dict) or not result.get("client_key"):
        raise AvatarError("D-ID created the client key but returned none.")
    return result["client_key"]


def enable_embed(agent_id: str) -> None:
    _request("PATCH", f"/agents/{agent_id}", json={"embed": True})


def delete_agent(agent_id: str) -> None:
    _request("DELETE", f"/agents/{agent_id}")


# ---------------------------------------------------------------------------
# Choosing a face and a voice


def age_group(age: int | None, age_band: str | None) -> str:
    if age is None and age_band:
        match = re.search(r"\d+", age_band)
        age = int(match.group()) if match else None
    return "young" if age is not None and age < 40 else "older"


def presenter_group(age: int | None, age_band: str | None) -> str:
    """young (< 40), middle (40-59) or older (60+), for the optional presenter settings."""
    if age is None and age_band:
        match = re.search(r"\d+", age_band)
        age = int(match.group()) if match else None
    if age is None or age < 40:
        return "young"
    return "middle" if age < 60 else "older"


def _env(name: str) -> str:
    return os.environ.get(name, "").strip()


def pick_voice(sex: str, group: str) -> str:
    """DID_FEMALE_VOICE_ID / DID_MALE_VOICE_ID / DID_DEFAULT_VOICE_ID override the built-in choice."""
    override = _env(f"DID_{sex.upper()}_VOICE_ID") if sex in ("female", "male") else _env("DID_DEFAULT_VOICE_ID")
    return override or VOICES.get((sex, group), DEFAULT_VOICE)


def preferred_presenter_id(sex: str, group: str) -> str:
    """Optional presenter pinned in backend/.env, e.g. DID_OLDER_MALE_PRESENTER_ID."""
    if sex in ("female", "male"):
        return _env(f"DID_{group.upper()}_{sex.upper()}_PRESENTER_ID") or _env("DID_DEFAULT_PRESENTER_ID")
    return _env("DID_DEFAULT_PRESENTER_ID")


def _person(name: str | None) -> str:
    """'Dylan_Grey_Suit Lobby' and 'Dylan' are the same actor."""
    return re.split(r"[_\s]", (name or "").strip(), maxsplit=1)[0].casefold()


def pick_presenter(presenters: list[dict[str, Any]], sex: str, used: set[str], seed: str) -> dict[str, Any]:
    usable = [p for p in presenters if p.get("presenter_id") and p.get("is_streamable") is not False]
    # Greenscreen presenters have no background and come as square or full-body
    # portrait videos, so the patient panel shows a white void or cuts off the head.
    # The others are 16:9 head-and-shoulders shots in a real room (home, office, lobby).
    with_background = [p for p in usable if not p.get("is_greenscreen")]
    usable = with_background or usable
    if sex in ("female", "male"):
        usable = [p for p in usable if p.get("gender") == sex]
    if not usable:
        raise AvatarError(f"D-ID has no stock presenter for sex '{sex}'.")
    # D-ID has the same actor in several outfits ("Adam" x12), so a face counts as
    # used by its actor's name too. Reuse only when every face is taken.
    used_people = {_person(p.get("name")) for p in presenters if p.get("presenter_id") in used}
    fresh = (
        [p for p in usable if p["presenter_id"] not in used and _person(p.get("name")) not in used_people]
        or [p for p in usable if p["presenter_id"] not in used]
        or usable
    )
    fresh.sort(key=lambda p: p["presenter_id"])
    index = int(hashlib.sha256(seed.encode()).hexdigest(), 16) % len(fresh)
    return fresh[index]


def allowed_domains() -> list[str]:
    origins = _env("DID_ALLOWED_DOMAINS") or os.environ.get("FRONTEND_ORIGINS", "http://localhost:3000")
    return [origin.strip() for origin in origins.split(",") if origin.strip()]


_create_lock = threading.Lock()


def ensure_avatar(store: AvatarStore, scenario: dict[str, Any]) -> dict[str, Any]:
    """Return the scenario's avatar, creating the D-ID agent and client key if it has none."""
    scenario_id = scenario["id"]
    with _create_lock:
        existing = store.get(scenario_id)
        if existing:
            return existing

        sex = scenario.get("sex") or "unknown"
        group = age_group(scenario.get("age"), scenario.get("ageBand"))
        used = {a.get("presenter_id") for a in store.all().values()}
        # A presenter pinned in .env wins, but only while no other case uses it:
        # every case keeps its own face.
        preferred = preferred_presenter_id(sex, presenter_group(scenario.get("age"), scenario.get("ageBand")))
        if preferred and preferred not in used:
            presenter = {"presenter_id": preferred, "name": None}
        else:
            presenter = pick_presenter(list_presenters(), sex, used, scenario_id)
        voice_id = pick_voice(sex, group)

        agent_id = create_agent(f"A.V.E. {scenario['patientName']} ({scenario_id})", presenter["presenter_id"], voice_id)
        try:
            client_key = create_client_key(agent_id, allowed_domains())
        except AvatarError:
            delete_agent_quietly(agent_id)
            raise

        avatar = {
            "agent_id": agent_id,
            "client_key": client_key,
            "presenter_id": presenter["presenter_id"],
            "presenter_name": presenter.get("name"),
            "voice_id": voice_id,
            "created_at": datetime.now(timezone.utc).isoformat(),
        }
        store.save(scenario_id, avatar)
        return avatar


def delete_agent_quietly(agent_id: str) -> None:
    try:
        delete_agent(agent_id)
    except AvatarError:
        pass


# ---------------------------------------------------------------------------
# CLI


def main() -> None:
    from dotenv import load_dotenv

    load_dotenv(BACKEND_DIR / ".env")
    from .cases import CaseRepository

    parser = argparse.ArgumentParser(description="Create one D-ID avatar per playable case.")
    parser.add_argument("--list", action="store_true", help="show saved avatars")
    parser.add_argument("--presenters", action="store_true", help="list D-ID stock presenters")
    parser.add_argument("--fix-embed", action="store_true", help="turn on embed for every saved agent")
    parser.add_argument("--voices", metavar="PROVIDER", help="list D-ID's voices of a provider, e.g. elevenlabs")
    parser.add_argument("--set-voice", nargs="+", metavar=("CASE", "PROVIDER"),
                        help="CASE elevenlabs VOICE_ID, or CASE microsoft to use the agent's own voice")
    args = parser.parse_args()

    store = AvatarStore()
    if args.voices:
        for voice in list_voices(args.voices):
            print(f"{voice.get('id')}  {voice.get('gender') or '-'}  {voice.get('name')}")
        return
    if args.set_voice:
        scenario_id, provider, *rest = args.set_voice + [""] * (2 - len(args.set_voice))
        avatar = store.get(scenario_id)
        if not avatar:
            parser.error(f"{scenario_id} has no avatar; see --list.")
        if provider == "microsoft":
            avatar.pop("tts", None)
        elif provider == "elevenlabs" and rest and rest[0]:
            avatar["tts"] = {"provider": "elevenlabs", "voice_id": rest[0], "source": "manual"}
        else:
            parser.error("use: --set-voice CASE elevenlabs VOICE_ID, or --set-voice CASE microsoft")
        store.save(scenario_id, avatar)
        print(f"{scenario_id} speaks with {tts_voice(avatar)}")
        return

    if args.fix_embed:
        for scenario_id, avatar in store.all().items():
            try:
                enable_embed(avatar["agent_id"])
                print(f"embed on: {scenario_id} ({avatar['agent_id']})")
            except AvatarError as error:
                print(f"failed {scenario_id}: {error}")
        return
    if args.list:
        for scenario_id, avatar in store.all().items():
            tts = tts_voice(avatar) or {}
            print(f"{scenario_id}: agent {avatar['agent_id']}, presenter {avatar.get('presenter_name') or avatar['presenter_id']}, voice {tts.get('provider')} {tts.get('voice_id')}")
        return
    if args.presenters:
        for p in list_presenters():
            print(f"{p.get('presenter_id')}  {p.get('gender')}  {p.get('name') or ''}")
        return

    for scenario in CaseRepository(avatars=store).list_scenarios():
        if store.get(scenario["id"]):
            print(f"skip {scenario['id']}: has an avatar")
            continue
        try:
            avatar = ensure_avatar(store, scenario)
            print(f"created {scenario['id']}: agent {avatar['agent_id']} ({avatar.get('presenter_name') or avatar['presenter_id']}, {avatar['voice_id']})")
        except AvatarError as error:
            print(f"failed {scenario['id']}: {error}")


if __name__ == "__main__":
    main()
