from app.services.eligibility import eligibility_decision
from app.services.document_verification import all_required_documents_verified, validated_verified_documents

def test_eligibility_policy_accepts_compliant_application():
    assert eligibility_decision(690, 72000, 12000, {"identity", "income"}, {"identity", "income"}) == []

def test_eligibility_policy_collects_rejection_reasons():
    reasons = eligibility_decision(620, 1000, 12000, {"identity"}, set())
    assert len(reasons) == 3

def test_document_verification_normalizes_and_checks_required_set():
    required = {"identity", "income"}
    verified = set(validated_verified_documents(required, {"income", "identity"}))
    assert verified == required
    assert all_required_documents_verified(required, verified)

def test_document_verification_rejects_unsubmitted_items():
    try:
        validated_verified_documents({"identity"}, {"passport"})
    except ValueError as error:
        assert str(error) == "Cannot verify documents not submitted"
    else:
        raise AssertionError("unsubmitted documents must be rejected")
