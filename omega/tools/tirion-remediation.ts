import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import { runTirionHeadless } from "./tirion-cli.ts";

const cleanText = (value, max = 2_000) => typeof value === "string" ? value.slice(0, max) : "";

export function createTirionRemediationTask({ context, diagnosis }) {
  const failedTests = (diagnosis.testResults ?? []).filter((test) => test.passed === false && test.classification === "code_regression");
  const steps = (diagnosis.reproductionSteps ?? []).filter((step) => typeof step === "string" && step.trim());
  const commitSha = context.deployment.commitSha;
  const reproducible = diagnosis.category === "code_regression" && failedTests.length > 0 && steps.length > 0 && /^[a-f0-9]{40}$/i.test(commitSha ?? "");
  if (!reproducible) return null;
  const id = createHash("sha256").update(`${context.repository}|${context.pullRequest.number}|${context.deployment.id}|${commitSha}`).digest("hex").slice(0, 16);
  return {
    protocol: "omega-tirion-remediation-task/v1",
    taskId: `qa-remediation-${id}`,
    createdAt: new Date().toISOString(),
    reason: "reproducible_application_regression",
    repository: context.repository,
    pullRequest: context.pullRequest.number,
    deployedCommitSha: commitSha,
    deployment: { id: context.deployment.id, environment: context.deployment.environment, qaUrl: context.deployment.url },
    diagnosis: { summary: cleanText(diagnosis.summary), rootCause: cleanText(diagnosis.rootCause), recommendedFix: cleanText(diagnosis.recommendedFix) },
    reproductionSteps: steps.slice(0, 20).map((step) => cleanText(step, 1_000)),
    failureEvidence: failedTests.slice(0, 5).map((test) => ({
      testId: cleanText(test.testId, 200),
      summary: cleanText(test.summary),
      evidence: (test.evidence ?? []).slice(0, 20).map((item) => cleanText(item, 1_000)),
      logs: (test.logs ?? []).slice(0, 20)
    })),
    prioritizedSonarFindings: (diagnosis.prioritizedIssues ?? []).slice(0, 5),
    affectedWorkflows: (diagnosis.affectedWorkflows ?? []).slice(0, 20)
  };
}

function validateRepository(repository) {
  const pieces = repository.split("/");
  if (pieces.length !== 2 || pieces.some((piece) => !/^[A-Za-z0-9_.-]+$/.test(piece) || piece === "." || piece === "..")) {
    throw new Error("Repository must be a GitHub owner/name pair");
  }
  return pieces;
}

async function resolveWorkspace(repository, workspacesRoot) {
  if (!workspacesRoot || !isAbsolute(workspacesRoot)) throw new Error("TIRION_WORKSPACES_ROOT must be an absolute path");
  const [owner, name] = validateRepository(repository);
  const root = await realpath(workspacesRoot);
  const workspacePath = await realpath(join(root, owner, name));
  const pathFromRoot = relative(root, workspacePath);
  if (!pathFromRoot || pathFromRoot === ".." || pathFromRoot.startsWith(`..${sep}`) || isAbsolute(pathFromRoot)) {
    throw new Error("Repository checkout resolves outside TIRION_WORKSPACES_ROOT");
  }
  if (!(await stat(workspacePath)).isDirectory()) throw new Error("Repository checkout is not a directory");
  return workspacePath;
}

function gitText(gitRunner, args, workspacePath) {
  const result = gitRunner("git", args, { cwd: workspacePath, encoding: "utf8", timeout: 10_000, maxBuffer: 1_000_000 });
  if (result.error || result.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.error?.message ?? result.stderr?.trim() ?? `exit ${result.status}`}`);
  return result.stdout.trim();
}

export async function remediationPrompt(task) {
  const template = await readFile(new URL("../../tirion/prompts/fix-qa-regression.md", import.meta.url), "utf8");
  return template.replace("{{TASK_JSON}}", JSON.stringify(task, null, 2));
}

function classifyResult(cli, response) {
  const result = response?.structured_output;
  if (!result) return cli.exitCode === 0 && response?.outcome?.status === "completed" ? "failed" : "blocked";
  if (cli.exitCode !== 0 || response.exit_code !== cli.exitCode || response.outcome?.status !== "completed") return "blocked";
  if (result.merged !== false) return "failed";
  if (result.status === "blocked") return "blocked";
  if (!result.reproduced || result.status === "not_reproduced") return "not_reproduced";
  if (result.status === "quality_failed" || result.applicationTests.status !== "passed" || result.sonarqube.status !== "passed") return "quality_failed";
  if (result.pullRequestChecks.status === "failed") return "quality_failed";
  if (!result.branch || !result.pullRequestUrl) return result.status === "quality_failed" ? "quality_failed" : "blocked";
  if (result.pullRequestChecks.status !== "passed" || !["satisfied", "not_required"].includes(result.approvals.status)) return "awaiting_checks";
  return "completed";
}

export async function runTirionRemediation(task, {
  workspacesRoot = process.env.TIRION_WORKSPACES_ROOT,
  command = process.env.TIRION_CLI ?? "tirion",
  spawnImpl,
  gitRunner = spawnSync,
  timeoutMs
} = {}) {
  let workspacePath;
  try {
    workspacePath = await resolveWorkspace(task.repository, workspacesRoot);
    const headSha = gitText(gitRunner, ["rev-parse", "HEAD"], workspacePath);
    if (headSha !== task.deployedCommitSha) throw new Error(`Checkout HEAD ${headSha} does not match deployed commit ${task.deployedCommitSha}`);
    const dirty = gitText(gitRunner, ["status", "--porcelain", "--untracked-files=all"], workspacePath);
    if (dirty) throw new Error("Repository checkout has local changes; refusing to let Tirion overwrite them");
  } catch (error) {
    return { status: "blocked", reason: error.message, workspacePath: workspacePath ?? null, cli: null, tirionResult: null };
  }
  try {
    const cli = await runTirionHeadless({
      workspacePath,
      prompt: await remediationPrompt(task),
      outputSchema: JSON.parse(await readFile(new URL("../../tirion/remediation-result.schema.json", import.meta.url), "utf8")),
      command,
      ...(spawnImpl ? { spawnImpl } : {}),
      ...(timeoutMs ? { timeoutMs } : {})
    });
    return {
      status: classifyResult(cli, cli.result),
      reason: cli.spawnError?.message ?? cli.parseError ?? (cli.timedOut ? "Tirion CLI timed out" : null),
      workspacePath,
      cli: {
        startedAt: cli.startedAt,
        completedAt: cli.completedAt,
        command: cli.command,
        cwd: cli.cwd,
        arguments: cli.arguments,
        exitCode: cli.exitCode,
        signal: cli.signal,
        timedOut: cli.timedOut,
        outputTooLarge: cli.outputTooLarge,
        spawnError: cli.spawnError,
        parseError: cli.parseError,
        stderr: cli.stderr,
        durationMs: cli.durationMs,
        schemaVersion: cli.result?.schema_version ?? null,
        sessionId: cli.result?.session_id ?? null,
        turnIds: cli.result?.turn_ids ?? [],
        modelSteps: cli.result?.model_steps ?? null,
        outcome: cli.result?.outcome ?? null,
        cliReportedExitCode: cli.result?.exit_code ?? null,
        exitClassification: cli.result?.exit_classification ?? null,
        error: cli.result?.error ?? null,
        permissions: cli.result?.permissions ?? null,
        toolSummary: cli.result?.tools ?? null,
        structuredOutput: cli.result?.structured_output ?? null,
        structuredOutputError: cli.result?.structured_output_error ?? null
      }
    };
  } catch (error) {
    return { status: "failed", reason: error.message, workspacePath, cli: null, tirionResult: null };
  }
}
