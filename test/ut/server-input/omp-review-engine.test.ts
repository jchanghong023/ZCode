import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "bun:test";
import { ProductionStore } from "../../../packages/server/src/aireq/production-store.js";
import { OmpReviews } from "../../../packages/server/src/production/omp-review-engine.js";
import type { OmpReviewRequest } from "../../../packages/server/src/production/omp-review.js";
import type {
  Model,
  OmpRoleSettings,
  OmpSessionManager,
  SdkModules,
  Session,
} from "../../../packages/server/src/production/omp-sdk.js";
import type { OmpParentOwner } from "../../../packages/server/src/production/omp-turn.js";

const sessionId = "document";
const turnId = "turn-1";
const parentKey = JSON.stringify(["aireq", sessionId, null]);
const recordKey = `omp-file:${parentKey}`;
const bindingKey = `omp-review-parent:${parentKey}`;
const nativeId = "native-1";
const cannotRestore = { message: "OMP 评审会话不可恢复。", publicMessage: true };

let root: string;
let store: ProductionStore;
let sessionDir: string;

beforeAll(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "omp-review-engine-")));
  store = new ProductionStore("yellow", join(root, "store"), join(root, "exchange"));
  sessionDir = join(store.root, "omp-sessions", "aireq");
});

afterAll(async () => {
  store?.db.close();
  await rm(root, { recursive: true, force: true });
});

// 本组只验证父日志选择与恢复，不测试进程重启。每例独享日志和数据库变更，
// 回滚到初始空库，避免每个分支反复建库及刷盘。
beforeEach(async () => {
  await mkdir(sessionDir, { recursive: true });
  store.db.exec("SAVEPOINT review");
});

afterEach(async () => {
  store.db.exec("ROLLBACK TO review; RELEASE review");
  await rm(sessionDir, { recursive: true, force: true });
});

class ReviewBus {
  readonly events = new EventEmitter();

  on(channel: string, listener: (event: unknown) => void) {
    this.events.on(channel, listener);
    return () => {
      this.events.off(channel, listener);
    };
  }
}

type LiveOwner = Pick<OmpParentOwner, "closing" | "nativeId" | "file" | "bus"> & {
  session: Pick<Session, "isDisposed" | "instanceKey" | "getAgentId">;
};
type JournalHeader = { id: string } | null;

async function persistParent(file: string, header: JournalHeader) {
  await writeFile(file, `${JSON.stringify(header)}\n`);
}

async function registerParent(header: JournalHeader = { id: nativeId }) {
  const file = join(sessionDir, "registered.jsonl");
  await persistParent(file, header);
  const binding = { file, nativeId };
  store.set(recordKey, file);
  store.set(bindingKey, binding);
  return binding;
}

function engine(owner?: LiveOwner) {
  const denied = new Error("Execution is disabled in this test");
  const close = vi.fn<(file: string) => Promise<void>>().mockResolvedValue(undefined);
  const resolveModelOverride = vi.fn<SdkModules["resolveModelOverride"]>().mockReturnValue({
    explicitThinkingLevel: false,
  });
  const runSubprocess = vi.fn<SdkModules["runSubprocess"]>().mockRejectedValue(denied);
  const create = vi.fn<SdkModules["SessionManager"]["create"]>((_cwd, dir) => {
    const file = join(dir ?? sessionDir, "created.jsonl");
    const header = { id: nativeId };
    const manager: Pick<
      OmpSessionManager,
      "getHeader" | "getSessionFile" | "ensureOnDisk" | "close"
    > = {
      getHeader: () => header,
      getSessionFile: () => file,
      ensureOnDisk: () => persistParent(file, header),
      close: () => close(file),
    };
    return manager as OmpSessionManager;
  });
  const open = vi.fn<SdkModules["SessionManager"]["open"]>(async (file) => {
    const header = JSON.parse(await readFile(file, "utf8")) as JournalHeader;
    const manager: Pick<OmpSessionManager, "getHeader" | "getSessionFile" | "close"> = {
      getHeader: () => header,
      getSessionFile: () => file,
      close: () => close(file),
    };
    return manager as OmpSessionManager;
  });
  // 只接入模型解析、持久化与明确拒绝执行的接口；不生成任何运行状态或执行结果。
  const sdk: Pick<
    SdkModules,
    | "resolveModelOverride"
    | "runSubprocess"
    | "EventBus"
    | "discoverContextFiles"
    | "isolatedSettings"
  > & {
    SessionManager: Pick<SdkModules["SessionManager"], "create" | "open">;
  } = {
    resolveModelOverride,
    runSubprocess,
    EventBus: ReviewBus,
    discoverContextFiles: async () => [],
    isolatedSettings: () => ({}),
    SessionManager: { create, open },
  };
  const reviews = new OmpReviews(sdk as SdkModules, store, (key) =>
    key === parentKey ? (owner as OmpParentOwner | undefined) : undefined,
  );
  return { reviews, denied, resolveModelOverride, runSubprocess, create, open, close };
}

function request(overrides: Partial<OmpReviewRequest> = {}): OmpReviewRequest {
  return {
    sessionId,
    turnId,
    cwd: root,
    prompt: "Review the saved requirements",
    instructions: "Check that all acceptance criteria are measurable",
    selection: { providerId: "fixture", modelId: "reviewer" },
    signal: new AbortController().signal,
    onChild: vi.fn<OmpReviewRequest["onChild"]>(),
    ...overrides,
  };
}

describe("OmpReviews.selection", () => {
  const settings = {} as OmpRoleSettings;

  it("向当前目录解析显式评审选择，只在解析器给出档位时随模型返回", () => {
    const model: Model = { provider: "fixture", id: "chosen", name: "Chosen reviewer" };
    const { reviews, resolveModelOverride } = engine();
    resolveModelOverride.mockImplementation(([selector], registry) => ({
      model: registry.getAvailable().find((candidate) => candidate.id === selector),
      explicitThinkingLevel: false,
    }));
    expect(reviews.selection(settings, { models: [model] }, "chosen")).toEqual({
      providerId: "fixture",
      modelId: "chosen",
    });
    resolveModelOverride.mockReturnValue({
      model,
      thinkingLevel: "high",
      explicitThinkingLevel: true,
    });
    expect(reviews.selection(settings, { models: [model] })).toEqual({
      providerId: "fixture",
      modelId: "chosen",
      options: { reasoningLevel: "high" },
    });
  });

  it("没有评审模型或首选模型时报告模型不可用，不使用聊天默认模型", () => {
    const { reviews } = engine();
    expect(() =>
      reviews.selection(settings, {
        models: [],
        chatDefault: { providerId: "fixture", modelId: "chat" },
      }),
    ).toThrow(expect.objectContaining({ code: "fault.omp.modelUnavailable", publicMessage: true }));
  });
});

describe("OmpReviews.run", () => {
  it("首次建档且执行端口拒绝时保留父日志绑定但不登记评审子会话", async () => {
    const { reviews, denied, create, runSubprocess, close } = engine();
    const input = request();

    await expect(reviews.run(input)).rejects.toBe(denied);

    const file = join(sessionDir, "created.jsonl");
    expect(create).toHaveBeenCalledExactlyOnceWith(root, sessionDir);
    expect(await readFile(file, "utf8")).toBe(`${JSON.stringify({ id: nativeId })}\n`);
    const binding = { file: "created.jsonl", nativeId, recordedPath: file };
    expect(store.get(recordKey)).toEqual(binding);
    expect(store.get(bindingKey)).toEqual(binding);
    expect(close).toHaveBeenCalledExactlyOnceWith(file);
    expect(reviews.child(sessionId, turnId)).toBeUndefined();
    expect(input.onChild).not.toHaveBeenCalled();
    expect(runSubprocess).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        sessionFile: file,
        rootSessionId: nativeId,
        parentSessionKey: undefined,
        parentAgentId: undefined,
        subagentEventBus: expect.any(ReviewBus),
      }),
    );
  });

  it("借用匹配的活会话身份和 bus，但只读核对登记的父日志", async () => {
    const binding = await registerParent();
    // 显式的已知父日志可以恢复已解除的当前绑定；不改变历史指派。
    store.set(bindingKey, null);
    const owner = {
      ...binding,
      bus: new ReviewBus(),
      session: { isDisposed: false, instanceKey: "live-instance", getAgentId: () => "live-agent" },
    };
    const { reviews, denied, open, close, runSubprocess } = engine(owner);

    await expect(reviews.run(request({ parentJournal: binding }))).rejects.toBe(denied);

    expect(open).toHaveBeenCalledExactlyOnceWith(binding.file, undefined, undefined, {
      readOnly: true,
      throwIfMissing: true,
      suppressBreadcrumb: true,
    });
    expect(close).toHaveBeenCalledExactlyOnceWith(binding.file);
    expect(runSubprocess).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        parentSessionKey: "live-instance",
        parentAgentId: "live-agent",
        subagentEventBus: owner.bus,
      }),
    );
    expect(store.get(bindingKey)).toBeNull();
  });

  it.each(["closing", "disposed", "different identity", "different file"])(
    "活会话不再匹配父日志（%s）时不借用其身份和 bus",
    async (state) => {
      const binding = await registerParent();
      const otherFile = join(sessionDir, "other.jsonl");
      await persistParent(otherFile, { id: nativeId });
      const owner: LiveOwner = {
        closing: state === "closing" ? Promise.resolve() : undefined,
        nativeId: state === "different identity" ? "other" : nativeId,
        file: state === "different file" ? otherFile : binding.file,
        bus: new ReviewBus(),
        session: {
          isDisposed: state === "disposed",
          instanceKey: "old-instance",
          getAgentId: () => "old-agent",
        },
      };
      const { reviews, denied, runSubprocess } = engine(owner);

      await expect(reviews.run(request())).rejects.toBe(denied);
      expect(runSubprocess.mock.calls[0]?.[0]).toMatchObject({
        parentSessionKey: undefined,
        parentAgentId: undefined,
        subagentEventBus: expect.any(ReviewBus),
      });
      expect(runSubprocess.mock.calls[0]?.[0]?.["subagentEventBus"]).not.toBe(owner.bus);
    },
  );

  it("从旧绝对绑定恢复评审时只向当前根的同一原生父日志派发", async () => {
    const { file } = await registerParent();
    const old = join(root, "removed", "omp-sessions", "aireq", "registered.jsonl");
    store.set(recordKey, old);
    store.set(bindingKey, { file: old, nativeId });
    const { reviews, denied, runSubprocess } = engine();
    await expect(reviews.run(request())).rejects.toBe(denied);
    expect(runSubprocess).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      sessionFile: file, rootSessionId: nativeId,
    }));
  });

  it("登记的父日志消失时保留 ENOENT 为原因，不运行也不重建", async () => {
    const binding = { file: join(sessionDir, "missing.jsonl"), nativeId };
    store.set(recordKey, binding.file);
    store.set(bindingKey, binding);
    const { reviews, create, runSubprocess } = engine();

    await expect(reviews.run(request())).rejects.toMatchObject({
      ...cannotRestore,
      cause: { code: "ENOENT" },
    });
    expect(create).not.toHaveBeenCalled();
    expect(runSubprocess).not.toHaveBeenCalled();
  });

  it.each([null, { id: "replacement" }])(
    "父日志身份无效（%j）时关闭日志且不执行",
    async (header) => {
      const { file } = await registerParent(header);
      const { reviews, close, runSubprocess } = engine();

      await expect(reviews.run(request())).rejects.toMatchObject(cannotRestore);
      expect(close).toHaveBeenCalledExactlyOnceWith(file);
      expect(runSubprocess).not.toHaveBeenCalled();
    },
  );

  it("绑定指向另一份有效日志时在打开任何日志之前拒绝", async () => {
    await registerParent();
    const other = join(sessionDir, "other.jsonl");
    await persistParent(other, { id: nativeId });
    store.set(bindingKey, { file: other, nativeId });
    const { reviews, open, runSubprocess } = engine();

    await expect(reviews.run(request())).rejects.toMatchObject(cannotRestore);
    expect(open).not.toHaveBeenCalled();
    expect(runSubprocess).not.toHaveBeenCalled();
  });

  it("登记后打开日志收到 I/O 拒绝时保留原错，不回退到新会话", async () => {
    await registerParent();
    const { reviews, create, open, runSubprocess } = engine();
    const refused = Object.assign(new Error("Journal is not readable"), { code: "EACCES" });
    open.mockRejectedValueOnce(refused);

    await expect(reviews.run(request())).rejects.toBe(refused);
    expect(create).not.toHaveBeenCalled();
    expect(runSubprocess).not.toHaveBeenCalled();
  });

  it("父日志关闭时收到停止信号，在交给执行端口前中止", async () => {
    const { file } = await registerParent();
    const { reviews, close, runSubprocess } = engine();
    const controller = new AbortController();
    const cancelled = new Error("Cancelled before launch");
    close.mockImplementationOnce(async () => {
      controller.abort(cancelled);
    });

    await expect(reviews.run(request({ signal: controller.signal }))).rejects.toBe(cancelled);
    expect(close).toHaveBeenCalledExactlyOnceWith(file);
    expect(runSubprocess).not.toHaveBeenCalled();
  });
});

it("有历史指派但请求的是另一评审身份时不访问日志", async () => {
  const assignment = {
    agentId: `review-${"a".repeat(64)}`,
    journal: await registerParent(),
  };
  store.set(`omp-review-journal:${JSON.stringify([sessionId, turnId])}`, assignment);
  const { reviews, open } = engine();

  await expect(
    reviews.transcript(sessionId, turnId, `review-${"b".repeat(64)}`),
  ).resolves.toBeNull();
  expect(open).not.toHaveBeenCalled();
});
