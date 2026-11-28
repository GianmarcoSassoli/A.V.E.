"""Environment-backed service configuration."""

from dataclasses import dataclass
import os


@dataclass(frozen=True)
class Settings:
    frontend_origins: frozenset[str]
    max_request_bytes: int = 16_384

    @classmethod
    def from_environment(cls) -> "Settings":
        origins = os.getenv("FRONTEND_ORIGINS", "http://localhost:3000")
        return cls(
            frontend_origins=frozenset(
                origin.strip() for origin in origins.split(",") if origin.strip()
            )
        )
