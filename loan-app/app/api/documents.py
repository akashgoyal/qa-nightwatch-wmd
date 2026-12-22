import json
import sqlite3
from collections.abc import Callable
from typing import ContextManager

from fastapi import FastAPI, HTTPException
from pydantic import BaseModel

from app.services.document_verification import validated_verified_documents

class DocumentVerification(BaseModel):
    verified_documents: list[str]

def register_document_routes(api: FastAPI, connection: Callable[[], ContextManager[sqlite3.Connection]], get_application: Callable[[int], sqlite3.Row]) -> None:
    @api.post("/applications/{application_id}/documents/verify")
    def verify_documents(application_id: int, verification: DocumentVerification) -> dict[str, object]:
        record = get_application(application_id)
        required = set(json.loads(record["documents"]))
        try:
            supplied = validated_verified_documents(required, set(verification.verified_documents))
        except ValueError as error:
            raise HTTPException(status_code=400, detail=str(error)) from error
        with connection() as db:
            db.execute("UPDATE applications SET verified_documents = ? WHERE id = ?", (json.dumps(supplied), application_id))
        return {"application_id": application_id, "verified_documents": supplied}
