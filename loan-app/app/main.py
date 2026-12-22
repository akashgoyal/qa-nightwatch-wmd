import sqlite3
from contextlib import contextmanager
from pathlib import Path
from typing import Iterator

from fastapi import FastAPI, HTTPException

from app.api.applications import register_application_routes
from app.api.approvals import register_approval_routes
from app.api.documents import register_document_routes
from app.config import load_settings

def create_app(database_path: str | Path | None = None, min_credit_score: int | None = None) -> FastAPI:
    settings = load_settings(database_path, min_credit_score)
    db_path = settings.database_path
    db_path.parent.mkdir(parents=True, exist_ok=True)

    @contextmanager
    def connection() -> Iterator[sqlite3.Connection]:
        db = sqlite3.connect(db_path)
        db.row_factory = sqlite3.Row
        try:
            yield db
            db.commit()
        except Exception:
            db.rollback()
            raise
        finally:
            db.close()

    with connection() as db:
        db.execute(
            """CREATE TABLE IF NOT EXISTS applications (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                applicant_name TEXT NOT NULL,
                annual_income REAL NOT NULL,
                requested_amount REAL NOT NULL,
                credit_score INTEGER NOT NULL,
                documents TEXT NOT NULL,
                verified_documents TEXT NOT NULL DEFAULT '[]',
                eligible INTEGER,
                eligibility_reasons TEXT NOT NULL DEFAULT '[]',
                status TEXT NOT NULL DEFAULT 'submitted',
                approved_amount REAL
            )"""
        )

    api = FastAPI(title="Loan Approval API", version="1.0.0")
    api.state.database_path = str(db_path)
    api.state.minimum_credit_score = settings.minimum_credit_score

    def get_application(application_id: int) -> sqlite3.Row:
        with connection() as db:
            record = db.execute("SELECT * FROM applications WHERE id = ?", (application_id,)).fetchone()
        if record is None:
            raise HTTPException(status_code=404, detail="Application not found")
        return record

    @api.get("/health")
    def health() -> dict[str, str]:
        return {"status": "ok"}

    register_application_routes(api, connection, get_application, settings.minimum_credit_score)
    register_document_routes(api, connection, get_application)
    register_approval_routes(api, connection, get_application)
    return api

app = create_app()
