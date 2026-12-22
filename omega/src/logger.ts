import { mkdir, readFile, rename, writeFile, appendFile } from "node:fs/promises";
import { join } from "node:path";

export class DurableStore {
  constructor(directory) {
    this.directory = directory;
    this.checkpointPath = join(directory, "checkpoint.json");
  }

  async load() {
    try {
      return JSON.parse(await readFile(this.checkpointPath, "utf8"));
    } catch (error) {
      if (error.code === "ENOENT") return { processed: {}, updatedAt: null };
      throw error;
    }
  }

  async save(state) {
    await mkdir(this.directory, { recursive: true });
    const temporaryPath = `${this.checkpointPath}.tmp`;
    await writeFile(temporaryPath, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
    await rename(temporaryPath, this.checkpointPath);
  }

  async log(directory, event) {
    await mkdir(directory, { recursive: true });
    const filename = `${new Date().toISOString().replace(/[:.]/g, "-")}.jsonl`;
    const record = { timestamp: new Date().toISOString(), ...event };
    await appendFile(join(directory, filename), `${JSON.stringify(record)}\n`, { mode: 0o600 });
  }
}
