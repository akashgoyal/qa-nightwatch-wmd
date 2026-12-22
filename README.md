# QA Night Watch

A Node.js project built with Omega that watches successful, exact-commit QA deployments of GitHub pull requests overnight. Two Omega agents investigate business workflow risk and return a structured, evidence-backed diagnosis. When that diagnosis contains a reproducible application regression, the Omega runtime creates a remediation task and invokes Tirion's supported headless CLI; only Tirion may edit application code, run the fix and regression test, run SonarQube, and propose a separate PR. Omega agents never edit application source, push code, or create PRs. Remediation PRs are never merged automatically.

## Design

- **QA Deployment Watcher** discovers successful QA deployments for the current PR head SHA, reads the matching PR diff, retrieves SonarQube issues in the PR's new-code period, prioritizes at most five relevant issues, maps affected workflows, and selects tests from the QA catalog.
- **Business Workflow Regression Investigator** receives the Watcher's selection through Omega's native `omega_handoff`, executes those tests against the deployment's actual `environment_url`, captures timestamped HTTP logs and failure evidence, and returns a schema-validated diagnosis classified as code regression, configuration, environment, no regression, or inconclusive.
- **Crash recovery** atomically checkpoints deployment processing in `omega/checkpoint/runtime/checkpoint.json` and stores Omega workflow checkpoints in `omega/checkpoint/runtime/omega-workflows.json`. A restarted process resumes an incomplete investigation from Omega's last saved workflow step; completed deployments are skipped. Tirion task IDs and results are checkpointed too; an interrupted Tirion invocation is not automatically repeated because it may already have created a branch or PR. Omega performs agent routing and tool execution—there is no custom LLM orchestration loop.
- **Audit trail** writes timestamped JSONL events under `runs/`, including investigation start, structured diagnosis, remediation task creation, and Tirion's actual CLI exit/outcome, session/turn IDs, permissions, structured result, diagnostics, and elapsed time.

The durable checkpoint and scheduled-polling approach follows [cookbook 39](https://github.com/future-agi/omega/tree/main/examples/cookbook/39-crash-safe-workflow) and [cookbook 41](https://github.com/future-agi/omega/tree/main/examples/cookbook/41-nightly-scheduled-agent); native agent handoff follows [cookbook 45](https://github.com/future-agi/omega/tree/main/examples/cookbook/45-triage-handoff-desk). The scheduler polls continuously; run it under a supervisor or schedule it for the desired overnight window.

## Repository layout

- `loan-app/` contains the sample FastAPI application, split API/services, environment examples, and unit/integration tests.
- `omega/agents/`, `workflows/`, `tools/`, `config/`, `memory/`, `checkpoint/`, `src/`, and `tests/` contain the Omega runtime by responsibility.
- `tirion/` contains the remediation task/result schemas and the prompt used by the headless CLI integration.
- `.github/workflows/` separates loan-app CI, SonarQube analysis, and exact-SHA QA preview deployment.
- `docs/`, `scripts/`, `runs/`, and `reports/` hold operator guidance, runnable helpers, and output locations.

## Requirements and setup

Architecture, setup, and the demo walkthrough are split into [`docs/architecture.md`](docs/architecture.md), [`docs/setup.md`](docs/setup.md), and [`docs/demo-script.md`](docs/demo-script.md). The sample morning report is [`docs/sample-morning-report.md`](docs/sample-morning-report.md). Tirion's task/result contract is documented in [`tirion/README.md`](tirion/README.md).

1. Install Node.js 22.18 or later (required by the installed Omega SDK).
2. Install dependencies: `npm install`.
3. Copy `.env.example` to `.env` and set `GITHUB_TOKEN` and `GITHUB_REPOSITORIES`. The GitHub token needs read access to PRs, deployments, deployment statuses, and changed-file patches.
4. Set `OMEGA_MODEL` and the matching model-provider API key, plus `SONAR_HOST_URL` and `SONAR_TOKEN` for PR new-code findings. Set `SONAR_PROJECT_KEY` (default `akashgoyal_qa-nightwatch-wmd`). Missing Sonar credentials are reported as unavailable evidence, not treated as zero findings.
5. For runtime remediation, install the Tirion CLI and configure its model/provider. Set `TIRION_WORKSPACES_ROOT` to an absolute directory containing checkouts at `<owner>/<repository>` (for example, `<root>/future-agi/omega`). The target checkout must be clean and at the exact deployed SHA; Omega blocks the invocation otherwise. `TIRION_CLI` optionally overrides the executable name/path. Tirion runs with `--mode build`, `--format result-json`, a structured output schema, and `--prompt-permission-mode fail-on-ask`.
6. Configure GitHub write access separately in Tirion/`gh` for branch and PR creation, and ensure Tirion can run the target project's SonarQube analysis. The watcher’s `GITHUB_TOKEN` is read-only and is deliberately removed from Tirion's child environment. The CLI does not approve permission prompts: pre-authorized Tirion workspace rules must permit the needed operations, or the remediation stops and reports the actual blocked outcome. Do not add broad allow rules just to make automation pass.
7. Set `QA_ENVIRONMENT` to the deployment environment used by your workflow. The default `qa` also matches per-PR `qa-pr-*` environments. Set `QA_PR_LABEL` if only labeled PRs should be watched.
8. Start the long-running watcher with `npm start`. Stop cleanly with Ctrl-C or SIGTERM. State is kept in `omega/checkpoint/runtime/`; timestamped evidence and structured handoff logs are kept in `runs/`. Tirion is limited to 30 minutes per invocation.

The watcher requires no write-capable GitHub permissions. Do not put a real token in source control. `.env` is ignored by Git.

## Overnight operations

The process polls continuously at `POLL_INTERVAL_SECONDS` (minimum 30). If it is restarted, it resumes from the checkpoint. Run it under a process supervisor (systemd, launchd, or a container restart policy) to span host restarts. `NIGHT_START` and `NIGHT_END` are documented planning hints for an external scheduler; they are not used by the polling process itself.

Only successful deployments with an available QA URL enter the agent workflow. Non-success terminal deployment states are checkpointed and logged; successful states missing a URL are retried on later polls. The `tirion-qa-investigation` report contains the structured diagnosis and remediation outcome. When eligible, `tirion.remediation.task_created` logs the repository, exact commit, QA URL, reproduction steps, and failure evidence; `tirion.remediation.execution` logs the real Tirion CLI result. A PR is considered complete only after application tests and SonarQube pass, required PR checks pass, and applicable approvals are satisfied; the workflow never merges it. If the process is interrupted after launching Tirion, the task is marked interrupted and is not automatically relaunched, to avoid duplicate branches/PRs; inspect the logged session and GitHub state before any manual recovery.

## Quality checks

- `npm test` runs persistence, timestamped logging, deployment/Sonar checks, native handoff tests, and (when FastAPI/uvicorn test dependencies are installed) the complete workflow against the intentional sample-app regression.
- `npm run lint` runs Node's syntax checker across project JavaScript.
- `sonar-project.properties` configures source/test paths and excludes generated state and logs. Run your organization's SonarQube scanner in CI with its server credentials supplied by CI; no Sonar server credentials are stored in this project.

## Safety and limitations

- GitHub API rate limits apply; deployments are read through the GitHub REST API.
- The state is local JSON and is suitable for a single process/host. Use a shared transactional store plus locking for multiple replicas.
- A failed QA test is a triage signal, not proof of a business regression. Omega creates a remediation task only for a code-regression diagnosis with a failed test, concrete reproduction steps, and a valid 40-character commit SHA. Tirion must reproduce before changing code; otherwise it returns without a branch or PR.
- Tirion requires a clean exact-SHA local checkout. An interrupted Tirion call is not retried automatically; review the result/session and GitHub state before recovery. A successful invocation does not merge its PR.
- Deployment selection uses the PR number in the deployment payload or the `refs/pull/<number>/head` ref. Adapt this filter if your deployment workflow records PR metadata differently.

## GitHub Actions PR validation and QA deployment

`.github/workflows/deploy-qa-preview.yml` runs for opened, edited, reopened, ready-for-review, and synchronized PRs. It checks out the exact PR head SHA, runs the Node watcher tests/syntax checks and the loan app's pytest suite, performs SonarQube analysis, and builds/pushes `loan-app` as a GHCR image tagged with that exact SHA. Fork PRs are tested without secrets, but cannot publish an image or deploy using repository credentials under this secure default.

For a same-repository PR, the workflow registers a GitHub Deployment with `ref` equal to the tested SHA and an environment named `qa-pr-<number>`. It SSHes to the configured host with strict known-host verification, pulls the SHA-tagged image, and runs one container and one persistent Docker volume per PR. The host port is `QA_PORT_BASE + PR number` (default base: `20000`); the workflow waits for `/health` before marking the GitHub Deployment `success`, or marks it `failure` if deployment/health validation fails. Deployment status events and workflow results refer to the same exact SHA; a JSON record and a workflow summary preserve the PR number, SHA, deployment ID, URL, status, and timestamps.

### GitHub Actions secrets and variables

Set these repository or organization Actions secrets:

- `SONAR_HOST_URL`: base URL of the SonarQube server.
- `SONAR_TOKEN`: project analysis token with permission to analyze `akashgoyal_qa-nightwatch-wmd`.
- `QA_SSH_HOST`: trusted, externally reachable QA Docker host name or address.
- `QA_SSH_USER`: dedicated SSH user that can manage Docker containers and volumes on that host (Docker-group membership grants root-equivalent access; use a dedicated host/user and protect the key accordingly).
- `QA_SSH_PRIVATE_KEY`: private key for that user.
- `QA_SSH_KNOWN_HOSTS`: verified `known_hosts` line(s) for the QA host. Obtain and verify the host key out-of-band; do not blindly trust an unverified `ssh-keyscan` result.
- `QA_REGISTRY_USER`: GitHub user or machine identity for pulling the private GHCR image.
- `QA_REGISTRY_TOKEN`: read-only `read:packages` token for the image/package. The token is sent only over the pinned SSH connection to run `docker login --password-stdin` on the QA host; it is not printed in the workflow log.

`GITHUB_TOKEN` is provided by Actions. Workflow permissions are limited to `contents: read`, `packages: write`, `pull-requests: read`, and `deployments: write`.

Set these Actions variables:

- `QA_BASE_URL_TEMPLATE`: public URL template containing `{port}`, e.g. `http://qa.example.com:{port}`. The host/network must route the allocated ports to this Docker host; if you use a reverse proxy/TLS, configure it to route each port to the corresponding container and use the externally reachable URL template.
- `QA_PORT_BASE`: optional numeric base port, default `20000`. Reserve the resulting `QA_PORT_BASE + PR number` range in the host firewall. Values outside 1024–65535 fail safely.
- `QA_SSH_PORT`: optional SSH port, default `22`.

The QA host must have Docker installed, allow the SSH user to operate Docker, be able to pull from GHCR, and permit inbound access to the allocated QA ports. The deploy script starts the sample in QA mode (`MIN_CREDIT_SCORE=720`) and gives each PR a persistent, isolated volume. Set SonarQube project key `akashgoyal_qa-nightwatch-wmd` and the Sonar URL/token secrets before merging the workflow. `omega/tools/github-deployments.ts` stores run metadata under `runs/deployments/` and the workflow uploads that JSON record as a 30-day artifact.

The existing Omega watcher recognizes `qa-pr-*` environments even when `QA_ENVIRONMENT=qa`, and only processes deployments whose API `sha`/payload commit SHA equals the current PR head SHA. This prevents stale validation results from being attributed to a later commit.

## QA Night Watch sample target

[`loan-app/`](loan-app/README.md) is a separate FastAPI loan-approval sample for exercising overnight QA deployments. It has SQLite-backed submission, document verification, eligibility and approval workflows; Docker DEV/QA configs; and documented intentional QA regression and config mismatch scenarios. Run it from `loan-app/` as described in that README.
