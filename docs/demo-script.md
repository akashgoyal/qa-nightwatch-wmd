# Demo script: QA Night Watch remediation

This walkthrough uses the intentionally faulty loan-approval workflow. Its regression is that approval trusts a previously stored eligibility flag even after a required document is no longer verified.

1. Install dependencies and start the sample app in QA mode using the documented `.env.qa.example` configuration.
2. Run `scripts/simulate-qa-regression.sh`. It creates an eligible loan application, re-verifies only one required document, and shows that the approval endpoint returns `approved` instead of the expected `rejected`.
3. In a real deployment, open/update a same-repository PR so `deploy-qa-preview.yml` builds the exact SHA image and reports the QA URL as a GitHub Deployment.
4. Run the Omega watcher with the repository, provider, Sonar, and state settings in `.env`. Watcher/Investigator logs show the diff, selected QA checks, exact commit and failure evidence.
5. For a qualifying application regression, Omega writes a structured Tirion task. The Tirion runtime requires a clean checkout at that SHA plus preconfigured GitHub and Sonar access. Tirion must reproduce the failure before touching source, then test and scan before opening its remediation PR.
6. Review `runs/*.jsonl` and the sample morning report. A live PR remains unmerged and reports `awaiting_checks` until required checks and applicable approvals pass.

Do not claim the simulated local run is a live GitHub deployment or a completed Tirion remediation. Live execution depends on the repository checkout, QA URL, and credentials being configured.
