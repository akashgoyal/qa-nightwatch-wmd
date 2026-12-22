from app.config import DEFAULT_MIN_CREDIT_SCORE

def eligibility_decision(
    credit_score: int,
    annual_income: float,
    requested_amount: float,
    required_documents: set[str],
    verified_documents: set[str],
    minimum_score: int = DEFAULT_MIN_CREDIT_SCORE,
) -> list[str]:
    reasons = []
    if credit_score < minimum_score:
        reasons.append(f"Credit score must be at least {minimum_score}")
    if annual_income < requested_amount * 0.25:
        reasons.append("Annual income is insufficient for the requested amount")
    if not required_documents.issubset(verified_documents):
        reasons.append("All submitted documents must be verified")
    return reasons
