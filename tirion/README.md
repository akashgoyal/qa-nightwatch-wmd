# Tirion remediation contract

Omega sends a task only when the Investigator reports a failed, repeatable `code_regression` test with concrete reproduction steps and an exact 40-character deployment SHA. The task shape is defined in [`remediation-task.schema.json`](remediation-task.schema.json). The headless CLI result is constrained by [`remediation-result.schema.json`](remediation-result.schema.json).

Omega invokes the installed Tirion CLI with `--cd`, `--mode build`, `--prompt -`, `--format result-json`, `--output-schema @…`, one schema retry, and `--prompt-permission-mode fail-on-ask`. The prompt is [`prompts/fix-qa-regression.md`](prompts/fix-qa-regression.md). The watcher’s read-only `GITHUB_TOKEN` is removed from Tirion’s child environment; configure GitHub write access separately. CLI output and diagnostics are secret-redacted before workflow logging.

A clean checkout at `TIRION_WORKSPACES_ROOT/<owner>/<repository>` must match the deployed SHA. Tirion must reproduce first, add a regression test, run application tests and SonarQube, then open a separate branch/PR. Omega treats pending required checks or approvals as `awaiting_checks` and never merges. An interrupted invocation is not automatically repeated because a branch/PR may already exist.
