import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { registerDeployment, updateDeployment } from "../tools/github.ts";

const environmentKeys = ["GITHUB_REPOSITORY", "PR_NUMBER", "COMMIT_SHA", "IMAGE_REF", "GITHUB_RUN_ID", "GITHUB_RUN_ATTEMPT", "DEPLOYMENT_RECORD_DIR", "GITHUB_OUTPUT", "GITHUB_TOKEN"];

test("deployment registration records the PR, exact SHA, environment, image, and API id", async () => {
  const directory = await mkdtemp(join(tmpdir(), "omega-deployment-test-"));
  const previous = Object.fromEntries(environmentKeys.map((key) => [key, process.env[key]]));
  try {
    Object.assign(process.env, {
      GITHUB_REPOSITORY: "future-agi/omega",
      PR_NUMBER: "73",
      COMMIT_SHA: "a".repeat(40),
      IMAGE_REF: "ghcr.io/future-agi/omega-qa:sha",
      GITHUB_RUN_ID: "500",
      GITHUB_RUN_ATTEMPT: "2",
      DEPLOYMENT_RECORD_DIR: directory,
      GITHUB_OUTPUT: join(directory, "outputs.txt"),
      GITHUB_TOKEN: "test-token"
    });
    const calls = [];
    await registerDeployment({
      githubRequestFn: async (path, method, body) => {
        calls.push({ path, method, body });
        if (path.endsWith("/deployments")) return { id: 987, created_at: "2026-10-21T00:00:00Z" };
        return { id: 1 };
      }
    });
    assert.equal(calls[0].body.ref, "a".repeat(40));
    assert.equal(calls[0].body.environment, "qa-pr-73");
    assert.deepEqual(calls[0].body.payload, {
      pull_number: 73,
      commit_sha: "a".repeat(40),
      image: "ghcr.io/future-agi/omega-qa:sha",
      environment: "qa-pr-73",
      timestamp: calls[0].body.payload.timestamp
    });
    assert.equal(calls[1].path, "/repos/future-agi/omega/deployments/987/statuses");
    const record = JSON.parse(await readFile(join(directory, "500-2.json"), "utf8"));
    assert.equal(record.pullNumber, 73);
    assert.equal(record.commitSha, "a".repeat(40));
    assert.equal(record.deploymentId, 987);
    assert.equal(record.deploymentStatus, "in_progress");
    assert.match(await readFile(join(directory, "outputs.txt"), "utf8"), /deployment_id=987/);
    await updateDeployment("success", "https://pr-73.qa.example.test", {
      githubRequestFn: async (path, method, body) => {
        calls.push({ path, method, body });
        return { id: 2, created_at: "2026-10-21T00:05:00Z" };
      }
    });
    const complete = JSON.parse(await readFile(join(directory, "500-2.json"), "utf8"));
    assert.equal(complete.deploymentStatus, "success");
    assert.equal(complete.qaUrl, "https://pr-73.qa.example.test");
    assert.equal(complete.statuses.length, 2);
    assert.ok(Number.isFinite(Date.parse(complete.updatedAt)));
    assert.equal(calls.at(-1).body.environment_url, "https://pr-73.qa.example.test");
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(directory, { recursive: true, force: true });
  }
});
