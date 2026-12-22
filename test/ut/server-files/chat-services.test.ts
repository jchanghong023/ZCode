import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "bun:test";
import {
  IFileService,
  IModelSelectionService,
  IProjectService,
  ServiceCollection,
  type WebFileService,
} from "@zcode/services";
import {
  isUnavailableSubtreeError,
  searchChatWorkspaceFiles,
} from "../../../packages/server/src/native/file-search.js";
import { createDiscussionServices } from "../../../packages/server/src/aireq/discussion-service.js";
import { bindWebChatConnection } from "../../../packages/server/src/native/standalone-connection.js";
import { ProductionStore } from "../../../packages/server/src/aireq/production-store.js";
import type { ProductionNativeOptions } from "../../../packages/server/src/native/zcodeAgent.js";

describe("isUnavailableSubtreeError", () => {
  it.each(["ENOENT", "EACCES", "EPERM", "ENOTDIR", "ELOOP"])(
    "treats %s as a skippable subtree error",
    (code) => {
      expect(isUnavailableSubtreeError(Object.assign(new Error("x"), { code }))).toBe(true);
    },
  );

  it("does not swallow other errors or non-error values", () => {
    expect(isUnavailableSubtreeError(Object.assign(new Error("x"), { code: "EIO" }))).toBe(false);
    expect(isUnavailableSubtreeError(new Error("x"))).toBe(false);
    expect(isUnavailableSubtreeError(null)).toBe(false);
    expect(isUnavailableSubtreeError(undefined)).toBe(false);
    expect(isUnavailableSubtreeError("ENOENT")).toBe(false);
    expect(isUnavailableSubtreeError({ code: 20 })).toBe(false);
  });
});

describe("searchChatWorkspaceFiles edge cases", () => {
  let root: string;

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "chat-search-edge-"));
    for (const rel of [
      "Hello-Report.txt",
      "deep/nested/needle-file.txt",
      "deep/other.txt",
      ".git/needle-hidden.txt",
    ]) {
      const path = join(root, rel);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, "fixture");
    }
  });

  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("trims and case-folds the query before matching relative paths", async () => {
    expect(
      (await searchChatWorkspaceFiles(root, "  HELLO-report ", 10)).map((e) => e.path),
    ).toEqual(["Hello-Report.txt"]);
    expect(
      (await searchChatWorkspaceFiles(root, "DEEP/NESTED/NEEDLE", 10)).map((e) => e.path),
    ).toEqual(["deep/nested/needle-file.txt"]);
  });

  it("matches every non-skipped file for an empty query, honoring the limit", async () => {
    const all = await searchChatWorkspaceFiles(root, "", 100);
    expect(all.map((e) => e.path).sort()).toEqual([
      "Hello-Report.txt",
      "deep/nested/needle-file.txt",
      "deep/other.txt",
    ]);
    expect(await searchChatWorkspaceFiles(root, "", 1)).toHaveLength(1);
  });

  it("returns no results for non-positive limits without touching the root", async () => {
    const missing = join(root, "missing");
    await expect(searchChatWorkspaceFiles(missing, "x", 0)).resolves.toEqual([]);
    await expect(searchChatWorkspaceFiles(missing, "x", -3)).resolves.toEqual([]);
  });

  it("propagates a root that is a file instead of reporting an empty result", async () => {
    await expect(
      searchChatWorkspaceFiles(join(root, "Hello-Report.txt"), "x", 10),
    ).rejects.toMatchObject({ code: "ENOTDIR" });
  });

  it("does not descend into a symlinked directory alias", async () => {
    const link = join(root, "alias-to-deep");
    await symlink(join(root, "deep"), link, "junction");
    const results = await searchChatWorkspaceFiles(root, "needle-file", 100);
    // Only the real path is reported; the junction alias contributes nothing.
    expect(results.map((e) => e.path)).toEqual(["deep/nested/needle-file.txt"]);
  });
});

describe("bindWebChatConnection", () => {
  interface FakeChat {
    label: string;
    count: number;
    inc(by: number): number;
    echo(value: unknown): Promise<unknown>;
    sendConversationCommandV4(payload: { envelope?: { clientId?: string } }): string;
  }

  function fake(onEcho?: (value: unknown) => void): FakeChat {
    return {
      label: "fake",
      count: 0,
      inc(by: number) {
        this.count += by;
        return this.count;
      },
      async echo(value: unknown) {
        onEcho?.(value);
        return value;
      },
      sendConversationCommandV4(payload) {
        return payload.envelope?.clientId ?? "none";
      },
    };
  }

  it("forwards calls with the target as receiver and passes data through", async () => {
    const target = fake();
    const bound = bindWebChatConnection(target, { clientId: "client-1", discussion: { employeeId: "employee-1", directory: "/discussion" } });
    expect(bound.label).toBe("fake");
    expect(bound.inc(3)).toBe(3);
    expect(bound.inc(2)).toBe(5);
    expect(target.count).toBe(5);
    await expect(bound.echo({ any: "thing" })).resolves.toEqual({ any: "thing" });
  });

  it("rejects conversation commands whose envelope client differs from the bound connection", () => {
    const bound = bindWebChatConnection(fake(), { clientId: "client-1", discussion: { employeeId: "employee-1", directory: "/discussion" } });
    expect(() => bound.sendConversationCommandV4({ envelope: { clientId: "client-2" } })).toThrow(
      "聊天连接身份已变化，请刷新页面。",
    );
    expect(() => bound.sendConversationCommandV4({})).toThrow("聊天连接身份已变化，请刷新页面。");
    expect(bound.sendConversationCommandV4({ envelope: { clientId: "client-1" } })).toBe(
      "client-1",
    );
  });

  it("only guards the conversation command; other methods keep their arguments", async () => {
    const bound = bindWebChatConnection(fake(), { clientId: "client-1", discussion: { employeeId: "employee-1", directory: "/discussion" } });
    await expect(bound.echo({ envelope: { clientId: "someone-else" } })).resolves.toEqual({
      envelope: { clientId: "someone-else" },
    });
  });

  it("keeps concurrent bound connections independent", async () => {
    const seen: unknown[] = [];
    const a = bindWebChatConnection(
      fake((v) => seen.push(v)),
      { clientId: "client-a", discussion: { employeeId: "employee-1", directory: "/discussion" } },
    );
    const b = bindWebChatConnection(
      fake((v) => seen.push(v)),
      { clientId: "client-b", discussion: { employeeId: "employee-1", directory: "/discussion" } },
    );
    await Promise.all([a.echo("for-a"), b.echo("for-b")]);
    expect(seen.sort()).toEqual(["for-a", "for-b"]);
    expect(() => a.sendConversationCommandV4({ envelope: { clientId: "client-b" } })).toThrow();
    expect(b.sendConversationCommandV4({ envelope: { clientId: "client-b" } })).toBe("client-b");
  });
});

describe("createDiscussionServices", () => {
  let base: string;
  let workspace: string;
  let store: ProductionStore;
  let models: {
    getView: ReturnType<typeof vi.fn>;
    getModelLevels: ReturnType<typeof vi.fn>;
    prepareChatModelCatalogue: ReturnType<typeof vi.fn>;
    getSessionModelLevels: ReturnType<typeof vi.fn>;
  };
  let services: ServiceCollection;

  beforeAll(async () => {
    base = await mkdtemp(join(tmpdir(), "chat-services-"));
    await mkdir(join(base, "workspace", "sub"), { recursive: true });
    workspace = await realpath(join(base, "workspace"));
    await writeFile(join(workspace, "sub", "hello-chat.txt"), "fixture");
    await writeFile(join(workspace, "top.txt"), "fixture");

    models = {
      getView: vi.fn(async () => ({ view: "fake-view" })),
      getModelLevels: vi.fn(async (arg?: unknown) => ({ levelsFor: arg ?? null })),
      prepareChatModelCatalogue: vi.fn(async () => true),
      getSessionModelLevels: vi.fn(async () => ({ sessionLevels: true })),
    };
    const engine = {
      models,
    };
    store = new ProductionStore("yellow", join(base, "store"), join(base, "exchange"));
    services = createDiscussionServices(workspace, {
      engine,
      store,
    } as unknown as ProductionNativeOptions);
  });

  afterAll(async () => {
    store.db.close();
    await rm(base, { recursive: true, force: true });
  });

  beforeEach(() => {
    vi.clearAllMocks();
    models.prepareChatModelCatalogue.mockResolvedValue(true);
  });

  function boundFiles(): Pick<WebFileService, "searchWorkspaceFiles"> {
    return bindWebChatConnection(services.get(IFileService), { clientId: "client-1", discussion: { employeeId: "employee-1", directory: workspace } });
  }

  it("searches subdirectories from the configured discussion workspace only", async () => {
    const files = boundFiles();
    const top = await files.searchWorkspaceFiles({
      rootPath: workspace,
      query: "hello",
      limit: 10,
    });
    expect(top.map((e) => e.path)).toEqual(["sub/hello-chat.txt"]);

    const sub = await files.searchWorkspaceFiles({
      rootPath: ".",
      query: "hello",
      limit: 10,
    });
    expect(sub.map((e) => e.path)).toEqual(["sub/hello-chat.txt"]);
  });

  it("defaults the search limit and rejects directories outside the root without leaking paths", async () => {
    const files = boundFiles();
    await expect(
      files.searchWorkspaceFiles({ rootPath: base, query: "hello" }),
    ).rejects.toMatchObject({ code: "BUSINESS_RULE_VIOLATION" });
    await expect(
      files.searchWorkspaceFiles({ rootPath: join(workspace, "missing"), query: "hello" }),
    ).rejects.toMatchObject({ code: "BUSINESS_RULE_VIOLATION" });
    await expect(
      files.searchWorkspaceFiles({ rootPath: join(workspace, "top.txt"), query: "hello" }),
    ).rejects.toMatchObject({ code: "BUSINESS_RULE_VIOLATION" });
  });

  it("validates search requests: single argument, schema bounds and required fields", async () => {
    const files = boundFiles();
    const call = files.searchWorkspaceFiles as (...args: unknown[]) => Promise<unknown>;
    await expect(call({ rootPath: workspace, query: "hello" }, {})).rejects.toMatchObject({
      code: "INVALID_ARGUMENT",
    });
    await expect(call({ rootPath: workspace, query: "hello", limit: 1001 })).rejects.toThrow();
    await expect(call({ rootPath: workspace })).rejects.toThrow();
    await expect(call({ rootPath: workspace, query: "hello", sessionId: 42 })).rejects.toThrow();
  });

  it("readTree returns empty projects/tasks for a fresh runtime and rejects arguments", async () => {
    const project = bindWebChatConnection(services.get(IProjectService), {
      clientId: "client-1", discussion: { employeeId: "employee-1", directory: workspace },
    });
    await expect(project.readTree()).resolves.toEqual({ projects: [], tasks: [] });
    const call = project.readTree as (...args: unknown[]) => Promise<unknown>;
    await expect(call({})).rejects.toThrow("会话提及列表不接收参数。");
  });

  it("model service reads levels, rejecting extra arguments", async () => {
    const model = bindWebChatConnection(services.get(IModelSelectionService), {
      clientId: "client-1", discussion: { employeeId: "employee-1", directory: workspace },
    });
    await expect(model.getModelLevels()).resolves.toEqual<unknown>({ levelsFor: null });

    await expect(model.getModelLevels({ workspacePath: "." })).resolves.toEqual<unknown>({
      levelsFor: { workspacePath: workspace },
    });
    expect(models.prepareChatModelCatalogue).toHaveBeenCalledWith(workspace);

    await expect(model.getView()).resolves.toEqual<unknown>({ view: "fake-view" });
  });

  it("getModelLevels fails cleanly when the catalogue cannot be prepared", async () => {
    const model = bindWebChatConnection(services.get(IModelSelectionService), {
      clientId: "client-1", discussion: { employeeId: "employee-1", directory: workspace },
    });
    models.prepareChatModelCatalogue.mockResolvedValueOnce(false);
    await expect(model.getModelLevels({ workspacePath: workspace })).rejects.toThrow(
      "无法读取项目模型目录。",
    );

    const levelsCall = model.getModelLevels as (...args: unknown[]) => Promise<unknown>;
    await expect(
      levelsCall({ workspacePath: workspace }, { workspacePath: workspace }),
    ).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
    await expect(levelsCall({ workspacePath: base })).rejects.toMatchObject({
      code: "BUSINESS_RULE_VIOLATION",
    });
  });
});
