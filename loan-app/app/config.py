from dataclasses import dataclass
import os
from pathlib import Path

DEFAULT_MIN_CREDIT_SCORE = 650

@dataclass(frozen=True)
class AppSettings:
    database_path: Path
    minimum_credit_score: int

def load_settings(database_path: str | Path | None = None, minimum_credit_score: int | None = None) -> AppSettings:
    configured_path = database_path or os.getenv("DATABASE_PATH", "./data/loans.sqlite3")
    configured_score = minimum_credit_score if minimum_credit_score is not None else int(os.getenv("MIN_CREDIT_SCORE", str(DEFAULT_MIN_CREDIT_SCORE)))
    return AppSettings(database_path=Path(configured_path), minimum_credit_score=configured_score)
