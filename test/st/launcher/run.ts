import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { selectStLaunchMode } from "../launch-options.js";
import { childExitCode, stopManagedChild, withManagedStBackends } from "./backend.js";

const args = process.argv
  .slice(2)
  .map((arg) => arg.replace(/^--testNamePattern(?==|$)/, "--test-name-pattern"));
const flags = args.includes("--") ? args.slice(0, args.indexOf("--")) : args;

async function runSt(env: NodeJS.ProcessEnv, signal?: AbortSignal): Promise<number> {
  await mkdir(".tmp", { recursive: true });
  signal?.throwIfAborted();
  const child = spawn(
    process.execPath,
    [
      "test",
      "--config=test/st/bunfig.toml",
      "--tsconfig-override=test/st/tsconfig.json",
      `--timeout=${Number(env.ST_TIMEOUT_MS) || 120_000}`,
      "--reporter=junit",
      "--reporter-outfile=.tmp/st.xml",
      ...args,
      "--parallel=1",
      "--max-concurrency=1",
    ],
    {
      env: { ...env, ST_RUN_ID: randomUUID() },
      stdio: "inherit",
      detached: signal !== undefined && process.platform !== "win32",
    },
  );
  const exited = childExitCode(child);
  let stopping: Promise<void> | undefined;
  const stop = () => {
    stopping = stopManagedChild(child, exited);
  };
  signal?.addEventListener("abort", stop, { once: true });
  try {
    return await exited;
  } finally {
    signal?.removeEventListener("abort", stop);
    if (stopping) await stopping;
  }
}

async function main(): Promise<number> {
  if (flags.some((arg) => arg === "--version" || arg === "-v")) {
    console.log(Bun.version);
    return 0;
  }
  if (flags.some((arg) => arg === "--help" || arg === "-h")) {
    return childExitCode(spawn(process.execPath, ["test", "--help"], { stdio: "inherit" }));
  }
  if (selectStLaunchMode(process.env) === "external") {
    return runSt(process.env);
  }

  const interrupted = new AbortController();
  let interruptStatus: number | undefined;
  const interrupt = (status: number, signal: string) => {
    if (interrupted.signal.aborted) return;
    interruptStatus = status;
    interrupted.abort(new Error(`ST 已中断（${signal}）。`));
  };
  const sigint = () => interrupt(130, "SIGINT");
  const sigterm = () => interrupt(143, "SIGTERM");
  process.on("SIGINT", sigint);
  process.on("SIGTERM", sigterm);
  try {
    const status = await withManagedStBackends(process.env, interrupted.signal, runSt);
    return interruptStatus ?? status;
  } catch (error) {
    if (interruptStatus !== undefined) return interruptStatus;
    throw error;
  } finally {
    process.off("SIGINT", sigint);
    process.off("SIGTERM", sigterm);
  }
}

try {
  process.exitCode = await main();
} catch (error) {
  console.error(error);
  process.exitCode = 1;
}
