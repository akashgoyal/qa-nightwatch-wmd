import "dotenv/config";
import { QATeam } from "../workflows/deployment-watch.ts";
import { readWatcherConfig, runPollingLoop } from "../config/schedule.ts";
import { DurableStore } from "./logger.ts";

const config = readWatcherConfig();
const store = new DurableStore(config.stateDirectory);
const team = new QATeam({
  token: config.token,
  repositories: config.repositories,
  label: config.label,
  environment: config.environment,
  store,
  logDirectory: config.runsDirectory
});
await runPollingLoop({ team, store, intervalSeconds: config.intervalSeconds, runsDirectory: config.runsDirectory });
