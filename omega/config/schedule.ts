export function required(name, env = process.env) {
  const value = env[name]?.trim();
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

export function readWatcherConfig(env = process.env) {
  const intervalSeconds = Number.parseInt(env.POLL_INTERVAL_SECONDS ?? "300", 10);
  if (!Number.isFinite(intervalSeconds) || intervalSeconds < 30) throw new Error("POLL_INTERVAL_SECONDS must be an integer of at least 30");
  return {
    repositories: required("GITHUB_REPOSITORIES", env).split(",").map((value) => value.trim()).filter(Boolean),
    token: required("GITHUB_TOKEN", env),
    intervalSeconds,
    label: env.QA_PR_LABEL ?? "",
    environment: env.QA_ENVIRONMENT ?? "qa",
    stateDirectory: env.STATE_DIR ?? "./omega/checkpoint/runtime",
    runsDirectory: env.RUNS_DIR ?? "./runs",
    nightStart: env.NIGHT_START ?? "20:00",
    nightEnd: env.NIGHT_END ?? "07:00"
  };
}

export async function runPollingLoop({ team, store, intervalSeconds, runsDirectory }) {
  let stopping = false;
  process.once("SIGINT", () => { stopping = true; });
  process.once("SIGTERM", () => { stopping = true; });
  while (!stopping) {
    try {
      await team.runOnce();
    } catch (error) {
      await store.log(runsDirectory, { step: "watcher.cycle_failed", error: error.message });
      console.error(error);
    }
    if (!stopping) await new Promise((resolve) => setTimeout(resolve, intervalSeconds * 1000));
  }
}
