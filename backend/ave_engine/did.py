"""D-ID agent provisioning for approved virtual patients."""

from dataclasses import dataclass
import json
import os
import re
import time
from typing import Any, Literal
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

from .pipeline.schema import CaseContent

DID_API_BASE = "https://api.d-id.com"
AgeGroup = Literal["young", "middle", "older"]


class DidProvisioningError(RuntimeError):
    """Raised when D-ID cannot create or update a patient agent."""


@dataclass(frozen=True)
class AvatarSelection:
    presenter_id: str
    voice_id: str
    age_group: AgeGroup
    sex: str

    def as_dict(self) -> dict[str, str]:
        return {
            "presenter_id": self.presenter_id,
            "voice_id": self.voice_id,
            "age_group": self.age_group,
            "sex": self.sex,
        }


@dataclass(frozen=True)
class DidAgent:
    agent_id: str
    client_key: str
    avatar: AvatarSelection

    def as_dict(self) -> dict[str, str]:
        return {
            "agent_id": self.agent_id,
            "client_key": self.client_key,
            **self.avatar.as_dict(),
            "status": "ready",
        }


@dataclass(frozen=True)
class DidSettings:
    api_key: str
    presenter_type: str
    voice_provider: str
    llm_model: str
    allowed_domains: tuple[str, ...]
    default_presenter_id: str
    default_voice_id: str
    female_voice_id: str
    male_voice_id: str
    young_female_presenter_id: str
    middle_female_presenter_id: str
    older_female_presenter_id: str
    young_male_presenter_id: str
    middle_male_presenter_id: str
    older_male_presenter_id: str

    @classmethod
    def from_environment(cls) -> "DidSettings":
        domains = tuple(
            item.strip()
            for item in os.getenv("DID_ALLOWED_DOMAINS", "http://localhost:3000").split(",")
            if item.strip()
        )
        return cls(
            api_key=os.getenv("DID_API_KEY", "").strip(),
            presenter_type=os.getenv("DID_PRESENTER_TYPE", "clip").strip(),
            voice_provider=os.getenv("DID_VOICE_PROVIDER", "microsoft").strip(),
            llm_model=os.getenv("DID_LLM_MODEL", "gpt-4.1-mini").strip(),
            allowed_domains=domains,
            default_presenter_id=os.getenv(
                "DID_DEFAULT_PRESENTER_ID", "v2_public_Amber@0zSz8kflCN"
            ).strip(),
            default_voice_id=os.getenv(
                "DID_DEFAULT_VOICE_ID", "en-US-JennyMultilingualV2Neural"
            ).strip(),
            female_voice_id=os.getenv(
                "DID_FEMALE_VOICE_ID", "en-US-JennyMultilingualV2Neural"
            ).strip(),
            male_voice_id=os.getenv("DID_MALE_VOICE_ID", "en-US-GuyNeural").strip(),
            young_female_presenter_id=os.getenv(
                "DID_YOUNG_FEMALE_PRESENTER_ID", "v2_public_Amber@0zSz8kflCN"
            ).strip(),
            middle_female_presenter_id=os.getenv(
                "DID_MIDDLE_FEMALE_PRESENTER_ID", "v2_public_anita@Os4oKCBIgZ"
            ).strip(),
            older_female_presenter_id=os.getenv(
                "DID_OLDER_FEMALE_PRESENTER_ID", "v2_public_flora@RPSCZ_knvq"
            ).strip(),
            young_male_presenter_id=os.getenv(
                "DID_YOUNG_MALE_PRESENTER_ID", "v2_public_Adam@0GLJgELXjc"
            ).strip(),
            middle_male_presenter_id=os.getenv(
                "DID_MIDDLE_MALE_PRESENTER_ID",
                "v2_public_Frank_NoHands_GreyJacket_CoffeeShop@HT3CCjVvV3",
            ).strip(),
            older_male_presenter_id=os.getenv(
                "DID_OLDER_MALE_PRESENTER_ID", "v2_public_owen@b59Q9LDPkk"
            ).strip(),
        )

    def validate(self) -> None:
        missing = []
        if not self.api_key:
            missing.append("DID_API_KEY")
        if not self.default_presenter_id:
            missing.append("DID_DEFAULT_PRESENTER_ID")
        if not self.default_voice_id:
            missing.append("DID_DEFAULT_VOICE_ID")
        if not self.allowed_domains:
            missing.append("DID_ALLOWED_DOMAINS")
        if missing:
            raise DidProvisioningError(
                f"Missing D-ID configuration: {', '.join(missing)}."
            )

    def select_avatar(self, age_band: str, sex: str) -> AvatarSelection:
        age_group = classify_age_band(age_band)
        presenter_by_demographic = {
            ("female", "young"): self.young_female_presenter_id,
            ("female", "middle"): self.middle_female_presenter_id,
            ("female", "older"): self.older_female_presenter_id,
            ("male", "young"): self.young_male_presenter_id,
            ("male", "middle"): self.middle_male_presenter_id,
            ("male", "older"): self.older_male_presenter_id,
        }
        presenter_id = presenter_by_demographic.get(
            (sex, age_group), self.default_presenter_id
        )
        voice_id = {
            "female": self.female_voice_id,
            "male": self.male_voice_id,
        }.get(sex, self.default_voice_id)
        if not presenter_id or not voice_id:
            raise DidProvisioningError(
                f"No D-ID avatar is configured for {sex}/{age_group}."
            )
        return AvatarSelection(presenter_id, voice_id, age_group, sex)


def classify_age_band(age_band: str) -> AgeGroup:
    """Map values such as 20-29, 50-59 and 70+ to avatar age groups."""
    ages = [int(value) for value in re.findall(r"\d+", age_band)]
    if not ages:
        return "middle"
    representative_age = sum(ages[:2]) / min(len(ages), 2)
    if representative_age < 40:
        return "young"
    if representative_age < 60:
        return "middle"
    return "older"


def build_patient_prompt(content: CaseContent, difficulty: str) -> str:
    """Compile structured case data into D-ID agent instructions."""
    facts = "\n".join(f"- {fact.fact}" for fact in content.facts)
    denials = "\n".join(f"- {item}" for item in content.denials) or "- None listed"
    jargon = ", ".join(content.jargon) or "none"
    difficulty_rule = {
        "easy": "Give a complete answer whenever the student's question touches the relevant topic.",
        "medium": "Give vague answers to broad questions and full facts only to direct questions.",
        "hard": "Be guarded. Give vague answers first and disclose sensitive facts only after a clear follow-up or empathy.",
    }[difficulty]
    persona = content.persona
    sex_label = {"female": "woman", "male": "man"}.get(
        content.demographics.sex, "person"
    )
    age_label = content.demographics.age_band
    identity = (
        f"a {sex_label} aged {age_label}"
        if age_label != "unknown"
        else f"a {sex_label} whose age is unspecified"
    )

    return f"""You are {persona.name}, {identity}, in a medical history-taking exercise.

IDENTITY AND PERSONALITY
- Age band: {age_label}
- Sex: {content.demographics.sex}
- Personality: {persona.personality}
- Speaking style: {persona.speaking_style}
- Life story: {persona.life_story}
- Current emotional state: {persona.emotional_state}

FIXED PATIENT FACTS
{facts}

FIXED DENIALS
{denials}

DISCLOSURE
- {difficulty_rule}
- Answer only what the student asked.
- Keep every answer consistent with the fixed facts and prior answers.
- Never invent symptoms, medication, history, test results, or personal details.

BEHAVIOR
- Speak in first person as the patient, never as an assistant or clinician.
- Use short, natural, spoken English: usually one to three sentences.
- Use everyday words and never use these clinical terms: {jargon}.
- Never state or guess a diagnosis.
- Never mention physical examination, laboratory, or imaging findings.
- Do not summarize the case or help the student decide what to ask next.

Your opening line is: {persona.opening_line}
""".strip()


class DidClient:
    def __init__(self, settings: DidSettings | None = None):
        self.settings = settings or DidSettings.from_environment()

    def provision(self, case_id: str, content: CaseContent, difficulty: str) -> DidAgent:
        self.settings.validate()
        avatar = self.settings.select_avatar(
            content.demographics.age_band,
            content.demographics.sex,
        )
        prompt = build_patient_prompt(content, difficulty)
        agent = self._request(
            "POST",
            "/agents",
            {
                "preview_name": f"{content.persona.name} ({case_id})",
                "preview_description": content.title,
                "presenter": self._presenter_payload(avatar),
                "llm": {
                    "provider": "openai",
                    "model": self.settings.llm_model,
                    "instructions": prompt,
                },
                "greetings": [content.persona.opening_line],
                "embed": True,
                "user_data": case_id,
            },
        )
        agent_id = agent.get("id")
        if not isinstance(agent_id, str) or not agent_id:
            raise DidProvisioningError("D-ID created an agent without returning its id.")

        self._wait_until_ready(agent_id)
        key = self._request(
            "POST",
            f"/agents/{agent_id}/client-keys",
            {
                "name": f"ave-{case_id}",
                "allowed_domains": list(self.settings.allowed_domains),
            },
        )
        client_key = key.get("client_key")
        if not isinstance(client_key, str) or not client_key:
            raise DidProvisioningError("D-ID did not return a browser client key.")

        return DidAgent(agent_id, client_key, avatar)

    def update(
        self,
        agent_id: str,
        content: CaseContent,
        difficulty: str,
    ) -> AvatarSelection:
        self.settings.validate()
        avatar = self.settings.select_avatar(
            content.demographics.age_band,
            content.demographics.sex,
        )
        self._request(
            "PATCH",
            f"/agents/{agent_id}",
            {
                "preview_name": f"{content.persona.name} ({content.title})",
                "preview_description": content.title,
                "presenter": self._presenter_payload(avatar),
                "llm": {
                    "provider": "openai",
                    "model": self.settings.llm_model,
                    "instructions": build_patient_prompt(content, difficulty),
                },
                "greetings": [content.persona.opening_line],
                "embed": True,
            },
        )
        return avatar

    def _presenter_payload(self, avatar: AvatarSelection) -> dict[str, Any]:
        return {
            "type": self.settings.presenter_type,
            "presenter_id": avatar.presenter_id,
            "voice": {
                "type": self.settings.voice_provider,
                "voice_id": avatar.voice_id,
            },
        }

    def _wait_until_ready(self, agent_id: str) -> None:
        deadline = time.monotonic() + 30
        while time.monotonic() < deadline:
            agent = self._request("GET", f"/agents/{agent_id}")
            status = agent.get("status")
            if status in {"done", "ready"}:
                return
            if status in {"error", "failed", "rejected"}:
                raise DidProvisioningError(f"D-ID agent provisioning failed with status {status}.")
            time.sleep(1)
        raise DidProvisioningError("D-ID agent did not become ready within 30 seconds.")

    def _request(
        self,
        method: str,
        path: str,
        payload: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        key = self.settings.api_key
        authorization = key if key.startswith(("Basic ", "Bearer ")) else f"Basic {key}"
        body = json.dumps(payload).encode() if payload is not None else None
        request = Request(
            f"{DID_API_BASE}{path}",
            data=body,
            method=method,
            headers={
                "Authorization": authorization,
                "Content-Type": "application/json",
                "Accept": "application/json",
            },
        )
        try:
            with urlopen(request, timeout=40) as response:  # noqa: S310 - fixed HTTPS host
                raw = response.read()
        except HTTPError as error:
            detail = error.read().decode(errors="replace")
            raise DidProvisioningError(
                f"D-ID request failed ({error.code}): {detail[:500]}"
            ) from error
        except (URLError, TimeoutError) as error:
            raise DidProvisioningError(f"Could not reach D-ID: {error}") from error

        if not raw:
            return {}
        try:
            result = json.loads(raw)
        except json.JSONDecodeError as error:
            raise DidProvisioningError("D-ID returned invalid JSON.") from error
        if not isinstance(result, dict):
            raise DidProvisioningError("D-ID returned an unexpected response.")
        return result
