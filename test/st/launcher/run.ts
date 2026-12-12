import { spawn } from "node:child_process";
import { selectStLaunchMode } from "../launch-options.js";
import { childExitCode, stopManagedChild, withManagedStBackends } from "./backend.js";

const args = process.argv.slice(2);
const flags = args.includes("--") ? args.slice(0, args.indexOf("--")) : args;

async function runVitest(env: NodeJS.ProcessEnv, signal?: AbortSignal): Promise<number> {
  signal?.throwIfAborted();
  const child = spawn(
    process.execPath,
    [
      "--bun",
      "./node_modules/vitest/vitest.mjs",
      "run",
      "--project",
      "st",
      "--bail=0",
      "--reporter=default",
      "--reporter=json",
      "--outputFile.json=.tmp/st.json",
      ...args,
    ],
    { env, stdio: "inherit", detached: signal !== undefined && process.platform !== "win32" },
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
  const mode = selectStLaunchMode(process.env);
  if (
    mode === "external" ||
    flags.some((arg) => ["--help", "-h", "--version", "-v"].includes(arg))
  ) {
    return runVitest(process.env);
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
    const status = await withManagedStBackends(process.env, interrupted.signal, runVitest);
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
