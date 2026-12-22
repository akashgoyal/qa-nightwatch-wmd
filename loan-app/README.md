# Loan Approval sample application

A minimal FastAPI and SQLite service with four workflows: customer application submission, document verification, eligibility evaluation, and loan approval. It is intended as a deployment target for the Omega QA Night Watch sample.

## Run with Docker

From this directory:

```sh
docker compose up --build
```

By default Compose loads `.env.dev.example`. The API is available at `http://localhost:8000`; API docs are at `/docs`. For QA use:

```sh
APP_CONFIG=.env.qa.example docker compose up --build
```

SQLite files are stored on the named `loan-data` volume. DEV and QA select different DB filenames to avoid cross-environment contamination.

## API workflow

1. `POST /applications` with `applicant_name`, `annual_income`, `requested_amount`, `credit_score`, and a list of required `documents`.
2. `POST /applications/{id}/documents/verify` with `verified_documents`.
3. `POST /applications/{id}/eligibility` to persist eligibility and reasons.
4. `POST /applications/{id}/approval` to approve or reject.

Example:

```sh
curl -X POST localhost:8000/applications -H 'content-type: application/json' \
  -d '{"applicant_name":"Ava Chen","annual_income":72000,"requested_amount":12000,"credit_score":690,"documents":["identity","income"]}'
```

## Tests

Install `requirements.txt` into a virtual environment, then run `pytest`. Tests cover basic policy/API behavior and business workflow paths. The intentional regression is marked `xfail(strict=True)` so the normal suite exits successfully while making the failure visible. To make the regression a hard failure for an incident/reproduction check:

```sh
pytest -m qa_regression --runxfail -q
```

The QA mismatch test verifies that a 690-score application qualifies in DEV but is rejected in QA because `.env.qa.example` sets `MIN_CREDIT_SCORE=720` while DEV and the sample policy use 650.

## Reproduce intentional QA failures

### Regression: approval trusts stale eligibility after re-verification

Run the normal workflow, verify all documents, and evaluate the application as eligible. Then re-verify documents with only `identity` present (the QA check has flagged `income` as unverified) and request approval. Approval must be blocked, but the implementation trusts the stale eligibility flag and approves. The regression is in `app/api/approvals.py`: it does not recheck current document verification.

```sh
pytest -m qa_regression --runxfail -q
```

Expected failure: `test_qa_workflow_never_approves_unverified_documents` observes `approved` rather than the expected `rejected` after document reverification invalidates one required document. Basic unit tests pass because their approval case uses current, fully verified documents and has no post-evaluation change.

### QA configuration mismatch

Run the same credit score (690) under both configs. DEV uses a minimum score of 650 and passes; QA uses 720 and fails, despite the sample policy threshold of 650.

```sh
APP_CONFIG=.env.dev.example docker compose up --build -d
# Submit a score-690 application, verify its documents, then POST /eligibility: eligible=true.
docker compose down
APP_CONFIG=.env.qa.example docker compose up --build -d
# Repeat the same payload: POST /eligibility returns eligible=false for credit score.
```

To review the mismatch without Docker, set `MIN_CREDIT_SCORE=650` for DEV or `MIN_CREDIT_SCORE=720` for QA when launching Uvicorn. Fixing the mismatch means aligning QA with the intended policy or explicitly documenting a different QA policy.

The QA-only regression is intentionally retained as a target for agents to detect; do not treat this sample as a production lending system.
