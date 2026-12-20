import { Database } from "bun:sqlite";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, rm, stat } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { createServiceLogger, diagnosticError } from "@zcode/services/logger";

const execute = promisify(execFile);
const logger = createServiceLogger("sdk-archive");
const progressIntervalMs = 15_000;

type ArchiveProgress = { stage: string };

class ArchiveValidationError extends Error {
  constructor(readonly reason: string, message: string) {
    super(message);
  }
}

function archiveFailure(stage: string, cause: unknown) {
  const code = (cause as { code?: unknown } | undefined)?.code;
  logger.error(undefined, "OMP SDK archive preparation failed", {
    operation: "prepare-sdk-archive",
    stage,
    ...(typeof code === "number" && Number.isInteger(code) && { exitCode: code }),
    ...(cause instanceof ArchiveValidationError && { reason: cause.reason }),
    error: diagnosticError(cause),
  });
}

async function assertSdk(root: string, progress: ArchiveProgress): Promise<void> {
  progress.stage = "read-manifest";
  const manifest = await Bun.file(join(root, "omp-sdk.json")).json();
  progress.stage = "check-manifest-compatibility";
  if (
    manifest.format !== 1 ||
    manifest.platform !== process.platform ||
    manifest.arch !== process.arch ||
    manifest.bun !== Bun.version ||
    typeof manifest.version !== "string" ||
    !Array.isArray(manifest.addons) ||
    manifest.addons.length === 0
  ) {
    throw new ArchiveValidationError(
      "incompatible-manifest",
      `不兼容的 OMP SDK ZIP，需要 ${process.platform}-${process.arch}、Bun ${Bun.version} 的格式 1 归档。`,
    );
  }
  progress.stage = "check-native-modules";
  for (const addon of manifest.addons) {
    if (
      typeof addon !== "string" ||
      !/^[\w.-]+\.node$/.test(addon) ||
      !(await lstat(join(root, "packages", "natives", "native", addon))).isFile()
    ) {
      throw new ArchiveValidationError("native-module-missing", "OMP SDK ZIP 缺少清单指定的原生模块。");
    }
  }
}

async function extract(zip: string, root: string, progress: ArchiveProgress): Promise<void> {
  progress.stage = "list-archive";
  const windows = process.platform === "win32";
  const tool = windows ? "tar.exe" : "unzip";
  const lines = async (args: string[]) => {
    const { stdout } = await execute(tool, args, {
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
      windowsHide: true,
    });
    return stdout.trimEnd().split(/\r?\n/);
  };
  const listings = [
    lines(windows ? ["-tf", zip] : ["-Z1", zip]),
    lines(windows ? ["-tvf", zip] : ["-Z", "-l", zip]),
  ] as const;
  const [names, details] = await Promise.all(listings).catch(async (error: unknown) => {
    // Windows 上先失败的 tar.exe 不会关闭另一个进程持有的 ZIP 句柄；须等两个读取退出再清理快照，保留首次列档错误。
    await Promise.allSettled(listings);
    throw error;
  });
  progress.stage = "validate-archive-entries";
  const modes = details.filter((line) => /^[-dlbcpsh?]\S{9}\s/.test(line));
  if (
    modes.length !== names.length ||
    modes.some((line) => !line.startsWith("-") && !line.startsWith("d"))
  )
    throw new ArchiveValidationError("unsupported-entry-type", "OMP SDK ZIP 只能包含文件及目录。");
  for (const name of names) {
    if (name === "./") continue;
    const parts = name.replace(/^\.\//, "").replace(/\/$/, "").split("/");
    if (
      /[\\:\p{Cc}]/u.test(name) ||
      parts.some(
        (p) =>
          !p ||
          p === "." ||
          p === ".." ||
          /[. ]$|^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p),
      )
    )
      throw new ArchiveValidationError("invalid-entry-path", "OMP SDK ZIP 中包含无效的文件路径。");
  }
  progress.stage = "extract-archive";
  await execute(tool, windows ? ["-xf", zip, "-C", root] : ["-oq", zip, "-d", root], {
    windowsHide: true,
  });
}

async function runBun(root: string, args: string[]): Promise<void> {
  const child = Bun.spawn([process.execPath, ...args], {
    cwd: root,
    stdout: "ignore",
    stderr: "ignore",
  });
  const code = await child.exited;
  if (code !== 0)
    throw Object.assign(new Error(`准备 OMP SDK ZIP 失败：bun ${args.join(" ")}`), { code });
}

/** SDK 自己的锁文件及生成器在归档内运行。发布包直接注入编译时嵌入的 SDK。 */
export async function prepareOmpSdkArchive(): Promise<string> {
  const cache = resolve(".zcode-runtime/sdk");
  const zip = resolve(
    process.env["OMP_SDK_ZIP"] || join(cache, `omp-sdk-${process.platform}-${process.arch}.zip`),
  );
  const progress: ArchiveProgress = { stage: "locate-archive" };
  try {
    if (!zip.toLowerCase().endsWith(".zip") || !(await stat(zip)).isFile())
      throw new ArchiveValidationError("not-a-zip-file", "OMP SDK archive is not a ZIP file");
  } catch (error) {
    archiveFailure(progress.stage, error);
    throw new Error(`找不到 OMP SDK ZIP：${zip}。请通过 OMP_SDK_ZIP 指定本平台的归档。`);
  }
  logger.info(undefined, "开始准备 OMP SDK 归档");
  // 等锁、解包及安装均可能长时间无输出；只记录进度，不改变等待上限。
  const startedAt = performance.now();
  const timer = setInterval(() => {
    logger.info(undefined, "OMP SDK 归档仍在准备", {
      stage: progress.stage,
      elapsedSeconds: Math.floor((performance.now() - startedAt) / 1000),
    });
  }, progressIntervalMs);
  try {
    return await prepareArchive(zip, cache, progress);
  } catch (error) {
    archiveFailure(progress.stage, error);
    throw error;
  } finally {
    clearInterval(timer);
  }
}

async function prepareArchive(zip: string, cache: string, progress: ArchiveProgress): Promise<string> {
  progress.stage = "read-archive";
  // 同一份字节用于计算缓存键和解包，归档在启动期间被替换也不会混用两个版本。
  const bytes = await readFile(zip);
  const digest = createHash("sha256").update(bytes).digest("hex");
  // 留空和未设置一样不指定摘要；非空覆盖值必须匹配归档。
  progress.stage = "verify-checksum";
  const expected = process.env["OMP_SDK_SHA256"]?.trim().toLowerCase();
  if (expected && expected !== digest)
    throw new ArchiveValidationError("checksum-mismatch", "OMP SDK ZIP 的 SHA-256 校验失败。");
  const directory = join(cache, "cache", digest);
  const runtime = join(directory, "runtime");
  progress.stage = "prepare-cache";
  await mkdir(directory, { recursive: true });
  progress.stage = "open-cache-lock";
  const lock = new Database(join(directory, "preparation.sqlite"), { create: true, strict: true });
  try {
    // Bun 在 Windows 创建指向绝对路径的 workspace 联接，安装后移动目录会破坏这些联接。
    // 在最终路径安装，以 SQLite 提交作为整套 SDK 可见的时刻；进程退出时系统自动释放锁。
    progress.stage = "acquire-cache-lock";
    lock.exec("PRAGMA busy_timeout=200");
    let waitingForOtherInstance = false;
    for (;;) {
      try {
        lock.exec("BEGIN IMMEDIATE");
        break;
      } catch (error) {
        if ((error as { code?: string }).code !== "SQLITE_BUSY") throw error;
        if (!waitingForOtherInstance) {
          waitingForOtherInstance = true;
          logger.info(undefined, "正在等待另一实例准备 OMP SDK");
        }
        await Bun.sleep(100);
      }
    }
    progress.stage = "read-cache-record";
    lock.exec("CREATE TABLE IF NOT EXISTS prepared (digest TEXT PRIMARY KEY)");
    if (!lock.query("SELECT digest FROM prepared WHERE digest=?").get(digest)) {
      progress.stage = "prepare-runtime";
      if (dirname(runtime) !== directory || basename(runtime) !== "runtime")
        throw new Error("SDK 缓存路径无效。");
      await rm(runtime, { recursive: true, force: true });
      await mkdir(runtime);
      const snapshot = join(directory, "input.zip");
      try {
        progress.stage = "write-archive-snapshot";
        await Bun.write(snapshot, bytes);
        await extract(snapshot, runtime, progress);
        await assertSdk(runtime, progress);
        progress.stage = "install-dependencies";
        await runBun(runtime, ["install", "--frozen-lockfile", "--ignore-scripts"]);
        progress.stage = "build-stats";
        await runBun(runtime, ["--cwd=packages/stats", "run", "gen:stats"]);
        progress.stage = "build-export-viewer";
        await runBun(runtime, ["--cwd=packages/collab-web", "run", "gen:export-viewer"]);
      } finally {
        const previousStage = progress.stage;
        progress.stage = "remove-archive-snapshot";
        await rm(snapshot, { force: true });
        progress.stage = previousStage;
      }
      progress.stage = "write-cache-record";
      lock.query("INSERT INTO prepared VALUES (?)").run(digest);
    } else {
      await assertSdk(runtime, progress);
    }
    progress.stage = "commit-cache";
    lock.exec("COMMIT");
    return runtime;
  } finally {
    const previousStage = progress.stage;
    progress.stage = "close-cache-lock";
    lock.close();
    progress.stage = previousStage;
  }
}
