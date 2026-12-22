import { agent, tool } from "@future-agi/omega-sdk";
import { INVESTIGATOR_ID } from "../config/agents.ts";
import { diagnosisOutput } from "../memory/schemas.ts";
import { QA_TEST_CATALOG, runSelectedQaTests } from "../tools/qa-runner.ts";

export function createInvestigatorAgent({ model, context, executeTests = runSelectedQaTests } = {}) {
  let watcherSelectedTestIds = [];
  const execute = tool({
    name: "execute_selected_qa_tests",
    description: "Run the exact QA test IDs selected by the Watcher against this deployment and capture timestamped HTTP logs and failure evidence.",
    inputSchema: { testIds: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 5 } },
    execute: async ({ testIds }) => {
      if (!watcherSelectedTestIds.length) throw new Error("The Watcher must select QA tests before the Investigator runs them");
      if (JSON.stringify(testIds) !== JSON.stringify(watcherSelectedTestIds)) throw new Error("Investigator test selection must match the Watcher's selection exactly");
      return executeTests(testIds, { qaUrl: context.deployment.url, runKey: `${context.deployment.id}-${context.pullRequest.number}` });
    }
  });
  const captureHandoffSelection = tool({
    name: "record_watcher_test_selection",
    description: "Record and validate the Watcher's selected QA tests from the handoff context before execution.",
    inputSchema: { testIds: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 5 } },
    execute: async ({ testIds }) => {
      if (!Array.isArray(testIds) || testIds.length < 1 || testIds.length > 5 || new Set(testIds).size !== testIds.length) throw new Error("Invalid Watcher test selection");
      const known = new Set(QA_TEST_CATALOG.map((entry) => entry.id));
      if (testIds.some((id) => !known.has(id))) throw new Error("Watcher selected a test outside the catalog");
      watcherSelectedTestIds = [...testIds];
      return { selectedTestIds: watcherSelectedTestIds };
    }
  });
  return agent({
    id: INVESTIGATOR_ID,
    name: "Business Workflow Regression Investigator",
    model,
    tools: [captureHandoffSelection, execute],
    output: diagnosisOutput,
    instructions: `Investigate the successful QA deployment handed off by the Watcher. Read its tool evidence, preserve the Watcher's issue prioritization and workflow mapping, and call record_watcher_test_selection with the Watcher's exact selected IDs before calling execute_selected_qa_tests. Distinguish: a repeatable wrong business outcome with healthy service and satisfied preconditions is a code regression; a policy threshold or deployment setting mismatch is configuration; connectivity, unhealthy service, or server failures are environment; otherwise say inconclusive. Produce the required structured diagnosis from observed evidence only, include timestamped logs and failure evidence, and limit prioritizedIssues to five. Include concrete, ordered reproductionSteps grounded in the failing QA test and its request/response evidence; do not invent steps. The Tirion handoff may describe a candidate fix, but Tirion must verify it before any PR is proposed. Never create a PR, push code, or claim a code fix is verified.`
  });
}
