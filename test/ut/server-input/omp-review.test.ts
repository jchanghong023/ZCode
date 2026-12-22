import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import {
  mkdir,
  mkdtemp,
  open,
  realpath,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import {
  openNativeReviewJournal,
  runNativeReview,
  type OmpReviewRequest,
  type ReviewSdk,
} from "../../../packages/server/src/production/omp-review.js";
import type {
  OmpSessionManager,
  SdkModules,
} from "../../../packages/server/src/production/omp-sdk.js";

let root: string;

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "omp-review-")));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function review(options?: OmpReviewRequest["selection"]["options"]) {
  const controller = new AbortController();
  const subscriptions = new EventEmitter();
  const parent = {
    file: join(root, "parent.jsonl"),
    nativeId: "native-1",
    instanceKey: "inst-1",
    agentId: "agent-1",
    eventBus: {
      on(channel: string, listener: (event: unknown) => void) {
        subscriptions.on(channel, listener);
        return () => {
          subscriptions.off(channel, listener);
        };
      },
    },
  };
  const onChild = vi.fn<OmpReviewRequest["onChild"]>();
  const request: OmpReviewRequest = {
    sessionId: "document",
    turnId: "snapshot-7",
    cwd: join(root, "work"),
    prompt: "Review the saved snapshot",
    instructions: "Assess the requirements",
    selection: { providerId: "fixture", modelId: "reviewer", options },
    signal: controller.signal,
    onChild,
  };
  const denied = new Error("Execution is disabled in this test");
  const settings = { isolated: true };
  const sdk = {
    discoverContextFiles: vi.fn<ReviewSdk["discoverContextFiles"]>().mockResolvedValue([]),
    isolatedSettings: vi.fn<ReviewSdk["isolatedSettings"]>().mockReturnValue(settings),
    runSubprocess: vi.fn<ReviewSdk["runSubprocess"]>().mockRejectedValue(denied),
  } satisfies ReviewSdk;
  return { controller, subscriptions, parent, request, onChild, denied, settings, sdk };
}

describe("runNativeReview", () => {
  it("提交隔离的评审参数；执行被拒绝时不报告子任务状态并释放订阅", async () => {
    const { parent, request, denied, settings, sdk, onChild, subscriptions } = review({
      reasoningLevel: "high",
    });
    const workspaceRules = join(request.cwd, "AGENTS.md");
    const parentRules = join(root, "AGENTS.md");
    sdk.discoverContextFiles.mockResolvedValue([
      { path: parentRules, content: "Parent rules" },
      { path: join(request.cwd, "README.md"), content: "Not an instruction file" },
      { path: workspaceRules, content: "Workspace rules" },
    ]);

    await expect(runNativeReview(sdk, request, parent)).rejects.toBe(denied);

    expect(sdk.discoverContextFiles).toHaveBeenCalledExactlyOnceWith(request.cwd);
    expect(sdk.isolatedSettings).toHaveBeenCalledExactlyOnceWith({
      modelRoles: { "aireq-document-review": "fixture/reviewer" },
      "task.perCallModelAllow": ["fixture/reviewer"],
    });
    const hash = createHash("sha256")
      .update(JSON.stringify([parent.nativeId, request.turnId]))
      .digest("hex");
    const artifactsDir = join(root, "parent");
    expect(sdk.runSubprocess).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        id: `review-${hash}`,
        cwd: request.cwd,
        task: request.prompt,
        agent: expect.objectContaining({
          name: "aireq-document-review",
          systemPrompt:
            `<file path=${JSON.stringify(parentRules)}>\nParent rules\n</file>\n\n` +
            `<file path=${JSON.stringify(workspaceRules)}>\nWorkspace rules\n</file>\n\n${request.instructions}`,
          tools: [],
          memory: false,
          advisor: false,
          prewalk: false,
        }),
        modelOverride: "fixture/reviewer",
        callerSelectedModel: true,
        perCallModelGrants: { settings, agentName: "aireq-document-review" },
        thinkingLevel: "high",
        restrictToolNames: true,
        enableMCP: false,
        enableLsp: false,
        enableIrc: false,
        noContextFiles: true,
        skills: [],
        rules: [],
        promptTemplates: [],
        keepAlive: false,
        signal: request.signal,
        artifactsDir,
        sessionFile: parent.file,
        rootSessionId: parent.nativeId,
        parentSessionKey: parent.instanceKey,
        parentAgentId: parent.agentId,
        subagentEventBus: parent.eventBus,
      }),
    );
    expect((await stat(artifactsDir)).isDirectory()).toBe(true);
    expect(onChild).not.toHaveBeenCalled();
    expect(subscriptions.eventNames()).toEqual([]);
  });

  it.each([undefined, "default"])(
    "不把隐式或默认档位（%s）传给执行端口",
    async (reasoningLevel) => {
      const { parent, request, denied, sdk } = review({ reasoningLevel });
      await expect(runNativeReview(sdk, request, parent)).rejects.toBe(denied);
      expect(sdk.runSubprocess.mock.calls[0]?.[0]).not.toHaveProperty("thinkingLevel");
    },
  );

  it("已取消的请求不读取上下文、不准备产物目录", async () => {
    const { controller, parent, request, sdk } = review();
    const cancelled = new Error("Cancelled before review preparation");
    controller.abort(cancelled);

    await expect(runNativeReview(sdk, request, parent)).rejects.toBe(cancelled);
    expect(sdk.discoverContextFiles).not.toHaveBeenCalled();
    expect(sdk.runSubprocess).not.toHaveBeenCalled();
    await expect(stat(join(root, "parent"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("发现上下文期间取消后，即使已取得上下文也不触及执行端口", async () => {
    const { controller, parent, request, sdk } = review();
    const discovering = Promise.withResolvers<void>();
    const discovered = Promise.withResolvers<Array<{ path: string; content: string }>>();
    sdk.discoverContextFiles.mockImplementation(() => {
      discovering.resolve();
      return discovered.promise;
    });
    const pending = runNativeReview(sdk, request, parent);
    await discovering.promise;
    const cancelled = new Error("Cancelled while discovering workspace rules");
    controller.abort(cancelled);
    discovered.resolve([]);

    await expect(pending).rejects.toBe(cancelled);
    expect(sdk.isolatedSettings).not.toHaveBeenCalled();
    expect(sdk.runSubprocess).not.toHaveBeenCalled();
    await expect(stat(join(root, "parent"))).rejects.toMatchObject({ code: "ENOENT" });
  });
});

const agentId = `review-${"a".repeat(64)}`;
const nativeId = "native-1";

type JournalHeader = { id: string; parentSession?: string };
type JournalOpen = SdkModules["SessionManager"]["open"];

async function journalPaths() {
  const parent = { file: join(root, "parent.jsonl"), nativeId };
  const directory = join(root, "parent");
  await mkdir(directory);
  await writeFile(parent.file, `${JSON.stringify({ id: nativeId })}\n`);
  return { parent, directory, child: join(directory, `${agentId}.jsonl`) };
}

function journalReader() {
  const closed: string[] = [];
  const read = vi.fn<JournalOpen>(async (file) => {
    const handle = await open(file, "r");
    try {
      const header = JSON.parse(await handle.readFile("utf8")) as JournalHeader | null;
      const manager: Pick<OmpSessionManager, "getHeader" | "close"> = {
        getHeader: () => header,
        close: async () => {
          await handle.close();
          closed.push(file);
        },
      };
      return manager as OmpSessionManager;
    } catch (error) {
      await handle.close();
      throw error;
    }
  });
  return { read, closed };
}

describe("openNativeReviewJournal", () => {
  it("拒绝非原生评审 ID，不打开已存在的父日志", async () => {
    const { parent } = await journalPaths();
    const { read } = journalReader();
    for (const invalid of ["review-short", `review-${"A".repeat(64)}`, `${agentId}x`]) {
      await expect(openNativeReviewJournal(read, parent, invalid)).resolves.toBeNull();
    }
    expect(read).not.toHaveBeenCalled();
  });

  it("以只读方式恢复子日志并返回文件版本，调用方接管子日志关闭", async () => {
    const { parent, child } = await journalPaths();
    const header = { id: "native-child", parentSession: parent.file };
    await writeFile(child, `${JSON.stringify(header)}\n`);
    const modified = new Date("2024-05-06T07:08:09.123Z");
    await utimes(child, modified, modified);
    const { read, closed } = journalReader();

    const result = await openNativeReviewJournal(read, parent, agentId);
    try {
      expect(result?.manager.getHeader()).toEqual(header);
      expect(result?.revision).toBe(Math.trunc((await stat(child)).mtimeMs));
      const options = { throwIfMissing: true, readOnly: true, suppressBreadcrumb: true };
      expect(read.mock.calls).toEqual<unknown>([
        [parent.file, undefined, undefined, options],
        [child, undefined, undefined, options],
      ]);
      expect(closed).toEqual([parent.file]);
    } finally {
      await result?.manager.close();
    }
    expect(closed).toEqual([parent.file, child]);
  });

  it.each([null, { id: nativeId }, { id: "unlinked-child" }])(
    "关闭不可验证身份的子日志（%j）",
    async (header) => {
      const { parent, child } = await journalPaths();
      await writeFile(
        child,
        `${JSON.stringify(header && header.id === nativeId ? { ...header, parentSession: parent.file } : header)}\n`,
      );
      const { read, closed } = journalReader();

      await expect(openNativeReviewJournal(read, parent, agentId)).resolves.toBeNull();
      expect(closed).toEqual([parent.file, child]);
    },
  );

  it("日志缺失、不可解析或不是普通文件时不返回已恢复会话", async () => {
    const { parent, child } = await journalPaths();
    const { read, closed } = journalReader();
    await expect(openNativeReviewJournal(read, parent, agentId)).resolves.toBeNull();
    await mkdir(child);
    await expect(openNativeReviewJournal(read, parent, agentId)).resolves.toBeNull();
    expect(read.mock.calls.map(([file]) => file)).toEqual([parent.file, parent.file]);
    await rm(child, { recursive: true });
    await writeFile(child, "{incomplete");
    await expect(openNativeReviewJournal(read, parent, agentId)).resolves.toBeNull();
    expect(read.mock.calls.map(([file]) => file)).toEqual([
      parent.file,
      parent.file,
      parent.file,
      child,
    ]);
    expect(closed).toEqual([parent.file, parent.file, parent.file]);
  });

  it("父产物目录被替换为指向其他位置的链接时拒绝读取子日志", async () => {
    const { parent, directory } = await journalPaths();
    const outside = join(root, "outside");
    await mkdir(outside);
    await writeFile(
      join(outside, `${agentId}.jsonl`),
      `${JSON.stringify({ id: "native-child", parentSession: parent.file })}\n`,
    );
    await rm(directory, { recursive: true });
    await symlink(outside, directory, process.platform === "win32" ? "junction" : "dir");
    const { read, closed } = journalReader();

    await expect(openNativeReviewJournal(read, parent, agentId)).resolves.toBeNull();
    expect(read.mock.calls.map(([file]) => file)).toEqual([parent.file]);
    expect(closed).toEqual([parent.file]);
  });
});
