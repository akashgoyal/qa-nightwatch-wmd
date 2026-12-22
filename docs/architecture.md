# Architecture

## Runtime flow

1. The scheduled deployment watcher polls configured repositories for open PRs and successful GitHub deployments that match the current PR head SHA.
2. The QA Watcher reads only that commit's PR diff, retrieves PR new-code SonarQube findings, maps changed application files to business workflows, and selects bounded tests from `omega/tools/qa-runner.ts`.
3. The Investigator validates the Watcher's test selection, executes the selected checks against the deployment URL, captures request/response evidence, and emits a structured diagnosis with reproduction steps.
4. Only a reproducible application regression creates a task matching `tirion/remediation-task.schema.json`. The Omega runtime launches Tirion's documented headless CLI in a clean exact-SHA checkout.
5. Tirion reproduces the failure, makes the smallest code fix, adds a regression test, runs application tests and SonarQube, then opens a separate PR only on passing gates. Omega records the CLI result and reports pending PR checks/approvals; it never merges.

## Module boundaries

- `omega/agents/`: non-writing Watcher and Investigator agents.
- `omega/workflows/`: durable Omega investigation and deployment polling.
- `omega/tools/`: GitHub, SonarQube, QA runner, and Tirion adapters.
- `omega/memory/schemas.ts`: diagnosis and handoff validation schemas.
- `omega/config/`: agent identifiers and polling settings.
- `omega/src/`: process entrypoint and atomic state/JSONL logging.
- `omega/checkpoint/`: ignored durable checkpoint data; never commit runtime records.
- `loan-app/`: intentionally faulty sample FastAPI application under QA observation.
- `tirion/`: remediation task/result contracts and the prompt used at runtime.

## Persistence and recovery

`DurableStore` atomically writes watcher state and appends timestamped JSONL events under `runs/`. Omega workflow checkpoints are separately stored by Omega Core. Tirion task state is keyed by a stable deployment/task ID. A crash after launching Tirion leaves an `started` record; the next pass marks it interrupted and does not blindly relaunch a potentially completed PR operation.

This project is intended for one watcher process/host. Multi-replica deployments need a shared transactional store and locking.
