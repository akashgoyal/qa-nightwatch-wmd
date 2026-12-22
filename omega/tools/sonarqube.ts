import { MAX_SONAR_ISSUES } from "../config/agents.ts";

export function changedPathMatch(component, changedFiles) {
  const path = component?.includes(":") ? component.slice(component.indexOf(":") + 1) : component;
  return changedFiles.some((file) => path === file.filename || path?.endsWith(`/${file.filename}`));
}

export async function fetchSonarNewCodeIssues({ hostUrl, token, projectKey, pullNumber, fetchImpl = fetch }) {
  if (!hostUrl || !token || !projectKey) return { available: false, reason: "SONAR_HOST_URL, SONAR_TOKEN, or SONAR_PROJECT_KEY is not configured", issues: [] };
  const baseUrl = hostUrl.endsWith("/") ? hostUrl : `${hostUrl}/`;
  const results = [];
  let total = Infinity;
  for (let page = 1; page <= 5 && results.length < total; page += 1) {
    const url = new URL("api/issues/search", baseUrl);
    url.searchParams.set("componentKeys", projectKey);
    url.searchParams.set("pullRequest", String(pullNumber));
    url.searchParams.set("inNewCodePeriod", "true");
    url.searchParams.set("statuses", "OPEN,CONFIRMED,REOPENED");
    url.searchParams.set("ps", "100");
    url.searchParams.set("p", String(page));
    const response = await fetchImpl(url, {
      headers: { accept: "application/json", authorization: `Basic ${Buffer.from(`${token}:`).toString("base64")}` },
      signal: AbortSignal.timeout(20_000)
    });
    if (!response.ok) return { available: false, reason: `SonarQube issue search returned HTTP ${response.status}`, issues: [] };
    const body = await response.json();
    total = Number(body.paging?.total ?? body.issues?.length ?? 0);
    results.push(...(body.issues ?? []));
    if (!body.issues?.length) break;
  }
  return {
    available: true,
    total: Number.isFinite(total) ? total : results.length,
    issues: results.slice(0, MAX_SONAR_ISSUES).map((issue) => ({
      key: issue.key,
      rule: issue.rule,
      component: issue.component,
      line: issue.line ?? null,
      message: issue.message,
      severity: issue.severity ?? "UNKNOWN",
      type: issue.type ?? "UNKNOWN",
      impacts: issue.impacts ?? [],
      url: issue.url ?? null
    }))
  };
}

export function filterSonarFindingsByChangedFiles(issues, files) {
  return issues.filter((issue) => changedPathMatch(issue.component, files));
}

export { MAX_SONAR_ISSUES as SONAR_MAX_FINDINGS };
