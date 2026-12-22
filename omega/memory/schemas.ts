import { jsonObjectOutput } from "@future-agi/omega-core";

export const issueSchema = {
  type: "object",
  properties: {
    key: { type: "string" },
    severity: { type: "string" },
    title: { type: "string" },
    file: { type: "string" },
    rationale: { type: "string" }
  },
  required: ["key", "severity", "title", "file", "rationale"],
  additionalProperties: false
};

export const handoffPayloadSchema = {
  type: "object",
  properties: {
    selectedTestIds: { type: "array", minItems: 1, maxItems: 5, items: { type: "string" } },
    prioritizedIssues: { type: "array", maxItems: 5, items: issueSchema },
    affectedWorkflows: { type: "array", items: { type: "string" } }
  },
  required: ["selectedTestIds", "prioritizedIssues", "affectedWorkflows"],
  additionalProperties: false
};

export const testResultSchema = {
  type: "object",
  properties: {
    testId: { type: "string" },
    title: { type: "string" },
    passed: { type: "boolean" },
    classification: { type: "string", enum: ["code_regression", "configuration", "environment", "no_regression", "inconclusive"] },
    summary: { type: "string" },
    evidence: { type: "array", items: { type: "string" } },
    logs: { type: "array", items: { type: "object" } }
  },
  required: ["testId", "passed", "classification", "summary", "evidence", "logs"],
  additionalProperties: false
};

export const diagnosisOutput = jsonObjectOutput({
  category: { type: "string", enum: ["code_regression", "configuration", "environment", "no_regression", "inconclusive"] },
  summary: "string",
  pullRequest: "integer",
  commitSha: "string",
  deploymentId: "integer",
  qaUrl: "string",
  prioritizedIssues: { type: "array", maxItems: 5, items: issueSchema },
  affectedWorkflows: { type: "array", items: { type: "string" } },
  selectedTestIds: { type: "array", maxItems: 5, items: { type: "string" } },
  testResults: { type: "array", items: testResultSchema },
  evidence: { type: "array", items: { type: "string" } },
  rootCause: "string",
  reproductionSteps: { type: "array", items: { type: "string" } },
  recommendedFix: "string",
  tirionHandoff: "string"
}, {
  description: "A test-backed QA regression diagnosis. Candidate code fixes are advisory and must be verified by Tirion before any PR is proposed.",
  additionalProperties: false
});
