import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const apiBase = "https://api.github.com";

function required(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

function metadataPath() {
  const directory = process.env.DEPLOYMENT_RECORD_DIR ?? "runs/deployments";
  return join(directory, `${required("GITHUB_RUN_ID")}-${process.env.GITHUB_RUN_ATTEMPT ?? "1"}.json`);
}

async function githubRequest(path, method, body) {
  const response = await fetch(`${apiBase}${path}`, {
    method,
    headers: {
      accept: "application/vnd.github+json",
      authorization: `Bearer ${required("GITHUB_TOKEN")}`,
      "content-type": "application/json",
      "x-github-api-version": "2022-11-28"
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20_000)
  });
  if (!response.ok) {
    const message = await response.text();
    throw new Error(`GitHub Deployments API ${method} ${path} failed (${response.status}): ${message}`);
  }
  return response.json();
}

function timestamp() {
  return new Date().toISOString();
}

async function saveRecord(record) {
  const path = metadataPath();
  await mkdir(process.env.DEPLOYMENT_RECORD_DIR ?? "runs/deployments", { recursive: true });
  await writeFile(path, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
  if (process.env.GITHUB_OUTPUT) {
    const outputs = [
      `deployment_id=${record.deploymentId}`,
      `qa_url=${record.qaUrl ?? ""}`,
      `record_path=${path}`
    ];
    await writeFile(process.env.GITHUB_OUTPUT, `${outputs.join("\n")}\n`, { flag: "a" });
  }
}

export async function registerDeployment({ githubRequestFn = githubRequest } = {}) {
  const repository = required("GITHUB_REPOSITORY");
  const pullNumber = Number.parseInt(required("PR_NUMBER"), 10);
  const commitSha = required("COMMIT_SHA");
  const image = required("IMAGE_REF");
  const environment = `qa-pr-${pullNumber}`;
  const created = await githubRequestFn(`/repos/${repository}/deployments`, "POST", {
    ref: commitSha,
    task: "deploy:qa",
    auto_merge: false,
    required_contexts: [],
    environment,
    transient_environment: true,
    production_environment: false,
    description: `QA deployment for PR #${pullNumber} at ${commitSha}`,
    payload: { pull_number: pullNumber, commit_sha: commitSha, image, environment, timestamp: timestamp() }
  });
  const startedAt = timestamp();
  await githubRequestFn(`/repos/${repository}/deployments/${created.id}/statuses`, "POST", {
    state: "in_progress",
    description: `Deploying PR #${pullNumber} commit ${commitSha.slice(0, 12)}`,
    environment
  });
  const record = {
    pullNumber,
    commitSha,
    deploymentId: created.id,
    image,
    qaUrl: null,
    deploymentStatus: "in_progress",
    environment,
    createdAt: created.created_at,
    updatedAt: startedAt,
    statuses: [{ state: "in_progress", timestamp: startedAt }]
  };
  await saveRecord(record);
  return record;
}

export async function updateDeployment(state, qaUrl = "", { githubRequestFn = githubRequest } = {}) {
  const path = metadataPath();
  const record = JSON.parse(await readFile(path, "utf8"));
  if (qaUrl) record.qaUrl = qaUrl;
  record.deploymentStatus = state;
  record.updatedAt = timestamp();
  record.statuses.push({ state, timestamp: record.updatedAt, qaUrl: record.qaUrl || null });
  await githubRequestFn(`/repos/${required("GITHUB_REPOSITORY")}/deployments/${record.deploymentId}/statuses`, "POST", {
    state,
    description: `PR #${record.pullNumber} deployed commit ${record.commitSha.slice(0, 12)}`,
    environment: record.environment,
    ...(record.qaUrl ? { environment_url: record.qaUrl } : {})
  });
  await saveRecord(record);
  return record;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const [operation, state, qaUrl] = process.argv.slice(2);
  if (operation === "register") {
    await registerDeployment();
  } else if (operation === "status" && ["success", "failure", "error", "inactive"].includes(state)) {
    await updateDeployment(state, qaUrl);
  } else {
    throw new Error("Usage: node --experimental-strip-types omega/tools/github-deployments.ts register | status <success|failure|error|inactive> [qa-url]");
  }
}
