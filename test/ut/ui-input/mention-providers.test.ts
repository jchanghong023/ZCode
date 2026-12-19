// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WORKSPACE_FILE_SEARCH_DISPLAY_CAP } from "@zcode/shared/workspaceFileSearch";
import { useSkillsMentionProvider } from "../../../packages/ui/src/mentions/providers/skillsMentionProvider.js";
import { useSessionsMentionProvider } from "../../../packages/ui/src/mentions/providers/sessionsMentionProvider.js";
import { useFileMentionProvider } from "../../../packages/ui/src/mentions/providers/fileMentionProvider.js";
import type { MentionCategoryResult } from "../../../packages/ui/src/mentions/mentionTypes.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

interface FakeSkill {
  id: string;
  name: string;
  description: string;
  path: string;
  scope: "workspace" | "plugin" | "user";
}

const hoisted = vi.hoisted(() => ({
  skillsResult: { skills: [] as never[], loading: false, error: null as string | null },
  services: null as never,
}));

vi.mock("@/hooks/useSkills.js", () => ({
  useSkills: () => hoisted.skillsResult,
}));

vi.mock("@/i18n/IntlProvider.js", () => ({
  useZCodeIntl: () => ({
    locale: "en",
    intl: {
      formatMessage: ({ id }: { id: string }) => (id === "taskList.untitled" ? "Untitled" : id),
    },
  }),
}));

vi.mock("@/hooks/useWorkspaceServices.js", () => ({
  useWorkspaceServicesResolution: () => ({ services: hoisted.services }),
}));

function broadcastOnlyServices() {
  return {
    broadcastService: { onMessage: () => ({ dispose: vi.fn() }) },
    projectService: undefined,
    fileService: { searchWorkspaceFiles: vi.fn(async () => []) },
  };
}

const mounted: Array<{ unmount(): void }> = [];

function mount(renderFn: () => void) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const handle = {
    rerender: () =>
      act(() => {
        root.render(createElement(Probe, { renderFn }));
      }),
    unmount: () =>
      act(() => {
        root.unmount();
      }),
  };
  mounted.push(handle);
  handle.rerender();
  return handle;
}

function Probe({ renderFn }: { renderFn: () => void }) {
  renderFn();
  return null;
}

async function flushMicrotasks() {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
}

// 被测提供方只有 promise 链异步（无定时器），定量微任务冲刷是确定性的。
async function flush() {
  await act(async () => {
    await flushMicrotasks();
  });
}

beforeEach(() => {
  hoisted.skillsResult = { skills: [], loading: false, error: null };
  hoisted.services = broadcastOnlyServices() as never;
});

afterEach(() => {
  while (mounted.length) mounted.pop()?.unmount();
  document.body.innerHTML = "";
});

describe("skills mention provider", () => {
  function skill(partial: Partial<FakeSkill>): FakeSkill {
    return {
      id: partial.id ?? "s1",
      name: "review",
      description: "Reviews code",
      path: "skills/review/SKILL.md",
      scope: "user",
      ...partial,
    };
  }

  it("collapses same-name skills case-insensitively preferring workspace > plugin > user", () => {
    hoisted.skillsResult = {
      skills: [
        skill({ id: "user-1", name: "Review", scope: "user" }),
        skill({ id: "plugin-1", name: "review", scope: "plugin", path: "plugins/review.md" }),
        skill({ id: "ws-1", name: "REVIEW", scope: "workspace", path: "ws/review.md" }),
        skill({ id: "other", name: "triage", scope: "user" }),
      ] as never[],
      loading: false,
      error: null,
    };
    let latest: MentionCategoryResult | undefined;
    mount(() => {
      latest = useSkillsMentionProvider(
        "ws",
        undefined,
        null,
        "glm" as never,
        "",
        true,
        false,
        "none",
        "Skills",
      );
    });
    const review = latest!.items.find((item) => item.value.toLowerCase() === "review");
    expect(review).toMatchObject({
      id: "skill:ws-1",
      category: "skills",
      label: "REVIEW",
      data: { scope: "workspace", path: "ws/review.md" },
    });
    expect(review?.description).toContain("Workspace");
    expect(review?.markdown).toBe("[$REVIEW](./ws/review.md)");
    expect(latest!.items).toHaveLength(2);
  });

  it("plugin beats user when no workspace copy exists", () => {
    hoisted.skillsResult = {
      skills: [
        skill({ id: "user-1", scope: "user" }),
        skill({ id: "plugin-1", scope: "plugin", path: "p/review.md" }),
      ] as never[],
      loading: false,
      error: null,
    };
    let latest: MentionCategoryResult | undefined;
    mount(() => {
      latest = useSkillsMentionProvider(
        "ws",
        undefined,
        null,
        "glm" as never,
        "",
        true,
        false,
        "none",
        "Skills",
      );
    });
    expect(latest!.items[0]?.id).toBe("skill:plugin-1");
  });

  it("requireQuery hides everything until the user types, disabled hides even matches", () => {
    hoisted.skillsResult = { skills: [skill({})] as never[], loading: true, error: "boom" };
    let latest: MentionCategoryResult | undefined;
    const handle = mount(() => {
      latest = useSkillsMentionProvider(
        "ws",
        undefined,
        null,
        "glm" as never,
        "",
        true,
        true,
        "none",
        "Skills",
      );
    });
    expect(latest!.items).toEqual([]);
    expect(latest!.loading).toBe(true);
    expect(latest!.error?.message).toBe("boom");

    handle.rerender();
    hoisted.skillsResult = { skills: [skill({})] as never[], loading: false, error: null };
    let disabled: MentionCategoryResult | undefined;
    mount(() => {
      disabled = useSkillsMentionProvider(
        "ws",
        undefined,
        null,
        "glm" as never,
        "rev",
        false,
        false,
        "none",
        "Skills",
      );
    });
    expect(disabled!.items).toEqual([]);
  });

  it("catalog commands mode only surfaces skill entries with $ markdown", () => {
    hoisted.skillsResult = {
      skills: [skill({ name: "from-hook" })] as never[],
      loading: false,
      error: null,
    };
    let latest: MentionCategoryResult | undefined;
    mount(() => {
      latest = useSkillsMentionProvider(
        "ws",
        undefined,
        null,
        "glm" as never,
        "",
        true,
        false,
        "none",
        "Skills",
        [
          { source: "builtin", name: "model", description: "Pick model" },
          { source: "skill", name: "skill:review", description: "Review changes" },
        ] as never,
      );
    });
    expect(latest!.items).toHaveLength(1);
    expect(latest!.items[0]).toMatchObject({
      label: "review",
      value: "review",
      markdown: "$review",
    });
  });
});

describe("sessions mention provider", () => {
  function task(partial: Record<string, unknown>) {
    return {
      taskId: "sess_1",
      title: "Alpha work",
      createdAt: 100,
      updatedAt: 200,
      workspacePath: "/ws/alpha",
      workspaceIdentity: undefined,
      projectId: "proj-a",
      ...partial,
    };
  }

  function tree(tasks: unknown[], projects: unknown[] = [{ id: "proj-a", name: "Alpha" }]) {
    return { tasks, projects };
  }

  function setup(readTree: () => Promise<unknown>) {
    hoisted.services = {
      ...broadcastOnlyServices(),
      projectService: { readTree },
    } as never;
  }

  it("current-workspace scope filters by workspace, dedupes newest, strips session marker titles", async () => {
    setup(async () =>
      tree([
        task({ taskId: "sess_1", title: "#sess_1 Alpha work", updatedAt: 300 }),
        task({ taskId: "sess_1", title: "stale copy", updatedAt: 100 }),
        task({ taskId: "sess_2", title: "#session_x", updatedAt: 400 }),
        task({
          taskId: "sess_3",
          title: "Other workspace",
          workspacePath: "/ws/beta",
          updatedAt: 500,
        }),
      ]),
    );
    let latest: MentionCategoryResult | undefined;
    mount(() => {
      latest = useSessionsMentionProvider(
        "glm" as never,
        "/ws/alpha",
        undefined,
        "",
        true,
        "current-workspace",
        "none",
        "Sessions",
      );
    });
    await flush();
    expect(latest!.loading).toBe(false);
    expect(latest!.groups).toBeUndefined();
    // sess_3 在别的 workspace 被过滤；重复的 sess_1 保留 updatedAt 最大的一条。
    expect(latest!.items.map((i) => i.id)).toEqual(["session:sess_2", "session:sess_1"]);
    expect(latest!.items[1]?.label).toBe("Alpha work");
    expect(latest!.items[1]?.markdown).toBe("[#Alpha work](#sess_1)");
    // 只有会话标记的标题回退 Untitled。
    expect(latest!.items[0]?.label).toBe("Untitled");
    expect(latest!.items[1]?.openSessionTarget).toEqual({
      sessionId: "sess_1",
      workspacePath: "/ws/alpha",
      workspaceIdentity: undefined,
    });
  });

  it("same-authority scope groups by project (unknown falls back) and caps each group at 20", async () => {
    const many = Array.from({ length: 25 }, (_, i) =>
      task({ taskId: `sess_${i}`, title: `T${i}`, updatedAt: 100 + i, projectId: "proj-a" }),
    );
    setup(async () =>
      tree(
        [
          ...many,
          task({ taskId: "sess_x", title: "Loose", projectId: "proj-missing", updatedAt: 999 }),
        ],
        [{ id: "proj-a", name: "Alpha" }],
      ),
    );
    let latest: MentionCategoryResult | undefined;
    mount(() => {
      latest = useSessionsMentionProvider(
        "glm" as never,
        "/ws/alpha",
        undefined,
        "",
        true,
        "same-authority-workspaces",
        "none",
        "Sessions",
        "Unclassified",
      );
    });
    await flush();
    expect(latest!.groups).toHaveLength(2);
    const alpha = latest!.groups!.find((g) => g.title === "Alpha");
    const loose = latest!.groups!.find((g) => g.title === "Unclassified");
    expect(alpha?.items).toHaveLength(20);
    expect(alpha?.items[0]?.label).toBe("T24");
    expect(loose?.items.map((i) => i.id)).toEqual(["session:sess_x"]);
    expect(latest!.items).toHaveLength(21);
  });

  it("read failure surfaces its error and disabled never reads", async () => {
    const failing = vi.fn(async (): Promise<never> => {
      throw new Error("tree-down");
    });
    setup(failing);
    let latest: MentionCategoryResult | undefined;
    mount(() => {
      latest = useSessionsMentionProvider(
        "glm" as never,
        "/ws/alpha",
        undefined,
        "",
        true,
        "current-workspace",
        "none",
        "Sessions",
      );
    });
    await flush();
    expect(latest!.error?.message).toBe("tree-down");
    expect(latest!.loading).toBe(false);
    expect(latest!.items).toEqual([]);

    const neverCalled = vi.fn(async () => tree([]));
    setup(neverCalled);
    let disabled: MentionCategoryResult | undefined;
    mount(() => {
      disabled = useSessionsMentionProvider(
        "glm" as never,
        "/ws/alpha",
        undefined,
        "",
        false,
        "current-workspace",
        "none",
        "Sessions",
      );
    });
    await flush();
    expect(neverCalled).not.toHaveBeenCalled();
    expect(disabled!.items).toEqual([]);
    expect(disabled!.loading).toBe(false);
    expect(disabled!.error).toBeNull();
  });
});

describe("file mention provider", () => {
  function entry(relativePath: string, path = `/ws/${relativePath}`) {
    return { relativePath, path };
  }

  it("maps entries to basename mentions, dedupes by path, passes query+cap through", async () => {
    const search = vi.fn(async () => [
      entry("src/components/Button.tsx"),
      entry("src/components/Button.tsx"),
      entry("README.md"),
    ]);
    // 走 fileService 分支（非 context.searchWorkspaceFiles 直通分支）：此处才做按 path 去重。
    hoisted.services = {
      ...broadcastOnlyServices(),
      fileService: { searchWorkspaceFiles: search },
    } as never;
    let latest: MentionCategoryResult | undefined;
    mount(() => {
      latest = useFileMentionProvider("F:/ws/proj", undefined, "butt", true, "none", "Files");
    });
    await flush();
    expect(search).toHaveBeenCalledWith({
      rootPath: "F:/ws/proj",
      query: "butt",
      limit: WORKSPACE_FILE_SEARCH_DISPLAY_CAP,
    });
    expect(latest!.items).toHaveLength(2);
    expect(latest!.items[0]).toMatchObject({
      label: "Button.tsx",
      value: "src/components/Button.tsx",
      markdown: "[Button.tsx](./src/components/Button.tsx)",
      data: { kind: "file", rootName: "proj" },
    });
  });

  it("empty query uses the preview limit when one is provided", async () => {
    const search = vi.fn(async () => [entry("a.ts")]);
    mount(() => {
      useFileMentionProvider("ws", undefined, "", true, "none", "Files", 2, {
        searchWorkspaceFiles: search as never,
      });
    });
    await flush();
    expect(search).toHaveBeenCalledWith(expect.objectContaining({ limit: 2 }));
  });

  it("a failed search sticks: later query changes do not retry within the same scope", async () => {
    const search = vi.fn(async (): Promise<never> => {
      throw new Error("search-down");
    });
    let latest: MentionCategoryResult | undefined;
    let query = "a";
    const handle = mount(() => {
      latest = useFileMentionProvider("ws", undefined, query, true, "none", "Files", undefined, {
        searchWorkspaceFiles: search as never,
      });
    });
    await flush();
    expect(search).toHaveBeenCalledTimes(1);
    expect(latest!.error?.message).toBe("search-down");
    expect(latest!.loading).toBe(false);

    query = "ab";
    handle.rerender();
    await flush();
    expect(search).toHaveBeenCalledTimes(1);
    expect(latest!.error?.message).toBe("search-down");
  });

  it("disabled provider never searches", async () => {
    const search = vi.fn(async () => [entry("a.ts")]);
    let latest: MentionCategoryResult | undefined;
    mount(() => {
      latest = useFileMentionProvider("ws", undefined, "a", false, "none", "Files", undefined, {
        searchWorkspaceFiles: search as never,
      });
    });
    await flush();
    expect(search).not.toHaveBeenCalled();
    expect(latest!.items).toEqual([]);
    expect(latest!.loading).toBe(false);
  });

  it("stale responses lose to newer queries", async () => {
    const pending: Array<(value: unknown) => void> = [];
    const search = vi.fn(() => {
      const { promise, resolve } = Promise.withResolvers<unknown>();
      pending.push(resolve as (value: unknown) => void);
      return promise;
    });
    let latest: MentionCategoryResult | undefined;
    let query = "a";
    const handle = mount(() => {
      latest = useFileMentionProvider("ws", undefined, query, true, "none", "Files", undefined, {
        searchWorkspaceFiles: search as never,
      });
    });
    query = "ab";
    handle.rerender();
    expect(pending).toHaveLength(2);

    await act(async () => {
      (pending[1] as (v: unknown) => void)([entry("new.ts")]);
      await flushMicrotasks();
    });
    expect(latest!.items.map((i) => i.value)).toEqual(["new.ts"]);

    await act(async () => {
      (pending[0] as (v: unknown) => void)([entry("old.ts")]);
      await flushMicrotasks();
    });
    expect(latest!.items.map((i) => i.value)).toEqual(["new.ts"]);
  });
});
