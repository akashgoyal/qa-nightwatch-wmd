export const QA_TEST_CATALOG = Object.freeze([
  {
    id: "health_check",
    title: "QA health endpoint",
    workflow: "deployment availability",
    description: "Verify that the deployed FastAPI service responds healthy before exercising business flows."
  },
  {
    id: "loan_approval_revalidation",
    title: "Loan approval rechecks current document verification",
    workflow: "document verification → eligibility → approval",
    description: "After a loan is eligible, remove verification for one required document; approval must reject rather than trust stale eligibility."
  },
  {
    id: "qa_credit_score_threshold",
    title: "QA credit-score configuration threshold",
    workflow: "eligibility evaluation",
    description: "A score of 690 is below the documented QA minimum of 720 (DEV/published policy is 650); this is a configuration signal, not a code regression."
  }
]);

const MAX_EVIDENCE_BODY_LENGTH = 2_000;
const BY_ID = new Map(QA_TEST_CATALOG.map((item) => [item.id, item]));

async function requestJson(baseUrl, method, path, body, fetchImpl) {
  const timestamp = new Date().toISOString();
  const request = { method, path, ...(body ? { body } : {}) };
  try {
    const response = await fetchImpl(new URL(path, baseUrl), {
      method,
      ...(body ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(10_000)
    });
    const text = await response.text();
    let responseBody;
    try {
      responseBody = JSON.parse(text);
    } catch {
      responseBody = text;
    }
    const safeBody = JSON.stringify(responseBody).slice(0, MAX_EVIDENCE_BODY_LENGTH);
    return {
      request,
      response: { status: response.status, body: safeBody },
      timestamp,
      ok: response.ok,
      body: responseBody
    };
  } catch (error) {
    return {
      request,
      response: { status: null, body: String(error.message).slice(0, MAX_EVIDENCE_BODY_LENGTH) },
      timestamp,
      ok: false,
      networkError: true
    };
  }
}

function result(testId, passed, classification, summary, events, evidence) {
  return {
    testId,
    title: BY_ID.get(testId).title,
    passed,
    classification,
    summary,
    evidence,
    logs: events.map(({ request, response, timestamp }) => ({ request, response, timestamp }))
  };
}

async function runHealthCheck(qaUrl, fetchImpl) {
  const health = await requestJson(qaUrl, "GET", "/health", undefined, fetchImpl);
  return result(
    "health_check",
    health.ok && health.body?.status === "ok",
    health.networkError || health.response.status >= 500 ? "environment" : "inconclusive",
    health.ok ? "The QA health endpoint responded." : "The QA health endpoint did not return a healthy response.",
    [health],
    [`GET /health returned ${health.response.status ?? "network error"}.`]
  );
}

async function runApprovalRevalidation(qaUrl, fetchImpl, runKey) {
  const events = [];
  const send = async (method, path, body) => {
    const response = await requestJson(qaUrl, method, path, body, fetchImpl);
    events.push(response);
    return response;
  };
  const application = await send("POST", "/applications", {
    applicant_name: `QA Night Watch ${runKey}`,
    annual_income: 72_000,
    requested_amount: 12_000,
    credit_score: 780,
    documents: ["identity", "income"]
  });
  if (application.response.status !== 201 || !application.body?.application_id) {
    return result("loan_approval_revalidation", false, application.networkError ? "environment" : "inconclusive", "Could not submit the synthetic QA application.", events, ["Application creation did not return HTTP 201 and an application ID."]);
  }
  const applicationId = application.body.application_id;
  const verified = await send("POST", `/applications/${applicationId}/documents/verify`, { verified_documents: ["identity", "income"] });
  const eligibility = await send("POST", `/applications/${applicationId}/eligibility`);
  if (!verified.ok || !eligibility.ok || eligibility.body?.eligible !== true) {
    const environmentIssue = events.some((entry) => entry.networkError || entry.response.status >= 500);
    return result("loan_approval_revalidation", false, environmentIssue ? "environment" : "configuration", "The high-score, fully verified application did not reach the eligible precondition.", events, ["Expected document verification and eligibility to succeed before revalidation."]);
  }
  const reverified = await send("POST", `/applications/${applicationId}/documents/verify`, { verified_documents: ["identity"] });
  const approval = await send("POST", `/applications/${applicationId}/approval`);
  if (!reverified.ok || !approval.ok) {
    const environmentIssue = events.some((entry) => entry.networkError || entry.response.status >= 500);
    return result("loan_approval_revalidation", false, environmentIssue ? "environment" : "inconclusive", "The re-verification or approval API request failed before the policy assertion.", events, ["Expected successful document re-verification and approval endpoint responses."]);
  }
  const passed = approval.body?.status === "rejected";
  const observed = approval.body?.status ?? "missing status";
  return result(
    "loan_approval_revalidation",
    passed,
    passed ? "no_regression" : "code_regression",
    passed ? "Approval rejected the application after a required document became unverified." : `Approval returned '${observed}' after a required document became unverified; the workflow should reject it.`,
    events,
    [
      `Application ${applicationId} was eligible with both documents verified.`,
      "The second verification left only identity verified although income remained required.",
      `POST /applications/${applicationId}/approval returned status '${observed}'; expected 'rejected'.`
    ]
  );
}

async function runQaThreshold(qaUrl, fetchImpl, runKey) {
  const events = [];
  const application = await requestJson(qaUrl, "POST", "/applications", {
    applicant_name: `QA Threshold ${runKey}`,
    annual_income: 72_000,
    requested_amount: 12_000,
    credit_score: 690,
    documents: ["identity", "income"]
  }, fetchImpl);
  events.push(application);
  if (application.response.status !== 201 || !application.body?.application_id) {
    return result("qa_credit_score_threshold", false, application.networkError ? "environment" : "inconclusive", "Could not create the QA threshold probe application.", events, ["Application creation failed."]);
  }
  const verification = await requestJson(qaUrl, "POST", `/applications/${application.body.application_id}/documents/verify`, { verified_documents: ["identity", "income"] }, fetchImpl);
  events.push(verification);
  const eligibility = await requestJson(qaUrl, "POST", `/applications/${application.body.application_id}/eligibility`, undefined, fetchImpl);
  events.push(eligibility);
  const reason = Array.isArray(eligibility.body?.reasons) ? eligibility.body.reasons.find((item) => /credit score/i.test(item)) : undefined;
  const configuredAsExpected = verification.ok && eligibility.ok && eligibility.body?.eligible === false && /720/.test(reason ?? "");
  return result(
    "qa_credit_score_threshold",
    configuredAsExpected,
    configuredAsExpected ? "configuration" : events.some((entry) => entry.networkError || entry.response.status >= 500) ? "environment" : "configuration",
    configuredAsExpected ? "QA applies its documented minimum score of 720; a 690 score is rejected as an environment configuration difference from the 650 published policy." : "QA eligibility did not show the documented 720 credit-score threshold for a 690 score.",
    events,
    [`Score 690 eligibility=${String(eligibility.body?.eligible)}; credit-score reason=${reason ?? "none"}.`]
  );
}

export async function runQaTest(testId, { qaUrl, fetchImpl = fetch, runKey = "local" }) {
  if (!BY_ID.has(testId)) throw new Error(`Unknown QA test id: ${testId}`);
  if (!qaUrl) throw new Error("QA deployment URL is required to execute a workflow test");
  if (testId === "health_check") return runHealthCheck(qaUrl, fetchImpl);
  if (testId === "loan_approval_revalidation") return runApprovalRevalidation(qaUrl, fetchImpl, runKey);
  return runQaThreshold(qaUrl, fetchImpl, runKey);
}

export async function runSelectedQaTests(testIds, options = {}) {
  if (!Array.isArray(testIds) || testIds.length < 1 || testIds.length > 5) throw new Error("Select between one and five QA test IDs");
  if (new Set(testIds).size !== testIds.length) throw new Error("Duplicate QA test IDs are not allowed");
  const tests = [];
  for (const testId of testIds) tests.push(await runQaTest(testId, options));
  return { qaUrl: options.qaUrl, startedAt: tests[0].logs[0]?.timestamp ?? new Date().toISOString(), completedAt: new Date().toISOString(), tests };
}
