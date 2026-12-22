def validated_verified_documents(required_documents: set[str], supplied_documents: set[str]) -> list[str]:
    """Return the normalized verified set, rejecting documents not in the application."""
    if not supplied_documents.issubset(required_documents):
        raise ValueError("Cannot verify documents not submitted")
    return sorted(supplied_documents)

def all_required_documents_verified(required_documents: set[str], verified_documents: set[str]) -> bool:
    return required_documents.issubset(verified_documents)
