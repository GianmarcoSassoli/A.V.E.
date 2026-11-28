"""Environment-backed service configuration."""

from dataclasses import dataclass
import os


@dataclass(frozen=True)
class Settings:
    frontend_origins: frozenset[str]
    max_request_bytes: int = 16_384
    max_case_json_bytes: int = 1_048_576
    max_upload_bytes: int = 15 * 1_048_576

    @classmethod
    def from_environment(cls) -> "Settings":
        origins = os.getenv("FRONTEND_ORIGINS", "http://localhost:3000")
        return cls(
            frontend_origins=frozenset(
                origin.strip() for origin in origins.split(",") if origin.strip()
            )
        )
