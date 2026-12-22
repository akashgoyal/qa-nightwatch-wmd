import pytest

from app.main import create_app


def application_payload(score=690):
    return {
        "applicant_name": "Ava Chen",
        "annual_income": 72000,
        "requested_amount": 12000,
        "credit_score": score,
        "documents": ["identity", "income"],
    }


def submit(client, score=690):
    response = client.post("/applications", json=application_payload(score))
    assert response.status_code == 201
    return response.json()["application_id"]


def test_health_and_missing_application_api_responses(client):
    assert client.get("/health").json() == {"status": "ok"}
    assert client.post("/applications/999/eligibility").status_code == 404
    assert client.post("/applications/999/approval").status_code == 404


def test_submission_returns_new_application_id(client):
    response = client.post("/applications", json=application_payload())
    assert response.status_code == 201
    assert response.json()["status"] == "submitted"


def test_document_verification_rejects_unknown_document(client):
    application_id = submit(client)
    response = client.post(f"/applications/{application_id}/documents/verify", json={"verified_documents": ["identity", "passport"]})
    assert response.status_code == 400


def test_eligibility_requires_verified_documents(client):
    application_id = submit(client)
    result = client.post(f"/applications/{application_id}/eligibility")
    assert result.status_code == 200
    assert result.json()["eligible"] is False
    assert "All submitted documents must be verified" in result.json()["reasons"]


def test_fully_verified_eligible_application_can_be_approved(client):
    application_id = submit(client)
    verified = client.post(f"/applications/{application_id}/documents/verify", json={"verified_documents": ["identity", "income"]})
    assert verified.status_code == 200
    assert client.post(f"/applications/{application_id}/eligibility").json()["eligible"] is True
    approval = client.post(f"/applications/{application_id}/approval")
    assert approval.status_code == 200
    assert approval.json()["status"] == "approved"


def test_qa_config_mismatch_rejects_score_accepted_in_dev(tmp_path):
    from fastapi.testclient import TestClient
    dev = TestClient(create_app(tmp_path / "dev.sqlite3", min_credit_score=650))
    qa = TestClient(create_app(tmp_path / "qa.sqlite3", min_credit_score=720))
    for client, expected in ((dev, True), (qa, False)):
        application_id = submit(client)
        client.post(f"/applications/{application_id}/documents/verify", json={"verified_documents": ["identity", "income"]})
        result = client.post(f"/applications/{application_id}/eligibility").json()
        assert result["eligible"] is expected


@pytest.mark.qa_regression
@pytest.mark.xfail(strict=True, reason="Intentional QA regression: approval omits verified-document gate")
def test_qa_workflow_never_approves_unverified_documents(client):
    application_id = submit(client)
    verified = client.post(f"/applications/{application_id}/documents/verify", json={"verified_documents": ["identity", "income"]})
    assert verified.status_code == 200
    result = client.post(f"/applications/{application_id}/eligibility").json()
    assert result["eligible"] is True

    client.post(f"/applications/{application_id}/documents/verify", json={"verified_documents": ["identity"]})
    approval = client.post(f"/applications/{application_id}/approval")
    assert approval.json()["status"] == "rejected"
