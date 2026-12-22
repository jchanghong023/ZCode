import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import type { ZCodeConfigOption, ZCodeTaskMeta } from "@zcode/shared";
import {
  useZCodeSessionStore,
  createDefaultWorkspaceState,
  getDefaultWorkspaceState,
  FALLBACK_PROVIDER,
  getTaskUiState,
  resolveWorkspaceStateKey,
  updateWorkspaceState,
  type ElicitationFormDraft,
  type WorkspaceZCodeUIState,
} from "../../../packages/ui/src/store/zcodeSessionStore.js";
import { getComposerDraftStorageKey } from "../../../packages/ui/src/lib/chatComposerDraftStorage.js";
import { getV4ComposerDraftStorageKey } from "../../../packages/ui/src/v4/composer/composerDraftStore.js";

const PATH = "/work/project";
const IDENTITY = "ssh://host-a/work/project";

function task(overrides: Partial<ZCodeTaskMeta> = {}): ZCodeTaskMeta {
  return {
    taskId: "task-1",
    traceId: "trace-1",
    title: "任务",
    workspacePath: PATH,
    createdAt: 1,
    updatedAt: 2,
    mode: "default",
    ...overrides,
  };
}

function options(value = "glm-4"): ZCodeConfigOption[] {
  return [
    {
      id: "model",
      name: "模型",
      type: "select",
      currentValue: value,
      options: [{ value, name: value }],
    },
  ];
}

function draft(questionIndex = 0): ElicitationFormDraft {
  return {
    questionIndex,
    drafts: { q1: { selectedValues: ["yes"], customAnswer: "备注" } },
  };
}

function stateOf(key = PATH): WorkspaceZCodeUIState {
  return useZCodeSessionStore.getState().getWorkspaceState(PATH, key === PATH ? undefined : key);
}

beforeEach(() => {
  useZCodeSessionStore.setState({ workspaces: {} });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("workspace bucket resolution", () => {
  it("trims identity and falls back to path for blank identity", () => {
    expect(resolveWorkspaceStateKey(PATH, "  ssh://h/p  ")).toBe("ssh://h/p");
    expect(resolveWorkspaceStateKey(PATH, "   ")).toBe(PATH);
    expect(resolveWorkspaceStateKey(PATH, "")).toBe(PATH);
    expect(resolveWorkspaceStateKey(PATH)).toBe(PATH);
    expect(resolveWorkspaceStateKey(PATH, undefined)).toBe(PATH);
  });

  it("returns the stable default bucket for an unknown workspace without writing it", () => {
    const first = stateOf();
    const second = useZCodeSessionStore.getState().getWorkspaceState(PATH);
    expect(first).toBe(second);
    expect(first).toBe(getDefaultWorkspaceState());
    expect(first.selectedProvider).toBe(FALLBACK_PROVIDER);
    expect(first.draftRuntimeInvalidationVersion).toBe(0);
    expect(useZCodeSessionStore.getState().workspaces).toEqual({});
  });

  it("factory buckets are independent while the shared default stays stable", () => {
    const a = createDefaultWorkspaceState(FALLBACK_PROVIDER);
    const b = createDefaultWorkspaceState(FALLBACK_PROVIDER);
    expect(a).not.toBe(b);
    a.taskUiByTaskId["x"] = { elicitationRequest: null, elicitationFormDraftsByRequestId: {} };
    expect(b.taskUiByTaskId).toEqual({});
    expect(getDefaultWorkspaceState()).toBe(getDefaultWorkspaceState());
  });

  it("identity bucket wins over path bucket once it exists; path writes stay invisible to it", () => {
    const store = useZCodeSessionStore.getState();
    store.setTaskElicitationFormDraft(PATH, "task-1", "req-1", draft());
    store.setTaskElicitationFormDraft(PATH, "task-1", "req-remote", draft(1), IDENTITY);

    const byIdentity = stateOf(IDENTITY);
    const byPath = stateOf();
    expect(
      Object.keys(byIdentity.taskUiByTaskId["task-1"]!.elicitationFormDraftsByRequestId),
    ).toEqual(["req-remote"]);
    expect(Object.keys(byPath.taskUiByTaskId["task-1"]!.elicitationFormDraftsByRequestId)).toEqual([
      "req-1",
    ]);

    // 后续按 path 写入只能落到 path 桶，不能动态合并进已存在的 identity 桶。
    store.setTaskElicitationFormDraft(PATH, "task-1", "req-later", draft(2));
    expect(
      Object.keys(stateOf(IDENTITY).taskUiByTaskId["task-1"]!.elicitationFormDraftsByRequestId),
    ).toEqual(["req-remote"]);
    expect(
      Object.keys(stateOf().taskUiByTaskId["task-1"]!.elicitationFormDraftsByRequestId),
    ).toEqual(["req-1", "req-later"]);
  });

  it("first identity write migrates only tasks whose optimistic meta carries that identity", () => {
    const matching = task({ taskId: "remote-task", workspaceIdentity: IDENTITY });
    const other = task({ taskId: "local-task", workspaceIdentity: "ssh://host-b/other" });
    const noIdentity = task({ taskId: "plain-task" });
    const seeded: WorkspaceZCodeUIState = {
      ...createDefaultWorkspaceState(FALLBACK_PROVIDER),
      optimisticTaskListByTaskId: {
        "remote-task": matching,
        "local-task": other,
        "plain-task": noIdentity,
      },
      taskConfigOptionsByTaskId: {
        "remote-task": options("old"),
        "local-task": options("local-old"),
        "plain-task": options("plain-old"),
      },
      taskConfigOptionsStatusByTaskId: {
        "remote-task": "error",
        "local-task": "ready",
        "plain-task": "loading",
      },
      taskUiByTaskId: {
        "remote-task": {
          elicitationRequest: null,
          elicitationFormDraftsByRequestId: { r: draft() },
        },
        "local-task": {
          elicitationRequest: null,
          elicitationFormDraftsByRequestId: { l: draft() },
        },
      },
    };
    useZCodeSessionStore.setState({ workspaces: { [PATH]: seeded } });

    useZCodeSessionStore
      .getState()
      .setTaskConfigOptions(PATH, "remote-task", options("new"), IDENTITY);

    const identityBucket = stateOf(IDENTITY);
    expect(Object.keys(identityBucket.optimisticTaskListByTaskId)).toEqual(["remote-task"]);
    expect(identityBucket.optimisticTaskListByTaskId["remote-task"]).toBe(matching);
    expect(identityBucket.taskConfigOptionsByTaskId).toEqual({ "remote-task": options("new") });
    expect(identityBucket.taskConfigOptionsStatusByTaskId).toEqual({ "remote-task": "ready" });
    expect(Object.keys(identityBucket.taskUiByTaskId)).toEqual(["remote-task"]);
    expect(identityBucket.draftRuntimeInvalidationVersion).toBe(0);
    // 迁移不改动来源 path 桶（只读种子），也不把新配置写回 path 桶。
    expect(useZCodeSessionStore.getState().workspaces[PATH]).toBe(seeded);
    expect(seeded.taskConfigOptionsByTaskId["remote-task"]).toEqual(options("old"));
  });

  it("updateWorkspaceState is a reference no-op when the updater returns the current bucket", () => {
    useZCodeSessionStore.getState().setTaskElicitationFormDraft(PATH, "task-1", "req-1", draft());
    const state = useZCodeSessionStore.getState();
    const result = updateWorkspaceState(state, PATH, (current) => current);
    expect(result.workspaces).toBe(state.workspaces);
    const identityResult = updateWorkspaceState(state, PATH, (current) => current, IDENTITY);
    // identity 尚未落桶时也只是读取种子：no-op 不能凭空创建 identity 桶污染 selector 缓存。
    expect(identityResult.workspaces).toBe(state.workspaces);
    expect(useZCodeSessionStore.getState().workspaces[IDENTITY]).toBeUndefined();
  });
});

describe("draft runtime invalidation", () => {
  it("increments only the targeted bucket, creating it on first use", () => {
    const store = useZCodeSessionStore.getState();
    store.invalidateDraftRuntime(PATH);
    store.invalidateDraftRuntime(PATH);
    store.invalidateDraftRuntime("/other");
    expect(stateOf().draftRuntimeInvalidationVersion).toBe(2);
    expect(
      useZCodeSessionStore.getState().getWorkspaceState("/other").draftRuntimeInvalidationVersion,
    ).toBe(1);
    expect(
      useZCodeSessionStore.getState().getWorkspaceState("/never").draftRuntimeInvalidationVersion,
    ).toBe(0);
  });

  it("identity invalidation does not create or bump the path bucket", () => {
    useZCodeSessionStore.getState().invalidateDraftRuntime(PATH, IDENTITY);
    expect(Object.keys(useZCodeSessionStore.getState().workspaces)).toEqual([IDENTITY]);
    expect(stateOf(IDENTITY).draftRuntimeInvalidationVersion).toBe(1);
    expect(useZCodeSessionStore.getState().workspaces[PATH]).toBeUndefined();
  });
});

describe("task config options", () => {
  it("stores a copy, defaults status to ready, and isolates tasks", () => {
    const input = options();
    useZCodeSessionStore.getState().setTaskConfigOptions(PATH, "task-1", input);
    input.push({ id: "extra", name: "额外", type: "boolean", currentValue: true });

    const bucket = stateOf();
    expect(bucket.taskConfigOptionsByTaskId["task-1"]).toEqual(options());
    expect(bucket.taskConfigOptionsByTaskId["task-1"]).not.toBe(input);
    expect(bucket.taskConfigOptionsStatusByTaskId["task-1"]).toBe("ready");
    expect(bucket.taskConfigOptionsByTaskId["task-2"]).toBeUndefined();
  });

  it("skips equivalent rewrites (same content, new references) without notifying a new bucket", () => {
    const store = useZCodeSessionStore.getState();
    store.setTaskConfigOptions(PATH, "task-1", options(), undefined, "loading");
    const before = useZCodeSessionStore.getState().workspaces;
    store.setTaskConfigOptions(PATH, "task-1", options(), undefined, "loading");
    expect(useZCodeSessionStore.getState().workspaces).toBe(before);

    // 状态变化本身是真实变化：即使选项等价也要落桶。
    store.setTaskConfigOptions(PATH, "task-1", options(), undefined, "ready");
    expect(useZCodeSessionStore.getState().workspaces).not.toBe(before);
    expect(stateOf().taskConfigOptionsStatusByTaskId["task-1"]).toBe("ready");

    // 新内容同样要落桶（错误恢复到可用配置）。
    store.setTaskConfigOptions(PATH, "task-1", options("glm-5"), undefined, "ready");
    expect(stateOf().taskConfigOptionsByTaskId["task-1"]).toEqual(options("glm-5"));
  });

  it("empty options with the implicit ready status do not create a bucket for a fresh task", () => {
    useZCodeSessionStore.getState().setTaskConfigOptions(PATH, "task-1", []);
    expect(useZCodeSessionStore.getState().workspaces).toEqual({});
    // 但显式 loading 需要记录在案，供 UI 显示加载态。
    useZCodeSessionStore.getState().setTaskConfigOptions(PATH, "task-1", [], undefined, "loading");
    expect(stateOf().taskConfigOptionsStatusByTaskId["task-1"]).toBe("loading");
    expect(stateOf().taskConfigOptionsByTaskId["task-1"]).toEqual([]);
  });
});

describe("elicitation form drafts", () => {
  it("keeps drafts per task and per request and preserves the task's pending request", () => {
    const store = useZCodeSessionStore.getState();
    store.setTaskElicitationFormDraft(PATH, "task-1", "req-1", draft(0));
    store.setTaskElicitationFormDraft(PATH, "task-1", "req-2", draft(2));
    store.setTaskElicitationFormDraft(PATH, "task-2", "req-1", draft(5));

    const bucket = stateOf();
    expect(getTaskUiState(bucket, "task-1").elicitationFormDraftsByRequestId["req-1"]).toEqual(
      draft(0),
    );
    expect(getTaskUiState(bucket, "task-1").elicitationFormDraftsByRequestId["req-2"]).toEqual(
      draft(2),
    );
    expect(getTaskUiState(bucket, "task-1").elicitationRequest).toBeNull();
    expect(getTaskUiState(bucket, "task-2").elicitationFormDraftsByRequestId["req-1"]).toEqual(
      draft(5),
    );
    expect(getTaskUiState(bucket, "missing")).toEqual({
      elicitationRequest: null,
      elicitationFormDraftsByRequestId: {},
    });
  });

  it("removing a missing draft is a no-op and removing one keeps siblings", () => {
    const store = useZCodeSessionStore.getState();
    store.removeTaskElicitationFormDraft(PATH, "task-1", "nope");
    expect(useZCodeSessionStore.getState().workspaces).toEqual({});

    store.setTaskElicitationFormDraft(PATH, "task-1", "req-1", draft(0));
    store.setTaskElicitationFormDraft(PATH, "task-1", "req-2", draft(1));
    const before = useZCodeSessionStore.getState().workspaces;
    store.removeTaskElicitationFormDraft(PATH, "task-1", "absent");
    expect(useZCodeSessionStore.getState().workspaces).toBe(before);

    store.removeTaskElicitationFormDraft(PATH, "task-1", "req-1");
    expect(
      Object.keys(stateOf().taskUiByTaskId["task-1"]!.elicitationFormDraftsByRequestId),
    ).toEqual(["req-2"]);
  });
});

describe("removeTaskState", () => {
  it("clears every per-task map for the deleted task, keeps others, and scrubs persisted composer drafts", () => {
    const storage = new Map<string, string>();
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => void storage.set(key, value),
        removeItem: (key: string) => void storage.delete(key),
      },
    });
    const legacyKey = getComposerDraftStorageKey(PATH);
    const v4Key = getV4ComposerDraftStorageKey(PATH, undefined);
    storage.set(
      legacyKey,
      JSON.stringify({
        version: 1,
        scopes: { "task-1": { text: "旧草稿" }, "task-2": { text: "保留" } },
      }),
    );
    storage.set(
      v4Key,
      JSON.stringify({
        version: 1,
        scopes: { "task-1": { text: "v4 草稿" }, "task-2": { text: "保留" } },
      }),
    );

    const store = useZCodeSessionStore.getState();
    store.setTaskConfigOptions(PATH, "task-1", options());
    store.setTaskConfigOptions(PATH, "task-2", options());
    store.setTaskElicitationFormDraft(PATH, "task-1", "req-1", draft());
    useZCodeSessionStore.setState((state) => ({
      workspaces: {
        ...state.workspaces,
        [PATH]: {
          ...state.workspaces[PATH]!,
          optimisticTaskListByTaskId: {
            "task-1": task({ taskId: "task-1" }),
            "task-2": task({ taskId: "task-2" }),
          },
        },
      },
    }));

    store.removeTaskState(PATH, "task-1");

    const bucket = stateOf();
    expect(bucket.taskUiByTaskId["task-1"]).toBeUndefined();
    expect(bucket.taskConfigOptionsByTaskId["task-1"]).toBeUndefined();
    expect(bucket.taskConfigOptionsStatusByTaskId["task-1"]).toBeUndefined();
    expect(bucket.optimisticTaskListByTaskId["task-1"]).toBeUndefined();
    expect(bucket.taskConfigOptionsByTaskId["task-2"]).toEqual(options());
    expect(bucket.optimisticTaskListByTaskId["task-2"]?.taskId).toBe("task-2");

    expect(JSON.parse(storage.get(legacyKey)!).scopes).toEqual({ "task-2": { text: "保留" } });
    const v4Scopes = JSON.parse(storage.get(v4Key)!).scopes as Record<string, { text: string }>;
    expect(v4Scopes["task-1"]).toBeUndefined();
    expect(v4Scopes["task-2"]?.text).toBe("保留");
  });

  it("deleting an unknown task leaves other tasks' state intact", () => {
    const store = useZCodeSessionStore.getState();
    store.setTaskConfigOptions(PATH, "task-1", options());
    store.removeTaskState(PATH, "ghost");
    expect(stateOf().taskConfigOptionsByTaskId["task-1"]).toEqual(options());
  });
});
