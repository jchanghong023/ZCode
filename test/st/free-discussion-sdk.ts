import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { pathToFileURL } from "node:url";
import JSZip from "jszip";
import type { Session } from "../../packages/server/src/production/omp-sdk.js";

export interface DiscussionJournal {
  id: string;
  userTexts: string[];
}

export const discussionFixtureResult = "ST-DISCUSSION ";

function report(value: unknown) {
  process.stdout.write(`${discussionFixtureResult}${JSON.stringify(value)}\n`);
}

function journal({ sessionManager }: Session): DiscussionJournal {
  const header = sessionManager.getHeader();
  if (!header) throw new Error("ST 原生日志缺少会话标识。");
  const userTexts = sessionManager
    .buildSessionContext({ transcript: true })
    .messages.flatMap(({ role, content }) =>
      role === "user"
        ? [
            typeof content === "string"
              ? content
              : content?.map((block) => (block.type === "text" ? block.text : "")).join("") ?? "",
          ]
        : [],
    );
  return { id: header.id, userTexts };
}

async function hostLeaseDaemon() {
  if (!process.env.OMP_DAEMON_DIR) throw new Error("ST 缺少独占 OMP 租约目录。");
  // Vitest 只读取输出前缀，不加载依赖 Bun 原生能力的 SDK 归档。
  const { prepareOmpSdkArchive } = await import("../../packages/server/src/production/sdk-archive.js");
  const directory = join(await prepareOmpSdkArchive(), "packages", "coding-agent", "src", "daemon");
  const [server, client] = await Promise.all(
    ["server", "client"].map((name) => import(pathToFileURL(join(directory, `${name}.ts`)).href)),
  );
  // 冷归档要解包、安装并生成 SDK 资源；只有 SDK 模块可用后才计量真实租约启动时间。
  process.stdout.write("daemon-starting\n");
  const finished: Promise<void> = server!.startDaemonFromEnvironment();
  // 由真实客户端完成握手，不能把生成 token 或 socket 文件当成已经能授予租约。
  async function waitForHandshake() {
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      const connected: { welcome: { daemon: { pid: number } }; close(): void } | undefined =
        await client!.probeDaemon();
      if (connected) {
        const { pid } = connected.welcome.daemon;
        connected.close();
        if (pid !== process.pid) throw new Error("ST 不允许借用其他 OMP 租约守护进程。");
        return;
      }
      await Bun.sleep(30);
    }
    throw new Error("OMP 租约守护进程握手超时。");
  }
  await Promise.race([
    waitForHandshake(),
    finished.then(() => {
      throw new Error("OMP 租约守护进程提前退出。");
    }),
  ]);
  process.stdout.write("daemon-ready\n");
  await finished;
}

if (import.meta.main && Bun.argv[2] === "daemon") {
  await hostLeaseDaemon();
} else if (import.meta.main && Bun.argv[2] === "zip") {
  const archive = new JSZip();
  for (const name of ["版本 data.bin", "empty.txt"]) archive.file(name, await readFile(name));
  await writeFile(
    "bundle.zip",
    await archive.generateAsync({ type: "nodebuffer", compression: "DEFLATE" }),
    { flag: "wx" },
  );
} else if (import.meta.main && Bun.argv[2] === "offline") {
  const [flag, configPath] = Bun.argv.slice(3);
  if (flag !== "--config" || !configPath) throw new Error("ST 缺少离线部署配置。");
  const staticRoot = join(dirname(configPath), "offline-web");
  await mkdir(staticRoot, { recursive: true });
  await writeFile(join(staticRoot, "index.html"), "<!doctype html><title>ST offline</title>");
  // Vitest imports this fixture's journal shape but only the Bun child loads the offline entry.
  const [{ startAIReqProduction }, { loadOmpSdk }] = await Promise.all([
    import("../../packages/server/src/production/aireq-host.js"),
    import("../../packages/server/src/production/load-sdk.js"),
  ]);
  await startAIReqProduction({ sdk: loadOmpSdk, staticRoot, singlePort: true, args: [flag, configPath] });
} else if (import.meta.main) {
  const [mode, cwd, text] = Bun.argv.slice(2);
  const configRoot = process.env.OMP_CONFIG_ROOT;
  if (mode !== "seed" || !cwd || !text || !configRoot)
    throw new Error("缺少 ST 外部 OMP 会话夹具参数。");
  // Vitest 只导入夹具的输出前缀；原生 SDK 加载器只在隔离的 Bun 子进程中执行。
  const { loadOmpSdk } = await import("../../packages/server/src/production/load-sdk.js");
  const sdk = await loadOmpSdk();
  const privateRoot = await realpath(configRoot);
  const assertPrivatePath = async (path: string) => {
    const subdir = relative(privateRoot, await realpath(path));
    if (!subdir || subdir === ".." || subdir.startsWith(`..${sep}`) || isAbsolute(subdir))
      throw new Error("ST SDK 配置和日志必须位于独占 OMP 配置树下。");
  };
  await assertPrivatePath(sdk.getAgentDir());

  const { session } = await sdk.createAgentSession({
    cwd,
    agentId: "discussion-external-history",
    disableExtensionDiscovery: true,
    enableMCP: false,
    enableLsp: false,
  });
  try {
    if (session.model?.provider !== "vidaimock-e2e") {
      throw new Error("ST 原生会话只允许使用回环 VidaiMock。");
    }
    await session.prompt(text, { throwOnDrop: true });
    await session.sessionManager.flush();
    const file = session.sessionManager.getSessionFile();
    if (!file) throw new Error("ST 未创建 OMP 原生日志。");
    await assertPrivatePath(file);
    if (!session.messages.some(({ role }) => role === "assistant"))
      throw new Error("VidaiMock 没有完成 ST 原生回合。");
    report([journal(session)]);
  } finally {
    await session.dispose();
  }
}
