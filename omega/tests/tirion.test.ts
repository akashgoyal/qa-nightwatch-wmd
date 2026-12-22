import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTirionRemediationTask, runTirionRemediation } from "../tools/tirion.ts";

const sha = "a".repeat(40);
const context = {
  repository: "future-agi/omega",
  pullRequest: { number: 39 },
  deployment: { id: 77, commitSha: sha, environment: "qa-pr-39", url: "https://qa.example.test" }
};
const diagnosis = {
  category: "code_regression",
  summary: "A submitted application is incorrectly approved.",
  rootCause: "The eligibility branch is skipped.",
  recommendedFix: "Restore eligibility validation.",
  reproductionSteps: ["Submit the QA fixture with score 600", "Observe the incorrect approval"],
  testResults: [{
    testId: "eligibility-low-score",
    passed: false,
    classification: "code_regression",
    summary: "Expected denial but received approval",
    evidence: ["HTTP 200: approved=true"],
    logs: [{ timestamp: "2025-01-01T00:00:00Z", request: { score: 600 }, response: { approved: true } }]
  }],
  prioritizedIssues: [],
  affectedWorkflows: ["loan-approval"]
};

function successfulResult(overrides = {}) {
  return {
    status: "pr_opened",
    reproduced: true,
    rootCause: "Eligibility validation was bypassed.",
    fixSummary: "Restored eligibility validation.",
    changedFiles: ["loan-app/app/api/approvals.py", "loan-app/tests/integration/test_workflows.py"],
    regressionTest: "test_low_score_is_denied",
    applicationTests: { status: "passed", command: "pytest", summary: "14 passed" },
    sonarqube: { status: "passed", summary: "Quality gate passed" },
    branch: "tirion/qa-remediation-test",
    pullRequestUrl: "https://github.com/future-agi/omega/pull/40",
    pullRequestChecks: { status: "passed", summary: "All required checks passed" },
    approvals: { status: "satisfied", summary: "Required approvals present" },
    merged: false,
    summary: "Verified remediation PR is open and unmerged.",
    ...overrides
  };
}

function fakeTirion(result, { exitCode = 0, outcome = "completed" } = {}) {
  let invocation;
  const spawnImpl = (command, args, options) => {
    invocation = { command, args, options, prompt: "" };
    const child = new EventEmitter();
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.kill = () => true;
    child.stdin.on("data", (chunk) => { invocation.prompt += chunk.toString(); });
    child.stdin.on("finish", () => setImmediate(() => {
      child.stdout.end(JSON.stringify({
        session_id: "session-1", turn_ids: ["turn-1"], outcome: { status: outcome },
        exit_code: exitCode, exit_classification: exitCode === 0 ? "success" : "permission_fail",
        permissions: [], tools: [{ name: "git", status: "completed" }], structured_output: result
      }));
      child.stderr.end();
      child.emit("close", exitCode, null);
    }));
    return child;
  };
  return { spawnImpl, getInvocation: () => invocation };
}

async function makeCheckout() {
  const root = await mkdtemp(join(tmpdir(), "omega-remediation-"));
  const checkout = join(root, "future-agi", "omega");
  await mkdir(checkout, { recursive: true });
  return { root, checkout };
}

function gitRunner(_command, args, { cwd }) {
  assert.match(cwd, /future-agi\/omega$/);
  return args[0] === "rev-parse" ? { status: 0, stdout: `${sha}\n` } : { status: 0, stdout: "" };
}

test("structured remediation tasks require a failed reproducible code-regression test", () => {
  const task = createTirionRemediationTask({ context, diagnosis });
  assert.match(task.taskId, /^qa-remediation-[a-f0-9]{16}$/);
  assert.equal(task.deployedCommitSha, sha);
  assert.deepEqual(task.reproductionSteps, diagnosis.reproductionSteps);
  assert.equal(task.failureEvidence[0].testId, "eligibility-low-score");
  assert.equal(createTirionRemediationTask({ context, diagnosis: { ...diagnosis, category: "environment" } }), null);
  assert.equal(createTirionRemediationTask({ context, diagnosis: { ...diagnosis, reproductionSteps: [] } }), null);
});

test("Tirion receives evidence via the supported headless CLI and only a fully gated open PR is complete", async () => {
  const { root } = await makeCheckout();
  const task = createTirionRemediationTask({ context, diagnosis });
  const fake = fakeTirion(successfulResult());
  try {
    const execution = await runTirionRemediation(task, { workspacesRoot: root, gitRunner, spawnImpl: fake.spawnImpl });
    const invocation = fake.getInvocation();
    assert.equal(execution.status, "completed");
    assert.equal(invocation.command, "tirion");
    assert.equal(invocation.options.env.GITHUB_TOKEN, undefined);
    const sonarHost = new URL(process.env.SONAR_HOST_URL || "https://sonarcloud.io").hostname;
    const networkHosts = [...new Set(["github.com", "api.github.com", sonarHost])].join(",");
    assert.equal(invocation.args[0], "--allow-network=" + networkHosts);
    assert.deepEqual(invocation.args.slice(1, 5), ["--cd", invocation.options.cwd, "--mode", "build"]);
    assert.ok(invocation.args.includes("result-json"));
    assert.ok(invocation.args.includes("fail-on-ask"));
    assert.match(invocation.prompt, new RegExp(sha));
    assert.match(invocation.prompt, /Submit the QA fixture with score 600/);
    assert.match(invocation.prompt, /HTTP 200: approved=true/);
    assert.match(invocation.prompt, /Do not merge the PR/);
    assert.equal(execution.cli.exitCode, 0);
    assert.equal(execution.cli.sessionId, "session-1");
    assert.deepEqual(execution.cli.structuredOutput, successfulResult());
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("pending checks or approvals remain pending and failed quality gates cannot complete", async () => {
  const { root } = await makeCheckout();
  const task = createTirionRemediationTask({ context, diagnosis });
  try {
    const pending = fakeTirion(successfulResult({ pullRequestChecks: { status: "pending", summary: "CI pending" }, approvals: { status: "pending", summary: "Review pending" } }));
    assert.equal((await runTirionRemediation(task, { workspacesRoot: root, gitRunner, spawnImpl: pending.spawnImpl })).status, "awaiting_checks");
    const failed = fakeTirion(successfulResult({ sonarqube: { status: "failed", summary: "Quality gate failed" } }));
    assert.equal((await runTirionRemediation(task, { workspacesRoot: root, gitRunner, spawnImpl: failed.spawnImpl })).status, "quality_failed");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Tirion is not launched when checkout SHA or cleanliness checks fail", async () => {
  const { root } = await makeCheckout();
  const task = createTirionRemediationTask({ context, diagnosis });
  let launches = 0;
  try {
    const mismatch = await runTirionRemediation(task, {
      workspacesRoot: root,
      gitRunner: () => ({ status: 0, stdout: `${"b".repeat(40)}\n` }),
      spawnImpl: () => { launches += 1; }
    });
    const dirty = await runTirionRemediation(task, {
      workspacesRoot: root,
      gitRunner: (_command, args) => args[0] === "rev-parse" ? { status: 0, stdout: `${sha}\n` } : { status: 0, stdout: " M app.py\n" },
      spawnImpl: () => { launches += 1; }
    });
    assert.equal(mismatch.status, "blocked");
    assert.match(mismatch.reason, /does not match deployed commit/);
    assert.match(dirty.reason, /local changes/);
    assert.equal(launches, 0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});


test("CLI non-success outcomes do not produce a successful remediation status", async () => {
  const { root } = await makeCheckout();
  const task = createTirionRemediationTask({ context, diagnosis });
  try {
    const fake = fakeTirion(successfulResult(), { exitCode: 1, outcome: "incomplete" });
    assert.equal((await runTirionRemediation(task, { workspacesRoot: root, gitRunner, spawnImpl: fake.spawnImpl })).status, "blocked");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
