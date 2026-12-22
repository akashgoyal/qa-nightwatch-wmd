import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const OUTPUT_LIMIT = 2 * 1024 * 1024;
const STDERR_LIMIT = 4_000;

function redactSecrets(value) {
  const secrets = Object.entries(process.env)
    .filter(([name, secret]) => /KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL|AUTH/i.test(name) && secret && secret.length >= 4)
    .map(([, secret]) => secret);
  if (typeof value === "string") return secrets.reduce((text, secret) => text.split(secret).join("[REDACTED]"), value);
  if (Array.isArray(value)) return value.map(redactSecrets);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, redactSecrets(item)]));
  return value;
}

function captureProcess(command, args, { cwd, prompt, timeoutMs, spawnImpl }) {
  return new Promise((resolve) => {
    let child;
    let stdout = "";
    let stderr = "";
    let outputTooLarge = false;
    let timedOut = false;
    let finished = false;
    let timeout;
    let forceKill;
    const started = Date.now();
    const finish = (details) => {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      clearTimeout(forceKill);
      resolve({ ...details, stdout, stderr: stderr.slice(-STDERR_LIMIT), outputTooLarge, timedOut, durationMs: Date.now() - started });
    };
    const stop = () => {
      try { child?.kill("SIGTERM"); } catch {}
      forceKill = setTimeout(() => { try { child?.kill("SIGKILL"); } catch {} }, 5_000);
    };
    try {
      const env = { ...process.env };
      delete env.GITHUB_TOKEN;
      child = spawnImpl(command, args, { cwd, env, stdio: ["pipe", "pipe", "pipe"], shell: false });
    } catch (error) {
      finish({ exitCode: null, signal: null, spawnError: { name: error.name, message: error.message, code: error.code ?? null } });
      return;
    }
    const collect = (target, chunk) => {
      if (target === "stdout" && Buffer.byteLength(stdout) + chunk.length > OUTPUT_LIMIT) {
        outputTooLarge = true;
        stop();
        return;
      }
      if (target === "stdout") stdout += chunk.toString();
      else stderr = (stderr + chunk.toString()).slice(-STDERR_LIMIT);
    };
    child.stdout.on("data", (chunk) => collect("stdout", chunk));
    child.stderr.on("data", (chunk) => collect("stderr", chunk));
    child.stdin.on("error", () => {});
    child.once("error", (error) => finish({
      exitCode: null,
      signal: null,
      spawnError: { name: error.name, message: error.message, code: error.code ?? null }
    }));
    child.once("close", (exitCode, signal) => finish({ exitCode, signal: signal ?? null }));
    timeout = setTimeout(() => {
      timedOut = true;
      stop();
    }, timeoutMs);
    child.stdin.end(prompt);
  });
}

export async function runTirionHeadless({ workspacePath, prompt, outputSchema, command = "tirion", spawnImpl = spawn, timeoutMs = 30 * 60_000 }) {
  const startedAt = new Date().toISOString();
  const schemaDirectory = await mkdtemp(join(tmpdir(), "omega-tirion-schema-"));
  const schemaPath = join(schemaDirectory, "result.schema.json");
  const sonarHost = new URL(process.env.SONAR_HOST_URL || "https://sonarcloud.io").hostname;
  const networkHosts = [...new Set(["github.com", "api.github.com", sonarHost])].join(",");
  const args = [
    "--allow-network=" + networkHosts,
    "--cd", workspacePath,
    "--mode", "build",
    "--prompt", "-",
    "--format", "result-json",
    "--output-schema", `@${schemaPath}`,
    "--output-schema-retries", "1",
    "--prompt-permission-mode", "fail-on-ask"
  ];
  try {
    await writeFile(schemaPath, `${JSON.stringify(outputSchema, null, 2)}\n`, { mode: 0o600 });
    const processResult = await captureProcess(command, args, { cwd: workspacePath, prompt, timeoutMs, spawnImpl });
    let result;
    let parseError;
    if (processResult.stdout.trim()) {
      try {
        result = JSON.parse(processResult.stdout);
      } catch (error) {
        parseError = error.message;
      }
    }
    return {
      startedAt,
      completedAt: new Date().toISOString(),
      command,
      cwd: workspacePath,
      arguments: args.map((argument) => argument === prompt ? "<stdin>" : argument),
      exitCode: processResult.exitCode,
      signal: processResult.signal,
      timedOut: processResult.timedOut,
      outputTooLarge: processResult.outputTooLarge,
      spawnError: processResult.spawnError ?? null,
      parseError: parseError ?? null,
      stderr: redactSecrets(processResult.stderr),
      result: result ? redactSecrets(result) : null,
      durationMs: processResult.durationMs
    };
  } finally {
    await rm(schemaDirectory, { recursive: true, force: true });
  }
}
