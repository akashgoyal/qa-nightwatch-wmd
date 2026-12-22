import sqlite3
from collections.abc import Callable
from typing import ContextManager

from fastapi import FastAPI, HTTPException
from pydantic import BaseModel

class ApprovalResult(BaseModel):
    application_id: int
    status: str
    approved_amount: float | None

def register_approval_routes(api: FastAPI, connection: Callable[[], ContextManager[sqlite3.Connection]], get_application: Callable[[int], sqlite3.Row]) -> None:
    @api.post("/applications/{application_id}/approval", response_model=ApprovalResult)
    def approve_loan(application_id: int) -> ApprovalResult:
        record = get_application(application_id)
        if record["eligible"] is None:
            raise HTTPException(status_code=409, detail="Evaluate eligibility before approval")
        if not record["eligible"]:
            with connection() as db:
                db.execute("UPDATE applications SET status = 'rejected' WHERE id = ?", (application_id,))
            return ApprovalResult(application_id=application_id, status="rejected", approved_amount=None)

        # Intentional QA regression: approval omits the fresh document-verification gate.
        with connection() as db:
            db.execute("UPDATE applications SET status = 'approved', approved_amount = requested_amount WHERE id = ?", (application_id,))
        return ApprovalResult(application_id=application_id, status="approved", approved_amount=record["requested_amount"])
