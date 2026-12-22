import { join } from "node:path";
import { createDurableWorkflowCheckpointer, createModelProvider, runQaInvestigation } from "./qa-validation.ts";
import { createTirionRemediationTask, runTirionRemediation } from "../tools/tirion.ts";
import { fetchDeploymentStatus, fetchPullRequestFiles, fetchPullRequests, fetchQaDeployments } from "../tools/github.ts";
export { createWatcherAgent } from "../agents/qa-watcher.ts";
export { createInvestigatorAgent } from "../agents/qa-investigator.ts";
export { fetchPullRequests, fetchQaDeployments, fetchDeploymentStatus, fetchPullRequestFiles } from "../tools/github.ts";

export class QATeam {
  constructor({ token, repositories, label = "", environment = "qa", store, logDirectory, provider = createModelProvider(), workflowCheckpointer, investigate = runQaInvestigation, remediate = runTirionRemediation }) {
    this.token = token;
    this.repositories = repositories;
    this.label = label;
    this.environment = environment;
    this.store = store;
    this.logDirectory = logDirectory;
    this.provider = provider;
    this.investigate = investigate;
    this.remediate = remediate;
    this.workflowCheckpointer = workflowCheckpointer ?? createDurableWorkflowCheckpointer(join(store.directory, "omega-workflows.json"));
    this.sonarConfig = {
      hostUrl: process.env.SONAR_HOST_URL,
      token: process.env.SONAR_TOKEN,
      projectKey: process.env.SONAR_PROJECT_KEY ?? "akashgoyal_qa-nightwatch-wmd"
    };
  }

  async inspect(repository, pullRequest) {
    const deployments = await fetchQaDeployments(repository, this.token, pullRequest.number, this.environment, pullRequest.head.sha);
    for (const deployment of deployments) {
      const identity = `${repository}#${pullRequest.number}@${deployment.id}`;
      if (this.state.processed[identity]?.workflowStatus === "completed") continue;
      const status = await fetchDeploymentStatus(repository, this.token, deployment.id);
      if (!status || !["success", "failure", "error", "inactive"].includes(status.state)) continue;
      const deployedCommit = deployment.payload?.commit_sha ?? deployment.sha;
      const qaUrl = status.environment_url ?? deployment.environment_url ?? null;
      await this.log("watcher.deployment_observed", {
        identity,
        pullNumber: pullRequest.number,
        commitSha: deployedCommit,
        deploymentId: deployment.id,
        qaUrl,
        state: status.state
      });
      if (status.state !== "success") {
        this.state.processed[identity] = { state: status.state, workflowStatus: "completed", processedAt: new Date().toISOString() };
        await this.store.save(this.state);
        continue;
      }
      if (!qaUrl) {
        await this.log("watcher.qa_url_unavailable", { identity, deploymentId: deployment.id, commitSha: deployedCommit });
        this.state.processed[identity] = { state: status.state, workflowStatus: "needs_qa_url", processedAt: new Date().toISOString() };
        await this.store.save(this.state);
        continue;
      }
      const context = {
        repository,
        pullRequest: { number: pullRequest.number, title: pullRequest.title, url: pullRequest.html_url, headSha: pullRequest.head.sha },
        deployment: { id: deployment.id, commitSha: deployedCommit, environment: deployment.environment, url: qaUrl }
      };
      await this.log("investigation.started", { identity, deploymentId: deployment.id, commitSha: deployedCommit, qaUrl });
      this.state.processed[identity] = { state: status.state, workflowStatus: "started", startedAt: new Date().toISOString() };
      await this.store.save(this.state);
      try {
        const handoff = await this.investigate({
          context,
          token: this.token,
          sonarConfig: this.sonarConfig,
          provider: this.provider,
          checkpointer: this.workflowCheckpointer,
          threadId: `qa-watch:${identity}`,
          onEvent: async (event) => {
            if (["workflow.step.started", "workflow.step.finished", "workflow.checkpointed"].includes(event.kind)) {
              await this.log(`omega.${event.kind}`, {
                identity,
                workflowRunId: event.workflowRunId,
                nodeId: event.nodeId ?? null,
                checkpoint: event.checkpoint ? {
                  id: event.checkpoint.id,
                  phase: event.checkpoint.phase,
                  completedNodeIds: event.checkpoint.completedNodeIds,
                  nextNodeIds: event.checkpoint.nextNodeIds
                } : null
              });
            }
            if (event.kind === "workflow.checkpointed" && event.checkpoint) {
              this.state.processed[identity] = {
                state: status.state,
                workflowStatus: "in_progress",
                threadId: `qa-watch:${identity}`,
                lastCheckpointId: event.checkpoint.id,
                completedNodeIds: event.checkpoint.completedNodeIds,
                nextNodeIds: event.checkpoint.nextNodeIds,
                lastCheckpointAt: event.timestamp
              };
              await this.store.save(this.state);
            }
          }
        });
        const remediationTask = createTirionRemediationTask({ context, diagnosis: handoff.diagnosis });
        let remediation = { status: "not_triggered", reason: "No reproducible application regression with failure evidence and reproduction steps" };
        if (remediationTask) {
          this.state.remediations ??= {};
          const previous = this.state.remediations[remediationTask.taskId];
          if (previous?.status === "started") {
            remediation = { status: "interrupted", reason: "A prior Tirion invocation was interrupted; refusing an automatic retry that could duplicate a branch or PR" };
            this.state.remediations[remediationTask.taskId] = { status: "interrupted", completedAt: new Date().toISOString(), result: remediation };
            await this.store.save(this.state);
            await this.log("tirion.remediation.interrupted", { identity, taskId: remediationTask.taskId, execution: remediation });
          } else if (previous?.result) {
            remediation = previous.result;
          } else {
            await this.log("tirion.remediation.task_created", { identity, task: remediationTask });
            this.state.remediations[remediationTask.taskId] = { status: "started", startedAt: new Date().toISOString() };
            await this.store.save(this.state);
            try {
              remediation = await this.remediate(remediationTask);
            } catch (error) {
              remediation = { status: "failed", reason: error.message };
            }
            this.state.remediations[remediationTask.taskId] = { status: remediation.status, completedAt: new Date().toISOString(), result: remediation };
            await this.store.save(this.state);
            await this.log("tirion.remediation.execution", { identity, taskId: remediationTask.taskId, execution: remediation });
          }
        }
        const report = { type: "tirion-qa-investigation", repository, ...handoff.diagnosis, tirionRemediation: remediation, omega: { runId: handoff.runId, traceId: handoff.traceId, handoff: handoff.handoff } };
        await this.log("investigation.completed", { identity, report });
        console.log(JSON.stringify(report, null, 2));
        this.state.processed[identity] = { state: status.state, workflowStatus: "completed", processedAt: new Date().toISOString(), runId: handoff.runId };
      } catch (error) {
        await this.log("investigation.failed", { identity, error: error.message });
        this.state.processed[identity] = { state: status.state, workflowStatus: "failed", lastAttemptAt: new Date().toISOString(), error: error.message };
      }
      await this.store.save(this.state);
    }
  }

  async log(step, details = {}) {
    await this.store.log(this.logDirectory, { step, ...details });
  }

  async runOnce() {
    this.state = await this.store.load();
    for (const repository of this.repositories) {
      const pullRequests = await fetchPullRequests(repository, this.token, this.label);
      await this.log("watcher.pull_requests_loaded", { repository, count: pullRequests.length });
      for (const pullRequest of pullRequests) await this.inspect(repository, pullRequest);
    }
    this.state.updatedAt = new Date().toISOString();
    await this.store.save(this.state);
  }
}
