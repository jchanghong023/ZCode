import { once } from "node:events";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { instance } from "../../../packages/server/src/production/managed-service/shared.js";

interface ManagedResult {
  ok: boolean; running: boolean; state: string; root: string; generation: string; workerGeneration: string;
  pid: number; supervisorPid: number; addresses: string[]; lastFailure: string; configPath: string;
  error: { code: string }; instances: ManagedResult[]; zone?: string;
  activeTasks?: number;
  configRevision?: string;
  modelProbe?: { available: boolean; checkedAt: string; reason?: string; code?: string };
  handoff?: { draining: boolean; transfer?: { status: string; sequence?: number } };
}
const script = fileURLToPath(new URL("./managed-fixture.ts", import.meta.url));
export const windows = process.platform === "win32";
export const zone = windows ? "yellow" : "red";

export async function isolatedManagement() {
  const directory = await mkdtemp(join(tmpdir(), "aireq process test "));
  const root = join(directory, "root");
  const run = async (...args: string[]) => {
    const child = spawn(process.execPath, [script, ...args, "--root", root, "--json"], {
      stdio: ["ignore", "pipe", "pipe"], windowsHide: true,
      env: { ...process.env, OMP_CONFIG_ROOT: join(directory, "omp"), XDG_STATE_HOME: join(directory, "state"), LOCALAPPDATA: join(directory, "state") },
    });
    const stdout: string[] = [];
    const stderr: string[] = [];
    child.stdout.setEncoding("utf8").on("data", (text: string) => stdout.push(text));
    child.stderr.setEncoding("utf8").on("data", (text: string) => stderr.push(text));
    const [exit] = await once(child, "close");
    const diagnostic = stderr.join("");
    try { return { result: JSON.parse(stdout.join("")) as ManagedResult, exit: Number(exit), stderr: diagnostic }; }
    catch (error) { throw new Error(`管理命令 ${args.join(" ")} 未返回一条 JSON：${stdout.join("")} ${diagnostic}`, { cause: error }); }
  };
  const control = async (operation: "status" | "stop", generation: string) => {
    const target = instance({ product: "aireq", productRoot: await realpath(root), zone });
    const metadata = windows ? join(directory, "state", "AIReq-OMP-Control") : target.directory;
    const identity = JSON.parse(await readFile(join(metadata, `${target.key}.identity`), "utf8")) as { key: string; token: string };
    const socket = createConnection(target.endpoint);
    socket.setTimeout(1800, () => socket.destroy(new Error("management fixture IPC timeout")));
    socket.once("connect", () => socket.write(`${JSON.stringify({ ...identity, generation, operation, policy: "force" })}\n`));
    const chunks: Buffer[] = [];
    socket.on("data", (chunk: Buffer) => chunks.push(chunk));
    await once(socket, "close");
    return Buffer.concat(chunks).toString("utf8");
  };
  return {
    directory, root, zoneRoot: join(root, zone), run, control,
    startupLog: join(directory, "state", windows ? "AIReq" : "aireq", "startup.log"),
    cleanup: async (flags: string[] = []) => {
      try { await run("stop", "--force", ...flags); }
      finally { await rm(directory, { recursive: true, force: true }); }
    },
  };
}
