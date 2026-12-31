import { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { lstat, mkdir, open, readFile, rename, rm, writeFile } from "node:fs/promises";
import { createConnection, createServer, type Socket } from "node:net";
import { dirname, join } from "node:path";
import { dlopen, FFIType } from "bun:ffi";
import { readYellowHandoffStatus } from "../../aireq/handoff-sender.js";
import { readPersistedRedHandoffStatus } from "../../aireq/zone-receiver.js";
import { readDeploymentConfig } from "../options.js";
import { CommandError, commandFailure, errorCode, type CommandFailure, type Instance, type RuntimeValues, type Status, type StopPolicy } from "./shared.js";

const windows = process.platform === "win32";
const limit = 256 * 1024;
export const pollMs = 75;

interface Identity { key: string; generation: string; token: string }
interface Request extends Identity { operation: "status" | "stop"; policy?: StopPolicy }
interface Response extends Omit<Identity, "token"> {
  status?: Status;
  failure?: CommandFailure;
}

function path(target: Instance, suffix: string) {
  return join(target.directory, `${target.key}.${suffix}`);
}

async function privateDirectory(target: Instance, create: boolean) {
  if (create) await mkdir(target.directory, { recursive: true, mode: 0o700 });
  const stat = await lstat(target.directory).catch((error: unknown) => {
    if (!create && errorCode(error) === "ENOENT") return undefined;
    throw error;
  });
  if (!stat) return false;
  if (!stat.isDirectory() || (!windows && (stat.uid !== process.getuid!() || (stat.mode & 0o077) !== 0))) {
    throw new Error(`本机管理目录不属于当前用户或权限不安全：${target.directory}`);
  }
  return true;
}

async function save(target: Instance, suffix: string, value: unknown) {
  const dest = path(target, suffix);
  const tmp = `${dest}.${randomUUID()}.tmp`;
  await writeFile(tmp, JSON.stringify(value), { flag: "wx", mode: 0o600 });
  try {
    await rename(tmp, dest);
  } finally {
    await rm(tmp, { force: true });
  }
}

async function load(target: Instance, suffix: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path(target, suffix), "utf8"));
  } catch (error) {
    if (errorCode(error) !== "ENOENT" && !(error instanceof SyntaxError)) throw error;
  }
}

async function listen(endpoint: string, connection: (socket: Socket) => void) {
  const server = createServer(connection);
  const listening = Promise.withResolvers<void>();
  server.once("error", listening.reject);
  server.listen(endpoint, () => {
    server.off("error", listening.reject);
    listening.resolve();
  });
  await listening.promise;
  return () => {
    const closed = Promise.withResolvers<void>();
    server.close((error) => error ? closed.reject(error) : closed.resolve());
    return closed.promise;
  };
}

function conflict(target: Instance) {
  return new CommandError(3, "instance-busy", `${target.product}${target.zone ? `/${target.zone}` : ""} 正在运行或由另一管理命令占用。`);
}

// Kernel-owned locks survive stale metadata, but never survive the owning process.
let linuxLocks: { symbols: { flock(fd: number, operation: number): number } } | undefined;
async function acquire(target: Instance, role: "manager" | "writer" | "configuration", connection = (socket: Socket) => { socket.destroy(); }) {
  await privateDirectory(target, true);
  const endpoint = role === "manager" ? target.endpoint : `${target.endpoint}.${role}`;
  if (windows) {
    try {
      return await listen(endpoint, connection);
    } catch (error) {
      if (errorCode(error) === "EADDRINUSE" || errorCode(error) === "EACCES") throw conflict(target);
      throw error;
    }
  }
  const file = await open(path(target, `${role}.lock`), "a", 0o600);
  let close: (() => Promise<void>) | undefined;
  try {
    linuxLocks ??= dlopen("libc.so.6", { flock: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 } });
    if (linuxLocks.symbols.flock(file.fd, 2 | 4) !== 0) throw conflict(target);
    if (role === "manager") {
      await rm(endpoint, { force: true });
      close = await listen(endpoint, connection);
    }
  } catch (error) {
    await file.close();
    throw error;
  }
  return async () => {
    try { await close?.(); } finally { await file.close(); }
  };
}

export function acquireWriter(target: Instance) {
  return acquire(target, "writer");
}

export async function withConfiguration<T>(target: Instance, action: () => Promise<T>): Promise<T> {
  const release = await acquire(target, "configuration");
  try { return await action(); } finally { await release(); }
}

export async function withUnavailableInstance<T>(target: Instance, action: () => Promise<T>): Promise<T> {
  const releaseManager = await acquire(target, "manager");
  try {
    const releaseWriter = await acquireWriter(target);
    try { return await action(); } finally { await releaseWriter(); }
  } finally {
    await releaseManager();
  }
}

function readLine(socket: Socket, request: boolean): Promise<unknown> {
  const line = Promise.withResolvers<unknown>();
  let data = "";
  socket.setEncoding("utf8");
  socket.setTimeout(1800, () => socket.destroy(new Error("本机管理通信超时。")));
  socket.on("error", line.reject);
  socket.once("close", () => line.reject(Object.assign(new Error("本机管理通信提前关闭。"), { code: "IPC_CLOSED" })));
  socket.on("data", (chunk: string) => {
    data += chunk;
    if (data.length > limit) {
      socket.destroy(new Error("本机管理消息过大。"));
      return;
    }
    const newline = data.indexOf("\n");
    if (newline < 0) return;
    socket.pause();
    try { line.resolve(JSON.parse(data.slice(0, newline))); }
    catch (error) { line.reject(error); }
    if (!request) socket.destroy();
  });
  return line.promise;
}

export async function serveManager(
  target: Instance,
  generation: string,
  handle: (request: Request) => Promise<Status>,
) {
  const id = { key: target.key, generation, token: randomUUID() + randomUUID() };
  const release = await acquire(target, "manager", (socket) => {
    void (async () => {
      try {
        const request = (await readLine(socket, true)) as Request;
        if (!request || request.key !== id.key || request.generation !== id.generation || request.token !== id.token) {
          socket.destroy();
          return;
        }
        const reply: Response = { key: id.key, generation: id.generation };
        try {
          if (request.operation !== "status" && !(request.operation === "stop" && ["idle", "wait", "force"].includes(request.policy!))) {
            throw new CommandError(2, "invalid-request", "无效的管理请求。");
          }
          reply.status = await handle(request);
        } catch (error) {
          reply.failure = commandFailure(error);
        }
        socket.end(`${JSON.stringify(reply)}\n`);
      } catch { socket.destroy(); }
    })();
  });
  try {
    // The pipe is authenticated by the session token in the current user's private directory.
    await save(target, "identity", id);
    await rm(path(target, "failure"), { force: true });
  } catch (error) {
    await release();
    throw error;
  }
  return async () => {
    try { await rm(path(target, "identity"), { force: true }); }
    finally { await release(); }
  };
}

async function request(target: Instance, operation: "status" | "stop", expected?: string, policy?: StopPolicy): Promise<Status | undefined> {
  if (!(await privateDirectory(target, false))) return;
  const id = await load(target, "identity") as Identity | undefined;
  if (!id) return;
  if (id.key !== target.key || !id.generation || !id.token) throw new Error("本机管理标识无效。");
  if (expected && expected !== id.generation) throw new CommandError(3, "generation-changed", "运行代次已变更，请重新查询。");
  const socket = createConnection(target.endpoint);
  const answer = readLine(socket, false);
  socket.once("connect", () => socket.write(`${JSON.stringify({ ...id, operation, policy })}\n`));
  try {
    const reply = (await answer) as Response;
    if (!reply || reply.key !== target.key || reply.generation !== id.generation) throw new Error("本机管理响应实例或代次不匹配。");
    if (reply.failure) throw new CommandError(reply.failure.exit, reply.failure.code, reply.failure.message);
    if (!reply.status) throw new Error("本机管理回复缺少状态。");
    return reply.status;
  } catch (error) {
    const code = errorCode(error);
    if (code === "ENOENT" || code === "ECONNREFUSED") return;
    if (code === "IPC_CLOSED" && !(await load(target, "identity"))) return;
    throw error;
  } finally { socket.destroy(); }
}

async function readConfiguredCloud(target: Instance): Promise<RuntimeValues["cloud"] | undefined> {
  try {
    const deployment = await readDeploymentConfig(
      ["--root", target.productRoot, ...(target.zone ? ["--zone", target.zone] : [])],
      "offline", dirname(process.execPath),
    );
    return deployment.cloud;
  } catch {
    // 状态查询不初始化配置：缺失或损坏时省略已保存配置值，不猜测云龙模式。
    return undefined;
  }
}

async function readPersistedHandoff(target: Instance): Promise<unknown> {
  if (!target.zone) return undefined;
  const file = join(target.productRoot, target.zone, "aireq.sqlite");
  try {
    if (!(await lstat(file)).isFile()) return undefined;
  } catch {
    return undefined;
  }
  try {
    const database = new Database(file, { readonly: true, strict: true });
    try {
      const records = {
        get<T>(name: string): T | undefined {
          const row = database.query<{ value: string }, [string]>(
            "SELECT value FROM records WHERE name=?",
          ).get(name);
          return row ? JSON.parse(row.value) as T : undefined;
        },
        entries<T>(prefix: string): [string, T][] {
          return database.query<{ name: string; value: string }, [string]>(
            "SELECT name,value FROM records WHERE instr(name,?)=1",
          ).all(prefix).map((row) => [row.name.slice(prefix.length), JSON.parse(row.value) as T]);
        },
      };
      return target.zone === "yellow"
        ? readYellowHandoffStatus(records)
        : readPersistedRedHandoffStatus(records);
    } finally {
      database.close();
    }
  } catch {
    // 只读打开现有数据库，不初始化或修复；缺失、损坏或被占用时省略旧交接记录。
    return undefined;
  }
}

export async function readStatus(target: Instance): Promise<Status> {
  const live = await request(target, "status");
  if (live) return live;
  let status: Status = { state: "stopped", running: false };
  if (await privateDirectory(target, false)) {
    const failure = await load(target, "failure") as Status | undefined;
    if (failure) status = failure;
  }
  const [cloud, handoff] = await Promise.all([readConfiguredCloud(target), readPersistedHandoff(target)]);
  return {
    ...status,
    ...(cloud === undefined ? {} : { configuredCloud: cloud }),
    ...(handoff === undefined ? {} : { handoff }),
  };
}

export function recordFailure(target: Instance, status: Status) {
  return save(target, "failure", { ...status, failedAt: Date.now() });
}

export async function stopInstance(target: Instance, policy: StopPolicy, expectedGeneration?: string) {
  const status = await readStatus(target);
  if (expectedGeneration && status.supervisorPid && status.generation !== expectedGeneration) {
    throw new CommandError(3, "generation-changed", "运行代次已变更，请重新查询。");
  }
  if (!status.supervisorPid || !status.generation) {
    // A lost supervisor must not make an extant writer appear safe to replace.
    await withUnavailableInstance(target, async () => {});
    return status;
  }
  await request(target, "stop", status.generation, policy);
  const deadline = policy === "wait" ? undefined : Date.now() + 10_000;
  for (;;) {
    const current = await readStatus(target);
    if (!current.supervisorPid) {
      try {
        await withUnavailableInstance(target, async () => {});
        if (current.state === "failed") throw new CommandError(1, "stop-failed", current.lastFailure ?? "停止失败。");
        return current;
      } catch (error) {
        if (!(error instanceof CommandError && error.commandExit === 3)) throw error;
      }
    } else if (current.generation !== status.generation) {
      throw new CommandError(3, "generation-changed", "原代次已退出，但另一代次已经启动。");
    }
    if (deadline !== undefined && Date.now() >= deadline) {
      throw new CommandError(1, "stop-timeout", "未在等待期限内确认资源释放，请查询 status 或 doctor；必要时明确使用 --force。");
    }
    await Bun.sleep(pollMs);
  }
}
