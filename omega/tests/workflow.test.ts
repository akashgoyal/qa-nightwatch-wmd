import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createDurableWorkflowCheckpointer, runQaInvestigation } from "../workflows/qa-validation.ts";
import { runSelectedQaTests } from "../tools/qa-runner.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const loanApp = join(root, "loan-app");

function pythonWithAppDependencies() {
  const candidates = [process.env.PYTHON, "python3", "python", "/usr/bin/python3"].filter(Boolean);
  for (const candidate of [...new Set(candidates)]) {
    const probe = spawnSync(candidate, ["-c", "import fastapi, uvicorn"], { cwd: loanApp, encoding: "utf8" });
    if (probe.status === 0) return candidate;
  }
  return null;
}

async function unusedPort() {
  const server = createServer();
  await new Promise((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolveListen);
  });
  const { port } = server.address();
  await new Promise((resolveClose, reject) => server.close((error) => error ? reject(error) : resolveClose()));
  return port;
}

function toolCall(id, name, args = {}) {
  return { id, name, arguments: args };
}

class ScriptedModel {
  id = "scripted-qa";
  supports = ["text"];
  calls = new Map();
  seenAgentIds = [];
  execution = null;

  async generate(request) {
    const agentId = request.agent.id;
    this.seenAgentIds.push(agentId);
    const call = this.calls.get(agentId) ?? 0;
    this.calls.set(agentId, call + 1);
    if (agentId === "qa-deployment-watcher") {
      if (call === 0) return { content: "", toolCalls: [toolCall("watcher-diff", "read_pr_diff")] };
      if (call === 1) return { content: "", toolCalls: [toolCall("watcher-sonar", "get_new_code_sonar_findings")] };
      if (call === 2) return { content: "", toolCalls: [toolCall("watcher-tests", "select_qa_tests", { testIds: ["loan_approval_revalidation", "qa_credit_score_threshold"], rationale: "Cover the approval and eligibility business flows touched by the diff." })] };
      if (call === 3) return { content: "", toolCalls: [toolCall("watcher-handoff", "omega_handoff", { agent: "workflow-regression-investigator", reason: "The PR changes loan approval logic and has a high-severity finding. Approval revalidation and the QA threshold workflows are selected.", payload: { selectedTestIds: ["loan_approval_revalidation", "qa_credit_score_threshold"], prioritizedIssues: [{ key: "SONAR-1", severity: "CRITICAL", title: "Approval skips document revalidation", file: "loan-app/app/api/approvals.py", rationale: "Directly affects the changed approval path." }], affectedWorkflows: ["loan approval", "eligibility"] } })] };
      throw new Error("Unexpected Watcher model turn");
    }
    if (agentId === "workflow-regression-investigator") {
      if (call === 0) return { content: "", toolCalls: [toolCall("investigator-plan", "record_watcher_test_selection", { testIds: ["loan_approval_revalidation", "qa_credit_score_threshold"] })] };
      if (call === 1) return { content: "", toolCalls: [toolCall("investigator-execute", "execute_selected_qa_tests", { testIds: ["loan_approval_revalidation", "qa_credit_score_threshold"] })] };
      if (call === 2) {
        const tests = this.execution?.tests ?? [];
        const regression = tests.find((item) => item.testId === "loan_approval_revalidation");
        const threshold = tests.find((item) => item.testId === "qa_credit_score_threshold");
        return {
          content: JSON.stringify({
            category: regression?.classification ?? "inconclusive",
            summary: regression?.summary ?? "No regression test result was available.",
            pullRequest: 12,
            commitSha: "a".repeat(40),
            deploymentId: 77,
            qaUrl: this.execution?.qaUrl ?? "",
            prioritizedIssues: [{ key: "SONAR-1", severity: "CRITICAL", title: "Approval skips document revalidation", file: "loan-app/app/api/approvals.py", rationale: "Directly affects the approval workflow changed by this PR." }],
            affectedWorkflows: ["document verification → eligibility → loan approval", "eligibility threshold handling"],
            selectedTestIds: tests.map((item) => item.testId),
            testResults: tests,
            evidence: [...(regression?.evidence ?? []), ...(threshold?.evidence ?? [])],
            rootCause: "Approval trusts the stored eligible flag and does not recheck the current verified-document set.",
            reproductionSteps: ["Submit the loan fixture with both required documents.", "Verify both documents and evaluate eligibility.", "Re-verify only identity, then request approval; the response incorrectly says approved."],
            recommendedFix: "Re-evaluate required-document verification immediately before marking an application approved.",
            tirionHandoff: "Tirion: verify the candidate guard against the sample regression test and adjacent approval paths before proposing any PR."
          }),
          toolCalls: []
        };
      }
      throw new Error("Unexpected Investigator model turn");
    }
    throw new Error(`Unexpected Omega agent ${agentId}`);
  }
}

const python = pythonWithAppDependencies();
test("complete Omega handoff workflow detects the intentional loan-approval regression in the sample QA app", { skip: python ? false : "Python FastAPI/uvicorn dependencies are not installed" }, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "omega-qa-e2e-"));
  const port = await unusedPort();
  const qaUrl = `http://127.0.0.1:${port}`;
  const child = spawn(python, ["-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", String(port)], {
    cwd: loanApp,
    env: { ...process.env, DATABASE_PATH: join(directory, "qa.sqlite3"), MIN_CREDIT_SCORE: "720" },
    stdio: ["ignore", "pipe", "pipe"]
  });
  let serverOutput = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => { serverOutput += chunk; });
  child.stderr.setEncoding("utf8").on("data", (chunk) => { serverOutput += chunk; });
  t.after(async () => {
    child.kill("SIGTERM");
    await new Promise((resolveExit) => {
      if (child.exitCode !== null || child.signalCode !== null) resolveExit();
      else child.once("exit", resolveExit);
    });
    await rm(directory, { recursive: true, force: true });
  });

  let ready = false;
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if (child.exitCode !== null) break;
    try {
      const response = await fetch(`${qaUrl}/health`, { signal: AbortSignal.timeout(500) });
      if (response.ok) { ready = true; break; }
    } catch {}
    await new Promise((resolveWait) => setTimeout(resolveWait, 100));
  }
  assert.equal(ready, true, `sample QA app did not start: ${serverOutput}`);

  const checkpointer = createDurableWorkflowCheckpointer(join(directory, "omega-workflows.json"));
  const firstProvider = new ScriptedModel();
  const workflowOptions = {
    context: {
      repository: "future-agi/omega",
      pullRequest: { number: 12, title: "Revalidate loan approval documents", url: "https://github.com/future-agi/omega/pull/12", headSha: "a".repeat(40) },
      deployment: { id: 77, commitSha: "a".repeat(40), environment: "qa-pr-12", url: qaUrl }
    },
    token: "github-test-token",
    sonarConfig: { hostUrl: "https://sonar.example", token: "sonar-test-token", projectKey: "omega-qa-watch-team" },
    checkpointer,
    threadId: "qa-pr-regression-e2e",
    fetchDiff: async () => [{ filename: "loan-app/app/api/approvals.py", status: "modified", additions: 8, deletions: 1, patch: "approval revalidation" }],
    fetchIssues: async () => ({ available: true, total: 1, issues: [{ key: "SONAR-1", rule: "python:S1234", component: "omega:loan-app/app/api/approvals.py", severity: "CRITICAL", message: "Approval skips document revalidation" }] })
  };
  const paused = await runQaInvestigation({ ...workflowOptions, provider: firstProvider, breakpoints: { after: ["watcher"] } });
  assert.equal(paused.workflowStatus, "waiting");
  assert.ok(firstProvider.seenAgentIds.includes("qa-deployment-watcher"));
  assert.equal(firstProvider.seenAgentIds.includes("workflow-regression-investigator"), false);
  let execution = null;
  const provider = new ScriptedModel();
  const result = await runQaInvestigation({
    ...workflowOptions,
    provider,
    executeTests: async (testIds, options) => {
      execution = await runSelectedQaTests(testIds, { ...options, fetchImpl: fetch });
      provider.execution = execution;
      return execution;
    }
  });

  assert.deepEqual(result.handoff, { from: "qa-deployment-watcher", to: "workflow-regression-investigator" });
  assert.equal(provider.seenAgentIds.includes("qa-deployment-watcher"), false, "A resumed Omega workflow should continue from its saved Investigator checkpoint");
  assert.ok(provider.seenAgentIds.includes("workflow-regression-investigator"), "Omega should route the native handoff to the Investigator");
  assert.equal(result.workflowStatus, "succeeded");
  assert.equal(result.diagnosis.category, "code_regression");
  assert.equal(result.diagnosis.prioritizedIssues.length, 1);
  assert.deepEqual(result.diagnosis.selectedTestIds, ["loan_approval_revalidation", "qa_credit_score_threshold"]);
  assert.equal(execution.tests.find((item) => item.testId === "loan_approval_revalidation").classification, "code_regression");
  assert.equal(execution.tests.find((item) => item.testId === "loan_approval_revalidation").passed, false);
  assert.equal(execution.tests.find((item) => item.testId === "qa_credit_score_threshold").classification, "configuration");
  assert.ok(execution.tests.every((item) => item.logs.length > 0));
});
