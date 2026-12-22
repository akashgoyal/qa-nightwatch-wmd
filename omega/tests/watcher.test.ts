import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DurableStore } from "../src/logger.ts";
import { createInvestigatorAgent, createWatcherAgent, fetchQaDeployments, QATeam } from "../workflows/deployment-watch.ts";
import { fetchPullRequestFiles } from "../tools/github.ts";
import { fetchSonarNewCodeIssues } from "../tools/sonarqube.ts";

test("durable checkpoint survives a fresh store instance", async () => {
  const directory = await mkdtemp(join(tmpdir(), "omega-qa-team-"));
  try {
    const first = new DurableStore(directory);
    await first.save({ processed: { "org/repo#1@2": { state: "failure" } }, updatedAt: "now" });
    assert.deepEqual(await new DurableStore(directory).load(), {
      processed: { "org/repo#1@2": { state: "failure" } }, updatedAt: "now"
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("each logged event gets an ISO timestamp in a timestamp-named run file", async () => {
  const directory = await mkdtemp(join(tmpdir(), "omega-qa-logs-"));
  try {
    const store = new DurableStore(directory);
    await store.log(directory, { step: "test.step", value: 1 });
    const files = await (await import("node:fs/promises")).readdir(directory);
    assert.equal(files.length, 1);
    assert.match(files[0], /^\d{4}-\d{2}-\d{2}T/);
    const [entry] = (await readFile(join(directory, files[0]), "utf8")).trim().split("\n").map(JSON.parse);
    assert.equal(entry.step, "test.step");
    assert.ok(Number.isFinite(Date.parse(entry.timestamp)));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("deployment discovery includes per-PR QA environments only for the exact current commit", async () => {
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => ({
      ok: true,
      json: async () => [
        { id: 1, environment: "qa-pr-12", payload: { pull_number: 12, commit_sha: "a".repeat(40) } },
        { id: 2, environment: "qa-pr-12", payload: { pull_number: 12, commit_sha: "b".repeat(40) } },
        { id: 3, environment: "qa-pr-13", payload: { pull_number: 13, commit_sha: "a".repeat(40) } }
      ]
    });
    const deployments = await fetchQaDeployments("org/repo", "token", 12, "qa", "a".repeat(40));
    assert.deepEqual(deployments.map((deployment) => deployment.id), [1]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("the Omega agents have a native handoff and a constrained Tirion verification output", () => {
  const context = { repository: "org/repo", pullRequest: { number: 12 }, deployment: { id: 4, commitSha: "a".repeat(40), url: "https://qa.example" } };
  const watcher = createWatcherAgent({ model: "echo", context, token: "test" });
  const investigator = createInvestigatorAgent({ model: "echo", context });
  assert.equal(watcher.spec.id, "qa-deployment-watcher");
  assert.deepEqual(watcher.spec.handoffs, ["workflow-regression-investigator"]);
  assert.equal(investigator.spec.id, "workflow-regression-investigator");
  assert.match(investigator.spec.instructions, /Tirion must verify/i);
  assert.match(investigator.spec.instructions, /Never create a PR/);
  assert.equal(investigator.tools.length, 2);
  assert.equal(investigator.output.schema.properties.category.enum.includes("code_regression"), true);
  assert.equal(investigator.output.schema.properties.reproductionSteps.type, "array");
});

test("QA workflow logs the structured remediation task and actual Tirion result", async () => {
  const directory = await mkdtemp(join(tmpdir(), "omega-remediation-log-"));
  const originalFetch = globalThis.fetch;
  const originalLog = console.log;
  const sha = "a".repeat(40);
  const diagnosis = {
    category: "code_regression", summary: "A repeatable invalid approval.", rootCause: "Eligibility is skipped.",
    recommendedFix: "Restore eligibility check.", reproductionSteps: ["Submit score 600", "Observe approval"],
    prioritizedIssues: [], affectedWorkflows: ["loan-approval"],
    testResults: [{ testId: "low-score", passed: false, classification: "code_regression", summary: "Incorrect approval", evidence: ["approved=true"], logs: [{ status: 200 }] }]
  };
  const execution = { status: "completed", cli: { exitCode: 0, sessionId: "tirion-session-9", outcome: { status: "completed" }, structuredOutput: { merged: false, pullRequestUrl: "https://github.com/org/repo/pull/2" } } };
  let remediationTask;
  try {
    globalThis.fetch = async (url) => ({
      ok: true,
      json: async () => String(url).includes("/statuses?")
        ? [{ state: "success", environment_url: "https://qa.example" }]
        : [{ id: 77, environment: "qa-pr-39", sha, payload: { pull_number: 39, commit_sha: sha } }]
    });
    console.log = () => {};
    const store = new DurableStore(join(directory, "state"));
    const team = new QATeam({
      token: "test", repositories: ["org/repo"], store, logDirectory: join(directory, "runs"),
      provider: {}, workflowCheckpointer: {},
      investigate: async () => ({ diagnosis, runId: "omega-run-1", traceId: "trace-1", handoff: { status: "completed" } }),
      remediate: async (task) => { remediationTask = task; return execution; }
    });
    team.state = { processed: {} };
    await team.inspect("org/repo", { number: 39, title: "Regression", html_url: "https://github.com/org/repo/pull/39", head: { sha } });
    assert.equal(remediationTask.deployedCommitSha, sha);
    assert.deepEqual(remediationTask.reproductionSteps, diagnosis.reproductionSteps);
    const files = await (await import("node:fs/promises")).readdir(join(directory, "runs"));
    const entries = (await Promise.all(files.map((file) => readFile(join(directory, "runs", file), "utf8"))))
      .flatMap((contents) => contents.trim().split("\n")).filter(Boolean).map(JSON.parse);
    const created = entries.find((entry) => entry.step === "tirion.remediation.task_created");
    const invoked = entries.find((entry) => entry.step === "tirion.remediation.execution");
    assert.equal(created.task.deployedCommitSha, sha);
    assert.equal(invoked.execution.cli.sessionId, "tirion-session-9");
    assert.equal(invoked.execution.cli.structuredOutput.merged, false);
  } finally {
    globalThis.fetch = originalFetch;
    console.log = originalLog;
    await rm(directory, { recursive: true, force: true });
  }
});

test("PR diff retrieval refuses a head SHA that no longer matches the deployed commit", async () => {
  let calls = 0;
  await assert.rejects(
    fetchPullRequestFiles("org/repo", "token", 12, "a".repeat(40), async () => {
      calls += 1;
      return { ok: true, json: async () => ({ head: { sha: "b".repeat(40) } }) };
    }),
    /refusing to pair a new diff/
  );
  assert.equal(calls, 1);
});

test("SonarQube lookup is scoped to a PR new-code period and returns normalized findings", async () => {
  let requestedUrl;
  const findings = await fetchSonarNewCodeIssues({
    hostUrl: "https://sonar.example",
    token: "sonar-secret",
    projectKey: "omega-qa-watch-team",
    pullNumber: 12,
    fetchImpl: async (url, init) => {
      requestedUrl = new URL(url);
      assert.match(init.headers.authorization, /^Basic /);
      return { ok: true, json: async () => ({ paging: { total: 1 }, issues: [{ key: "ISSUE-1", rule: "x", component: "omega:loan-app/app/api/approvals.py", message: "Approval skips verification", severity: "CRITICAL", type: "BUG" }] }) };
    }
  });
  assert.equal(requestedUrl.searchParams.get("pullRequest"), "12");
  assert.equal(requestedUrl.searchParams.get("inNewCodePeriod"), "true");
  assert.equal(requestedUrl.searchParams.get("componentKeys"), "omega-qa-watch-team");
  assert.equal(findings.issues[0].key, "ISSUE-1");
  assert.equal(findings.issues[0].severity, "CRITICAL");
});
