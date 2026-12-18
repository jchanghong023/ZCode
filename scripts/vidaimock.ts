import { execFile, spawn } from "node:child_process";
import { mkdir, open, stat, writeFile } from "node:fs/promises";
import { createConnection } from "node:net";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";

const vidaimockHost = "127.0.0.1";
const vidaimockPort = 9337;
const baseUrl = `http://${vidaimockHost}:${vidaimockPort}/v1`;
const provider = "vidaimock-e2e";
const alternateProvider = "vidaimock-e2e-alternate";
const defaultModel = "zcode-chat";
const childModel = "zcode-child";
const models = [
  { id: defaultModel, name: "VidaiMock E2E", input: ["text", "image"] },
  { id: "zcode-tools", name: "VidaiMock E2E Tools" },
  { id: "zcode-agent", name: "VidaiMock E2E Agent" },
  { id: childModel, name: "VidaiMock E2E Child" },
  { id: "zcode-workpool", name: "VidaiMock E2E Workpool" },
  { id: "zcode-requirements", name: "VidaiMock E2E Requirements", input: ["text", "image"] },
] as const;

// SDK 按代理声明决定是否等待；旧的 async.enabled 无法阻止普通 Task 只返回分配通知。
export function vidaiMockTaskAgent(blocking: boolean): string {
  return `---
name: task
description: Execute delegated work with native tools
model: "@task"
spawns: "*"
blocking: ${blocking}
---
Complete the assigned task using native tools and report the result to the parent.
`;
}

export async function prepareVidaiMockOmpProfile(configRoot: string): Promise<void> {
  const agent = join(configRoot, "agent");
  const selector = (id: string) => `${provider}/${id}`;
  const registry = {
    providers: {
      [provider]: {
        api: "openai-completions",
        baseUrl,
        apiKey: `${provider}-not-a-secret`,
        models: [
          ...models.map((model) => ({
            ...model,
            contextWindow: 32_768,
            maxTokens: 4_096,
            supportsTools: true,
            ...(model.id !== defaultModel && {
              reasoning: true,
              thinking: {
                mode: "effort",
                efforts: ["low", "medium", "high"],
                supportsDisplay: true,
                // 用不同于显式高档的模型默认值验证续聊确实恢复了默认档位。
                ...((model.id === "zcode-tools" || model.id === "zcode-agent") && {
                  defaultLevel: "medium",
                }),
              },
              compat: { reasoningContentField: "reasoning_content" },
            }),
          })),
          {
            id: "zcode-image",
            name: "VidaiMock E2E Image",
            api: "openai-images",
            kind: "image",
            reasoning: false,
            contextWindow: 32_768,
            maxTokens: 4_096,
          },
        ],
      },
      // 第二个目录分组走相同的隔离模型端点，用于证明浏览分组不提交选择。
      [alternateProvider]: {
        api: "openai-completions",
        baseUrl,
        apiKey: `${alternateProvider}-not-a-secret`,
        models: [
          {
            id: "zcode-tools",
            name: "VidaiMock E2E Tools",
            contextWindow: 32_768,
            maxTokens: 4_096,
          },
        ],
      },
    },
  };
  const settings = {
    enabledModels: [...models.map(({ id }) => selector(id)), `${alternateProvider}/zcode-tools`],
    disabledProviders: [
      "alibaba-token-plan",
      "apple",
      "ascend",
      "codeagent",
      "llama.cpp",
      "lm-studio",
      "local",
      "ollama",
      "web",
    ],
    modelRoles: {
      default: selector(defaultModel),
      slow: selector("zcode-requirements"),
      task: selector(childModel),
      smol: selector(childModel),
      summarize: "@smol:high",
    },
    task: { structured: true },
    // 多文件补丁场景使用 read 返回的真实快照标签；OMP 默认的 sloppy 模式不返回它。
    edit: { modelVariants: { [selector("zcode-tools")]: "hashline" } },
    skills: { enablePiUser: false, enableAgentsUser: false },
    mcp: { enableProjectConfig: false },
    lsp: { enabled: false },
    telemetry: { otlpExportEnabled: false },
  };
  const agents = join(agent, "agents");
  await mkdir(agents, { recursive: true });
  await Promise.all([
    writeFile(join(agents, "task.md"), vidaiMockTaskAgent(true)),
    writeFile(join(agent, "models.yml"), JSON.stringify(registry)),
    writeFile(join(agent, "config.yml"), JSON.stringify(settings)),
  ]);
}

const mockArgs = [
  "--host",
  vidaimockHost,
  "--port",
  String(vidaimockPort),
  "--config-dir",
  join(import.meta.dir, "vidaimock"),
  "--isolated",
];

export async function ensureVidaiMock(root: string): Promise<void> {
  const occupied = () =>
    new Error(
      `回环端口 ${vidaimockHost}:${vidaimockPort} 已被占用，但未返回预期的 VidaiMock 模型响应。`,
    );
  const existing = await probe();
  if (existing === "ready") return;
  if (existing === "wrong") throw occupied();

  const logPath = join(root, ".zcode-runtime", "vidaimock.log");
  let launchFailure: unknown;
  if (!(await portIsListening())) {
    try {
      await launch(root, logPath);
    } catch (error) {
      launchFailure = error;
    }
  }

  // The executable owns the bind. An exit caused by another launch winning it
  // must not make this caller fail while the winning process is still starting.
  const deadline = performance.now() + 5_000;
  do {
    const result = await probe();
    if (result === "ready") return;
    if (result === "wrong") throw occupied();
    await Bun.sleep(50);
  } while (performance.now() < deadline);

  if (await portIsListening()) throw occupied();
  if (launchFailure) throw launchFailure;
  throw new Error(`VidaiMock 未在 ${vidaimockHost}:${vidaimockPort} 就绪。日志：${logPath}。`);
}

async function probe(): Promise<"ready" | "wrong" | "unavailable"> {
  const response = await fetch(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: defaultModel,
      stream: true,
      messages: [{ role: "user", content: "Chat E2E controls selected model" }],
    }),
    redirect: "manual",
    signal: AbortSignal.timeout(500),
  }).catch(() => undefined);
  if (!response) return "unavailable";
  if (
    !response.ok ||
    !response.headers.get("content-type")?.startsWith("text/event-stream") ||
    !response.body
  ) {
    void response.body?.cancel().catch(() => undefined);
    return "wrong";
  }

  const stream = response.body.getReader();
  const decoder = new TextDecoder();
  let body = "";
  for (;;) {
    const chunk = await stream.read().catch(() => undefined);
    if (!chunk) return "unavailable";
    if (chunk.done) break;
    body += decoder.decode(chunk.value, { stream: true });
    if (body.length > 8_192) {
      void stream.cancel().catch(() => undefined);
      return "wrong";
    }
  }
  body += decoder.decode();

  let text = "";
  let done = false;
  try {
    for (const line of body.split(/\r?\n/)) {
      if (!line.startsWith("data:")) continue;
      if (done) return "wrong";
      const data = line.slice(5).trim();
      if (data === "[DONE]") {
        done = true;
      } else {
        const frame = JSON.parse(data);
        if (frame.model !== defaultModel || !Array.isArray(frame.choices)) return "wrong";
        for (const choice of frame.choices) {
          if (choice.index !== 0) return "wrong";
          if (typeof choice.delta?.content === "string") text += choice.delta.content;
        }
      }
    }
  } catch {
    return "wrong";
  }
  return done && text === `Chat controls selected model: ${defaultModel}.` ? "ready" : "wrong";
}

function portIsListening(): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection({ host: vidaimockHost, port: vidaimockPort });
    const finish = (listening: boolean) => {
      socket.destroy();
      resolve(listening);
    };
    socket.setTimeout(250, () => finish(false));
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
  });
}

async function launch(root: string, logPath: string): Promise<void> {
  const filename = process.platform === "win32" ? "vidaimock.exe" : "vidaimock";
  const binary = resolve(
    root,
    process.env.VIDAIMOCK_BIN || join(".zcode-runtime", "vidaimock", filename),
  );
  const prerequisite =
    "请将官方 VidaiMock v0.4.0 归档解压到 .zcode-runtime/，或通过 VIDAIMOCK_BIN 指定该版本的可执行文件。";
  if (!(await stat(binary).catch(() => undefined))?.isFile()) {
    throw new Error(`未找到 VidaiMock：${binary}。${prerequisite}`);
  }
  const version = await promisify(execFile)(binary, ["--version"], {
    cwd: root,
    windowsHide: true,
    timeout: 2_500,
    maxBuffer: 4_096,
  }).catch(() => undefined);
  if (!version || version.stdout.trim() !== "vidaimock 0.4.0") {
    throw new Error(`无法确认 VidaiMock 版本：${binary}。${prerequisite}`);
  }

  try {
    await mkdir(dirname(logPath), { recursive: true });
    const log = await open(logPath, "a");
    try {
      const stdio = ["ignore", log.fd, log.fd] as const;
      if (process.platform === "win32") {
        // taskkill /T follows parent PIDs even for detached children. Let the
        // intermediate process exit before the caller brings up its app.
        await spawnDetached(
          process.execPath,
          ["--no-env-file", import.meta.path, "--launch-detached", binary],
          { cwd: root, stdio, waitForExit: true },
        );
      } else {
        await spawnDetached(binary, mockArgs, { cwd: root, stdio });
      }
    } finally {
      await log.close();
    }
  } catch (error) {
    throw new Error(`无法启动 VidaiMock：${(error as Error).message}。日志：${logPath}。`);
  }
}

function spawnDetached(
  command: string,
  args: string[],
  {
    cwd,
    stdio,
    waitForExit = false,
  }: { cwd: string; stdio: readonly ["ignore", number, number]; waitForExit?: boolean },
): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      stdio: [...stdio],
      detached: true,
      windowsHide: true,
      signal: waitForExit ? AbortSignal.timeout(2_500) : undefined,
    });
    child.once("error", reject);
    if (waitForExit) {
      child.once("exit", (status, signal) => {
        if (status === 0) resolve();
        else reject(new Error(`VidaiMock 启动子进程退出：${signal ?? status}`));
      });
    } else {
      child.once("spawn", () => {
        child.unref();
        resolve();
      });
    }
  });
}

if (import.meta.main && process.argv[2] === "--launch-detached") {
  await spawnDetached(process.argv[3]!, mockArgs, { cwd: process.cwd(), stdio: ["ignore", 1, 2] });
}
