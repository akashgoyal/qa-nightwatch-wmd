import { MAX_PATCH_FILES, MAX_PATCH_LENGTH } from "../config/agents.ts";

const githubHeaders = (token) => ({
  accept: "application/vnd.github+json",
  authorization: `Bearer ${token}`,
  "x-github-api-version": "2022-11-28"
});

export async function fetchPullRequests(repository, token, label) {
  const response = await fetch(`https://api.github.com/repos/${repository}/pulls?state=open&per_page=100`, {
    headers: githubHeaders(token), signal: AbortSignal.timeout(20_000)
  });
  if (!response.ok) throw new Error(`GitHub PR query failed (${response.status}) for ${repository}`);
  const pullRequests = await response.json();
  return pullRequests.filter((pullRequest) => !label || pullRequest.labels.some((item) => item.name === label));
}

export async function fetchQaDeployments(repository, token, pullNumber, environment, commitSha) {
  const response = await fetch(`https://api.github.com/repos/${repository}/deployments?per_page=100`, {
    headers: githubHeaders(token), signal: AbortSignal.timeout(20_000)
  });
  if (!response.ok) throw new Error(`GitHub deployment query failed (${response.status}) for ${repository}#${pullNumber}`);
  const deployments = await response.json();
  return deployments.filter((deployment) => deployment.payload?.pull_number === pullNumber || deployment.ref === `refs/pull/${pullNumber}/head`)
    .filter((deployment) => !environment || deployment.environment === environment || (environment === "qa" && deployment.environment.startsWith("qa-pr-")))
    .filter((deployment) => (deployment.payload?.commit_sha ?? deployment.sha) === commitSha && Boolean(commitSha));
}

export async function fetchDeploymentStatus(repository, token, deploymentId) {
  const response = await fetch(`https://api.github.com/repos/${repository}/deployments/${deploymentId}/statuses?per_page=1`, {
    headers: githubHeaders(token), signal: AbortSignal.timeout(20_000)
  });
  if (!response.ok) throw new Error(`GitHub deployment status query failed (${response.status})`);
  return (await response.json())[0] ?? null;
}

export async function fetchPullRequestFiles(repository, token, pullNumber, expectedSha, fetchImpl = fetch) {
  const base = `https://api.github.com/repos/${repository}/pulls/${pullNumber}`;
  const prResponse = await fetchImpl(base, { headers: githubHeaders(token), signal: AbortSignal.timeout(20_000) });
  if (!prResponse.ok) throw new Error(`GitHub PR query failed (${prResponse.status}) for ${repository}#${pullNumber}`);
  const pr = await prResponse.json();
  if (expectedSha && pr.head?.sha !== expectedSha) {
    throw new Error(`PR #${pullNumber} moved from deployed ${expectedSha} to ${pr.head?.sha ?? "unknown"}; refusing to pair a new diff with the older QA deployment`);
  }
  const filesResponse = await fetchImpl(`${base}/files?per_page=100`, { headers: githubHeaders(token), signal: AbortSignal.timeout(20_000) });
  if (!filesResponse.ok) throw new Error(`GitHub PR diff query failed (${filesResponse.status}) for ${repository}#${pullNumber}`);
  return (await filesResponse.json()).slice(0, MAX_PATCH_FILES).map((file) => ({
    filename: file.filename,
    status: file.status,
    additions: file.additions,
    deletions: file.deletions,
    patch: (file.patch ?? "Patch omitted by GitHub").slice(0, MAX_PATCH_LENGTH)
  }));
}

export { registerDeployment, updateDeployment } from "./github-deployments.ts";
