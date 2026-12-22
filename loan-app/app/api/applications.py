import json
import sqlite3
from collections.abc import Callable
from typing import ContextManager

from fastapi import FastAPI
from pydantic import BaseModel, Field

from app.services.eligibility import eligibility_decision

class ApplicationSubmission(BaseModel):
    applicant_name: str = Field(min_length=1, max_length=120)
    annual_income: float = Field(gt=0)
    requested_amount: float = Field(gt=0)
    credit_score: int = Field(ge=300, le=850)
    documents: list[str] = Field(min_length=1)

class EligibilityResult(BaseModel):
    application_id: int
    eligible: bool
    reasons: list[str]

def register_application_routes(api: FastAPI, connection: Callable[[], ContextManager[sqlite3.Connection]], get_application: Callable[[int], sqlite3.Row], minimum_score: int) -> None:
    @api.post("/applications", status_code=201)
    def submit_application(application: ApplicationSubmission) -> dict[str, object]:
        with connection() as db:
            cursor = db.execute(
                "INSERT INTO applications (applicant_name, annual_income, requested_amount, credit_score, documents) VALUES (?, ?, ?, ?, ?)",
                (application.applicant_name, application.annual_income, application.requested_amount, application.credit_score, json.dumps(application.documents)),
            )
            application_id = cursor.lastrowid
        return {"application_id": application_id, "status": "submitted"}

    @api.post("/applications/{application_id}/eligibility", response_model=EligibilityResult)
    def evaluate_eligibility(application_id: int) -> EligibilityResult:
        record = get_application(application_id)
        submitted = set(json.loads(record["documents"]))
        verified = set(json.loads(record["verified_documents"]))
        reasons = eligibility_decision(record["credit_score"], record["annual_income"], record["requested_amount"], submitted, verified, minimum_score)
        is_eligible = not reasons
        with connection() as db:
            db.execute("UPDATE applications SET eligible = ?, eligibility_reasons = ? WHERE id = ?", (int(is_eligible), json.dumps(reasons), application_id))
        return EligibilityResult(application_id=application_id, eligible=is_eligible, reasons=reasons)
