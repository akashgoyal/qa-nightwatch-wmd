import { agentStep, createProviderFromModel, createWorkflowCheckpointer, defineWorkflow, FileWorkflowRunStore } from "@future-agi/omega-core";
import { dirname, resolve } from "node:path";
import { createOmega } from "@future-agi/omega-sdk";
import { DEFAULT_MODEL, HANDOFF_TOOL, INVESTIGATOR_ID, PATCH_LIMITS, WATCHER_ID } from "../config/agents.ts";
import { createInvestigatorAgent } from "../agents/qa-investigator.ts";
import { createWatcherAgent } from "../agents/qa-watcher.ts";
import { filterSonarFindingsByChangedFiles, SONAR_MAX_FINDINGS } from "../tools/sonarqube.ts";
import { runSelectedQaTests } from "../tools/qa-runner.ts";

export { createWatcherAgent, createInvestigatorAgent, runSelectedQaTests, filterSonarFindingsByChangedFiles, SONAR_MAX_FINDINGS, PATCH_LIMITS, HANDOFF_TOOL };

export async function runQaInvestigation({ context, token, sonarConfig, provider, model = process.env.OMEGA_MODEL ?? DEFAULT_MODEL, fetchDiff, fetchIssues, executeTests, checkpointer, threadId = `qa-workflow:${context.repository}#${context.pullRequest.number}@${context.deployment.id}`, onEvent, breakpoints }) {
  const activeProvider = provider ?? createProviderFromModel(model);
  const agentModel = activeProvider.id;
  const watcher = createWatcherAgent({ model: agentModel, context, token, sonarConfig, fetchDiff, fetchIssues });
  const investigator = createInvestigatorAgent({ model: agentModel, context, executeTests });
  const app = createOmega({ providers: [activeProvider], agents: [watcher, investigator], defaultAgent: WATCHER_ID });
  const workflow = defineWorkflow({
    id: "qa-pr-regression-investigation",
    name: "QA PR regression investigation",
    description: "A durable Omega workflow whose Watcher hands deployment evidence to the Investigator, then executes selected QA tests.",
    steps: [agentStep("watcher", watcher, { handoffs: "route" }), agentStep("investigator", investigator)]
  });
  const result = await app.runWorkflow(workflow, JSON.stringify({
    repository: context.repository,
    pullRequest: context.pullRequest,
    deployment: context.deployment,
    instruction: "Inspect, plan appropriate business workflow tests, make the native handoff, execute those tests, and return the structured diagnosis."
  }), { ...(checkpointer ? { checkpointer, threadId } : {}), ...(onEvent ? { onEvent } : {}), ...(breakpoints ? { breakpoints } : {}) });
  if (result.status === "waiting") {
    return { diagnosis: null, runId: result.id, traceId: result.traceId, handoff: { from: WATCHER_ID, to: INVESTIGATOR_ID }, workflowStatus: result.status, checkpoints: result.checkpoints.length };
  }
  if (result.status !== "succeeded") throw new Error(`Omega workflow ${result.status}: ${result.statusReason ?? "no status reason"}`);
  let diagnosis = result.output;
  if (typeof diagnosis === "string") {
    try { diagnosis = JSON.parse(diagnosis); } catch { throw new Error("Omega Investigator did not return valid structured JSON"); }
  }
  if (!diagnosis || typeof diagnosis !== "object" || Array.isArray(diagnosis)) throw new Error("Omega Investigator did not return a structured diagnosis object");
  return { diagnosis, runId: result.id, traceId: result.traceId, handoff: { from: WATCHER_ID, to: INVESTIGATOR_ID }, workflowStatus: result.status, checkpoints: result.checkpoints.length };
}

export function createDurableWorkflowCheckpointer(filePath) {
  process.env.OMEGA_HOME ??= resolve(dirname(filePath), ".omega");
  return createWorkflowCheckpointer({ store: new FileWorkflowRunStore(filePath), durability: "sync", maxCheckpoints: 50 });
}

export function createModelProvider(model = process.env.OMEGA_MODEL ?? DEFAULT_MODEL) {
  return createProviderFromModel(model);
}
