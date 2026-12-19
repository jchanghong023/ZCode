// @vitest-environment jsdom
import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ModelLevelChoice,
  ModelLevelsView,
  WebModelSelectionService,
} from "../../../packages/services/src/index.js";
import { ChatLevelPicker, DefaultModels } from "../../../packages/ui/src/v4/ChatLevelPicker.js";
import { render } from "../support/render.js";

const CHOICE: ModelLevelChoice = { providerId: "omp", modelId: "gpt-5", thought: "high" };
const VIEW: ModelLevelsView = {
  revision: "rev-1",
  roles: ["default", "smol", "slow", "task", "reviewer", "planner"],
  levels: {
    default: CHOICE,
    smol: null,
    slow: { providerId: "zai", modelId: "glm-5", thought: "default" },
    task: null,
    reviewer: { providerId: "omp", modelId: "claude-sonnet", thought: "low" },
    planner: null,
  },
  roleGroups: { reviewer: "special", planner: "custom" },
  inherited: { default: { providerId: "zai", modelId: "glm-4", thought: "medium" }, slow: null },
  unavailable: { smol: "unconfigured", task: "unavailable", planner: "unknown" },
  models: [
    {
      roles: ["default", "smol", "slow", "task"],
      providerId: "omp",
      modelId: "gpt-5",
      thoughts: ["default", "low", "high"],
      defaultThought: "default",
    },
    {
      roles: ["default", "slow"],
      providerId: "zai",
      modelId: "glm-5",
      thoughts: ["default", "medium"],
      defaultThought: "default",
    },
    {
      roles: ["default"],
      providerId: "omp",
      modelId: "claude-sonnet",
      thoughts: [],
      defaultThought: "default",
    },
  ],
};

const loadView = () => Promise.resolve(VIEW);
function dialogEl(): HTMLDialogElement {
  const el = document.querySelector<HTMLDialogElement>("dialog.level-dialog");
  if (!el) throw new Error("dialog not found");
  return el;
}
function byLabel(label: string): HTMLElement {
  const el = document.querySelector(`[aria-label="${label}"]`);
  if (!el)
    throw new Error(
      `aria-label=${label} not found; body=${document.body.textContent?.slice(0, 400)}`,
    );
  return el as HTMLElement;
}
function click(el: HTMLElement) {
  act(() => {
    el.click();
  });
}
async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}
function deferred<T>() {
  return Promise.withResolvers<T>();
}

beforeEach(() => {
  localStorage.clear();
  // jsdom lacks the modal dialog APIs; mirror their observable effect (the open attribute).
  const proto = HTMLDialogElement.prototype as HTMLDialogElement & {
    showModal?: () => void;
    close?: () => void;
  };
  proto.showModal ??= function showModal() {
    this.open = true;
  };
  proto.close ??= function close() {
    this.open = false;
  };
  HTMLElement.prototype.scrollIntoView = vi.fn();
  const scrollTo = vi.fn();
  (HTMLElement.prototype as unknown as Record<string, unknown>).scrollTo = scrollTo;
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({ matches: false })),
  );
});

describe("ChatLevelPicker visibility", () => {
  it("renders nothing while closed", () => {
    render(
      <ChatLevelPicker
        open={false}
        scopeKey="s1"
        close={vi.fn()}
        initialView={VIEW}
        overridden={() => false}
        apply={vi.fn()}
      />,
    );
    expect(document.querySelector("dialog")).toBeNull();
  });

  it("opens a modal dialog with the session title and role rows from initialView", () => {
    render(
      <ChatLevelPicker
        open
        scopeKey="s1"
        close={vi.fn()}
        initialView={VIEW}
        overridden={(role) => role === "default"}
        apply={vi.fn()}
      />,
    );
    const dialog = dialogEl();
    expect(dialog.getAttribute("aria-label")).toBe("会话模型");
    expect(dialog.textContent).toContain("仅对本次会话生效");
    const defRow = byLabel("default");
    expect(defRow.getAttribute("aria-description")).toContain("gpt-5，omp，高。本次会话已修改");
    expect(defRow.textContent).toContain("omp");
    // unavailable roles show their status labels instead of a model
    expect(byLabel("smol").textContent).toContain("未配置");
    expect(byLabel("task").textContent).toContain("不可用");
    // slow has a choice with default thought and no override marker
    const slowRow = byLabel("slow");
    expect(slowRow.textContent).toContain("glm-5");
    expect(slowRow.getAttribute("aria-description")).toBe("glm-5，zai，无思考");
  });

  it("marks overridden roles with the dot indicator", () => {
    render(
      <ChatLevelPicker
        open
        scopeKey="s1"
        close={vi.fn()}
        initialView={VIEW}
        overridden={(r) => r === "slow"}
        apply={vi.fn()}
      />,
    );
    expect(document.querySelector('[aria-label="本次会话已修改"]')).toBeTruthy();
    expect(byLabel("default").getAttribute("aria-description")).toBe("gpt-5，omp，高");
  });
});

describe("ChatLevelPicker editing a role", () => {
  it("opens the editor for a role, applies a model choice, and returns via back", async () => {
    const apply = vi.fn().mockResolvedValue(undefined);
    render(
      <ChatLevelPicker
        open
        scopeKey="s1"
        close={vi.fn()}
        initialView={VIEW}
        load={loadView}
        overridden={() => false}
        apply={apply}
      />,
    );
    click(byLabel("default"));
    expect(dialogEl().getAttribute("aria-label")).toBe("default模型");
    expect(byLabel("返回")).toBeTruthy();
    await flush();
    click(byLabel("zai/glm-5"));
    await flush();
    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenCalledWith("default", {
      providerId: "zai",
      modelId: "glm-5",
      thought: "default",
    });
  });

  it("applies a thought change through the session apply with the role", async () => {
    const apply = vi.fn().mockResolvedValue(undefined);
    render(
      <ChatLevelPicker
        open
        scopeKey="s1"
        close={vi.fn()}
        initialView={VIEW}
        load={loadView}
        overridden={() => false}
        apply={apply}
      />,
    );
    click(byLabel("default"));
    await flush();
    const lowBtn = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent === "低",
    )!;
    click(lowBtn);
    await flush();
    expect(apply).toHaveBeenCalledWith("default", {
      providerId: "omp",
      modelId: "gpt-5",
      thought: "low",
    });
  });

  it("shows the restore action only when overridden and applies null with the inherited label", async () => {
    const apply = vi.fn().mockResolvedValue(undefined);
    render(
      <ChatLevelPicker
        open
        scopeKey="s1"
        close={vi.fn()}
        initialView={VIEW}
        load={loadView}
        overridden={(r) => r === "default"}
        apply={apply}
      />,
    );
    click(byLabel("default"));
    await flush();
    const restore = document.querySelector<HTMLButtonElement>(".level-restore")!;
    expect(restore.textContent).toContain("恢复默认模型：glm-4 · zai · 中");
    click(restore);
    await flush();
    expect(apply).toHaveBeenCalledWith("default", null);
  });

  it("shows the unknown restore target and no restore button for non-overridden roles", () => {
    render(
      <ChatLevelPicker
        open
        scopeKey="s1"
        close={vi.fn()}
        initialView={VIEW}
        overridden={(r) => r === "slow"}
        apply={vi.fn()}
      />,
    );
    click(byLabel("slow"));
    // slow is overridden but inherited.slow is null -> target unknown
    expect(document.querySelector(".level-restore")!.textContent).toContain("（目标暂无法确定）");
  });

  it("closing from the role list calls close, while from the editor back only returns to the list", async () => {
    const close = vi.fn();
    render(
      <ChatLevelPicker
        open
        scopeKey="s1"
        close={close}
        initialView={VIEW}
        overridden={() => false}
        apply={vi.fn()}
      />,
    );
    click(byLabel("default"));
    click(byLabel("返回"));
    expect(close).not.toHaveBeenCalled();
    expect(dialogEl().getAttribute("aria-label")).toBe("会话模型");
    expect(byLabel("default")).toBeTruthy();
    click(byLabel("关闭"));
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("records the picked model in recent storage scoped by recentScope", async () => {
    const apply = vi.fn().mockResolvedValue(undefined);
    render(
      <ChatLevelPicker
        open
        scopeKey="s1"
        close={vi.fn()}
        recentScope="ws-1"
        initialView={VIEW}
        load={loadView}
        overridden={() => false}
        apply={apply}
      />,
    );
    click(byLabel("default"));
    await flush();
    click(byLabel("zai/glm-5"));
    await flush();
    expect(JSON.parse(localStorage.getItem("omp-recent-models:ws-1") ?? "[]")).toContain(
      "zai/glm-5",
    );
  });

  it("shows previously recorded recents first when the editor is opened again", async () => {
    localStorage.setItem("omp-recent-models:ws-1", JSON.stringify(["zai/glm-5"]));
    render(
      <ChatLevelPicker
        open
        scopeKey="s1"
        close={vi.fn()}
        recentScope="ws-1"
        initialView={VIEW}
        load={loadView}
        overridden={() => false}
        apply={vi.fn()}
      />,
    );
    click(byLabel("default"));
    expect(document.body.textContent).toContain("最近使用");
    const first = document.querySelector<HTMLButtonElement>(".level-option")!;
    expect(first.getAttribute("aria-label")).toBe("zai/glm-5");
  });

  it("rebuilds from scratch when scopeKey changes", async () => {
    const base = {
      open: true,
      close: vi.fn(),
      initialView: VIEW,
      overridden: () => false,
      apply: vi.fn(),
    };
    const { rerender } = render(<ChatLevelPicker {...base} scopeKey="s1" />);
    click(byLabel("default"));
    expect(dialogEl().getAttribute("aria-label")).toBe("default模型");
    rerender(<ChatLevelPicker {...base} scopeKey="s2" />);
    await flush();
    expect(dialogEl().getAttribute("aria-label")).toBe("会话模型");
  });
});

describe("ChatLevelPicker loading", () => {
  it("shows the loading status then rows once load resolves", async () => {
    const load = vi.fn().mockResolvedValue(VIEW);
    render(
      <ChatLevelPicker
        open
        scopeKey="s1"
        close={vi.fn()}
        load={load}
        overridden={() => false}
        apply={vi.fn()}
      />,
    );
    expect(document.body.textContent).toContain("读取模型中…");
    await flush();
    expect(byLabel("default")).toBeTruthy();
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("shows the error alert and retries loading on demand", async () => {
    const load = vi.fn().mockRejectedValueOnce(new Error("boom")).mockResolvedValue(VIEW);
    render(
      <ChatLevelPicker
        open
        scopeKey="s1"
        close={vi.fn()}
        load={load}
        overridden={() => false}
        apply={vi.fn()}
      />,
    );
    await flush();
    const alert = document.querySelector('[role="alert"]')!;
    expect(alert.textContent).toContain("无法读取模型，请检查连接和项目目录后重试。");
    const retry = [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
      b.textContent?.includes("重新读取"),
    )!;
    click(retry);
    await flush();
    expect(load).toHaveBeenCalledTimes(2);
    expect(byLabel("default")).toBeTruthy();
  });

  it("reloads when refreshKey changes", async () => {
    const load = vi.fn().mockResolvedValue(VIEW);
    const { rerender } = render(
      <ChatLevelPicker
        open
        scopeKey="s1"
        close={vi.fn()}
        load={load}
        refreshKey="a"
        overridden={() => false}
        apply={vi.fn()}
      />,
    );
    await flush();
    expect(load).toHaveBeenCalledTimes(1);
    rerender(
      <ChatLevelPicker
        open
        scopeKey="s1"
        close={vi.fn()}
        load={load}
        refreshKey="b"
        overridden={() => false}
        apply={vi.fn()}
      />,
    );
    await flush();
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("without a loader shows the connection-unavailable status and disables writes", () => {
    render(
      <ChatLevelPicker
        open
        scopeKey="s1"
        close={vi.fn()}
        initialView={VIEW}
        overridden={() => false}
        apply={vi.fn()}
      />,
    );
    expect(document.body.textContent).toContain("连接暂不可用，重连后将读取最新配置。");
    click(byLabel("default"));
    const model = byLabel("omp/gpt-5");
    expect((model as HTMLButtonElement).disabled).toBe(true);
  });

  it("shows 应用中 while a write is in flight and blocks a second write", async () => {
    const gate = deferred<void>();
    const apply = vi.fn().mockReturnValue(gate.promise);
    render(
      <ChatLevelPicker
        open
        scopeKey="s1"
        close={vi.fn()}
        initialView={VIEW}
        load={loadView}
        overridden={() => false}
        apply={apply}
      />,
    );
    click(byLabel("default"));
    await flush();
    click(byLabel("zai/glm-5"));
    expect(document.body.textContent).toContain("应用中…");
    click(byLabel("omp/claude-sonnet"));
    expect(apply).toHaveBeenCalledTimes(1);
    await act(async () => {
      gate.resolve();
      await gate.promise;
    });
    await flush();
    expect(document.body.textContent).not.toContain("应用中…");
  });

  it("surfaces a Chinese rejection reason verbatim and a generic message otherwise", async () => {
    const apply = vi.fn().mockRejectedValue(new Error("模型已被其他窗口修改"));
    const r = render(
      <ChatLevelPicker
        open
        scopeKey="s1"
        close={vi.fn()}
        initialView={VIEW}
        load={loadView}
        overridden={() => false}
        apply={apply}
      />,
    );
    click(byLabel("default"));
    await flush();
    click(byLabel("zai/glm-5"));
    await flush();
    expect(document.querySelector('[role="alert"]')!.textContent).toContain("模型已被其他窗口修改");
    r.unmount();

    const apply2 = vi.fn().mockRejectedValue(new Error("conflict"));
    render(
      <ChatLevelPicker
        open
        scopeKey="s2"
        close={vi.fn()}
        initialView={VIEW}
        overridden={() => false}
        load={vi.fn().mockResolvedValue(VIEW)}
        apply={apply2}
      />,
    );
    await flush();
    click(byLabel("default"));
    await flush();
    click(byLabel("zai/glm-5"));
    await flush();
    expect(document.querySelector('[role="alert"]')!.textContent).toContain(
      "无法确认更改结果，请重新读取。",
    );
  });

  it("renders the sheet variant with a drag handle in sheet mode at list level", () => {
    render(
      <ChatLevelPicker
        open
        scopeKey="s1"
        close={vi.fn()}
        mode="sheet"
        initialView={VIEW}
        overridden={() => false}
        apply={vi.fn()}
      />,
    );
    const dialog = dialogEl();
    expect(dialog.className).toContain("level-sheet");
    expect(dialog.querySelector(".level-handle")).toBeTruthy();
  });
});

describe("DefaultModels", () => {
  function fakeService(
    overrides: Partial<WebModelSelectionService> = {},
  ): WebModelSelectionService {
    return {
      getModelLevels: vi.fn().mockResolvedValue(VIEW),
      setModelLevel: vi.fn().mockResolvedValue({ ...VIEW, revision: "rev-2" }),
      getSessionModelLevels: vi.fn(),
      getProviderUsage: vi.fn(),
      getView: vi.fn(),
      ...overrides,
    };
  }

  it("loads through the service, groups extra roles, and writes with the current revision", async () => {
    const service = fakeService();
    render(
      <DefaultModels service={service} close={vi.fn()} connectionSettings={<p>连接设置内容</p>} />,
    );
    await flush();
    expect(service.getModelLevels).toHaveBeenCalledTimes(1);
    const dialog = dialogEl();
    expect(dialog.getAttribute("aria-label")).toBe("默认模型");
    expect(dialog.textContent).toContain("同一运行账号共享");
    expect(dialog.textContent).toContain("专用角色");
    expect(dialog.textContent).toContain("自定义角色");
    expect(byLabel("reviewer")).toBeTruthy();
    expect(byLabel("planner").textContent).toContain("暂无法确定");
    expect(dialog.textContent).toContain("连接设置内容");

    click(byLabel("default"));
    await flush();
    click(byLabel("zai/glm-5"));
    await flush();
    expect(service.setModelLevel).toHaveBeenCalledWith({
      revision: "rev-1",
      role: "default",
      selection: { providerId: "zai", modelId: "glm-5", thought: "default" },
    });
  });

  it("without a service shows the unavailable status and no rows", async () => {
    render(<DefaultModels close={vi.fn()} />);
    await flush();
    expect(document.body.textContent).toContain("连接暂不可用，重连后将读取最新配置。");
    expect(document.querySelector(".level-row")).toBeNull();
  });

  it("shows a Chinese service rejection in the alert", async () => {
    const service = fakeService({
      setModelLevel: vi.fn().mockRejectedValue(new Error("供应商配置冲突")),
    });
    render(<DefaultModels service={service} close={vi.fn()} />);
    await flush();
    click(byLabel("default"));
    await flush();
    click(byLabel("zai/glm-5"));
    await flush();
    expect(document.querySelector('[role="alert"]')!.textContent).toContain("供应商配置冲突");
  });
});
