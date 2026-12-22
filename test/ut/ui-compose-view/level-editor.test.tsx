// @vitest-environment jsdom
import { act } from "react";
import { describe, expect, it, vi, beforeEach } from "bun:test";
import type { ModelLevelChoice, ModelLevelsView } from "../../../packages/services/src/index.js";
import { LevelEditor } from "../../../packages/ui/src/v4/LevelEditor.js";
import { render } from "../support/render.js";

type Model = ModelLevelsView["models"][number];

const MODELS: Model[] = [
  {
    roles: ["default"],
    providerId: "omp",
    modelId: "gpt-5",
    thoughts: ["default", "low", "high"],
    defaultThought: "default",
  },
  {
    roles: ["default"],
    providerId: "omp",
    modelId: "claude-sonnet",
    thoughts: ["default"],
    defaultThought: "default",
  },
  {
    roles: ["default"],
    providerId: "zai",
    modelId: "glm-5",
    thoughts: ["default", "medium"],
    defaultThought: "default",
  },
  {
    roles: ["default"],
    providerId: "zai",
    modelId: "glm-4",
    thoughts: [],
    defaultThought: "default",
  },
];

function buttonByLabel(container: HTMLElement, label: string): HTMLButtonElement {
  const btn = container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  if (!btn) throw new Error(`button aria-label=${label} not found`);
  return btn;
}
function click(el: HTMLElement) {
  act(() => {
    el.click();
  });
}
function typeSearch(container: HTMLElement, value: string) {
  const input = container.querySelector<HTMLInputElement>('input[type="search"]');
  if (!input) throw new Error("search input not found");
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
function visibleModelIds(container: HTMLElement): string[] {
  return [...container.querySelectorAll<HTMLButtonElement>(".level-option")].map(
    (b) => b.getAttribute("aria-label")!,
  );
}

beforeEach(() => {
  HTMLElement.prototype.scrollIntoView = vi.fn();
  (HTMLElement.prototype as unknown as { scrollTo: unknown }).scrollTo = vi.fn();
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({ matches: false })),
  );
});

describe("LevelEditor model list", () => {
  it("shows all models with provider tabs and marks the active one pressed", () => {
    const value: ModelLevelChoice = { providerId: "omp", modelId: "gpt-5", thought: "low" };
    const { container } = render(
      <LevelEditor models={MODELS} value={value} recent={[]} disabled={false} apply={vi.fn()} />,
    );
    expect(visibleModelIds(container)).toEqual([
      "omp/gpt-5",
      "omp/claude-sonnet",
      "zai/glm-5",
      "zai/glm-4",
    ]);
    expect(container.textContent).toContain("可用模型 · 4");
    const active = buttonByLabel(container, "omp/gpt-5");
    expect(active.getAttribute("aria-pressed")).toBe("true");
    expect(buttonByLabel(container, "zai/glm-5").getAttribute("aria-pressed")).toBe("false");
    // provider tabs: 全部 + omp + zai
    expect(buttonByLabel(container, "全部供应商").textContent).toContain("全部");
    expect(buttonByLabel(container, "供应商 omp").getAttribute("aria-pressed")).toBe("false");
  });

  it("puts pinned recent models first under 最近使用 and excludes them from 更多模型", () => {
    const { container } = render(
      <LevelEditor
        models={MODELS}
        value={null}
        recent={["zai/glm-5", "omp/gpt-5", "missing/x"]}
        disabled={false}
        apply={vi.fn()}
      />,
    );
    expect(container.textContent).toContain("最近使用");
    expect(container.textContent).toContain("更多模型 · 2");
    expect(visibleModelIds(container)).toEqual([
      "zai/glm-5",
      "omp/gpt-5",
      "omp/claude-sonnet",
      "zai/glm-4",
    ]);
    expect(container.textContent).toContain("未选择");
  });

  it("keeps the recent order pinned at mount even when the recent prop changes", () => {
    const apply = vi.fn();
    const { container, rerender } = render(
      <LevelEditor
        models={MODELS}
        value={null}
        recent={["zai/glm-4"]}
        disabled={false}
        apply={apply}
      />,
    );
    expect(visibleModelIds(container)[0]).toBe("zai/glm-4");
    rerender(
      <LevelEditor
        models={MODELS}
        value={{ providerId: "omp", modelId: "gpt-5", thought: "default" }}
        recent={["zai/glm-5"]}
        disabled={false}
        apply={apply}
      />,
    );
    // pinned snapshot: glm-4 still first, glm-5 stays in the rest group
    expect(visibleModelIds(container)[0]).toBe("zai/glm-4");
    expect(container.textContent).toContain("更多模型 · 3");
  });

  it("applies a newly picked model with the default thought, and ignores re-picking the active model", async () => {
    const apply = vi.fn().mockResolvedValue(undefined);
    const value: ModelLevelChoice = { providerId: "omp", modelId: "gpt-5", thought: "high" };
    const { container } = render(
      <LevelEditor models={MODELS} value={value} recent={[]} disabled={false} apply={apply} />,
    );
    click(buttonByLabel(container, "omp/gpt-5"));
    expect(apply).not.toHaveBeenCalled();
    click(buttonByLabel(container, "zai/glm-5"));
    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenCalledWith({ providerId: "zai", modelId: "glm-5", thought: "default" });
  });

  it("does not apply anything while disabled", () => {
    const apply = vi.fn();
    const { container } = render(
      <LevelEditor models={MODELS} value={null} recent={[]} disabled apply={apply} />,
    );
    const btn = buttonByLabel(container, "zai/glm-5");
    expect(btn.disabled).toBe(true);
    click(btn);
    expect(apply).not.toHaveBeenCalled();
  });

  it("shows the empty-models guidance when there are no models at all", () => {
    const { container } = render(
      <LevelEditor models={[]} value={null} recent={[]} disabled={false} apply={vi.fn()} />,
    );
    expect(container.textContent).toContain("暂无可用模型，请在电脑上检查 OMP 供应商配置。");
    expect(container.textContent).not.toContain("可用模型 ·");
  });
});

describe("LevelEditor search and provider filtering", () => {
  it("filters by every whitespace token across provider/model, case-insensitively", () => {
    const { container } = render(
      <LevelEditor models={MODELS} value={null} recent={[]} disabled={false} apply={vi.fn()} />,
    );
    typeSearch(container, "OMP GPT");
    expect(visibleModelIds(container)).toEqual(["omp/gpt-5"]);
    typeSearch(container, "glm");
    expect(visibleModelIds(container)).toEqual(["zai/glm-5", "zai/glm-4"]);
    typeSearch(container, "zai 4");
    expect(visibleModelIds(container)).toEqual(["zai/glm-4"]);
  });

  it("shows the no-match guidance and clearing the search restores the list", () => {
    const { container } = render(
      <LevelEditor models={MODELS} value={null} recent={[]} disabled={false} apply={vi.fn()} />,
    );
    typeSearch(container, "nonexistent");
    expect(visibleModelIds(container)).toEqual([]);
    expect(container.textContent).toContain("没有匹配的模型，试试其他名称或供应商。");
    const clear = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.getAttribute("aria-label") === "清空搜索",
    )!;
    expect(clear).toBeTruthy();
    click(clear);
    expect(visibleModelIds(container)).toHaveLength(4);
    expect(
      [...container.querySelectorAll("button")].some(
        (b) => b.getAttribute("aria-label") === "清空搜索",
      ),
    ).toBe(false);
  });

  it("filters by provider tab and combines with the search text", () => {
    const { container } = render(
      <LevelEditor models={MODELS} value={null} recent={[]} disabled={false} apply={vi.fn()} />,
    );
    click(buttonByLabel(container, "供应商 zai"));
    expect(buttonByLabel(container, "供应商 zai").getAttribute("aria-pressed")).toBe("true");
    expect(visibleModelIds(container)).toEqual(["zai/glm-5", "zai/glm-4"]);
    typeSearch(container, "gpt");
    expect(visibleModelIds(container)).toEqual([]);
    click(buttonByLabel(container, "全部供应商"));
    expect(visibleModelIds(container)).toEqual(["omp/gpt-5"]);
  });

  it("paginates the rest group in chunks of 50", () => {
    const many: Model[] = Array.from({ length: 60 }, (_, i) => ({
      roles: ["default"],
      providerId: "p",
      modelId: `m-${i}`,
      thoughts: [],
      defaultThought: "default",
    }));
    const { container } = render(
      <LevelEditor models={many} value={null} recent={[]} disabled={false} apply={vi.fn()} />,
    );
    expect(visibleModelIds(container)).toHaveLength(50);
    expect(container.textContent).toContain("可用模型 · 60");
    const more = [...container.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
      b.textContent?.includes("显示更多模型"),
    )!;
    click(more);
    expect(visibleModelIds(container)).toHaveLength(60);
    expect(
      [...container.querySelectorAll("button")].some((b) =>
        b.textContent?.includes("显示更多模型"),
      ),
    ).toBe(false);
  });
});

describe("LevelEditor thought selection", () => {
  function thoughtButton(container: HTMLElement, label: string): HTMLButtonElement {
    const group = container.querySelector('[aria-label="思考强度"]')!;
    const btn = [...group.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent === label,
    );
    if (!btn) throw new Error(`thought button ${label} not found`);
    return btn;
  }

  it("renders the default slot plus each non-default thought and applies the picked thought", () => {
    const apply = vi.fn().mockResolvedValue(undefined);
    const value: ModelLevelChoice = { providerId: "omp", modelId: "gpt-5", thought: "low" };
    const { container } = render(
      <LevelEditor models={MODELS} value={value} recent={[]} disabled={false} apply={apply} />,
    );
    expect(container.textContent).toContain("思考强度");
    // thoughtIsDefault is undefined here, so the default slot renders no aria-pressed at all
    expect(thoughtButton(container, "默认思考档位").getAttribute("aria-pressed")).toBeNull();
    expect(thoughtButton(container, "低").getAttribute("aria-pressed")).toBe("true");
    expect(thoughtButton(container, "高").textContent).toBe("高");

    click(thoughtButton(container, "低")); // already active: no-op
    expect(apply).not.toHaveBeenCalled();
    click(thoughtButton(container, "高"));
    expect(apply).toHaveBeenCalledWith({ providerId: "omp", modelId: "gpt-5", thought: "high" });
    click(thoughtButton(container, "默认思考档位"));
    expect(apply).toHaveBeenCalledWith({ providerId: "omp", modelId: "gpt-5", thought: "default" });
  });

  it("treats thoughtIsDefault as the active default slot", () => {
    const apply = vi.fn().mockResolvedValue(undefined);
    const value: ModelLevelChoice = { providerId: "omp", modelId: "gpt-5", thought: "low" };
    const { container } = render(
      <LevelEditor
        models={MODELS}
        value={value}
        recent={[]}
        disabled={false}
        thoughtIsDefault
        apply={apply}
      />,
    );
    expect(thoughtButton(container, "默认思考档位").getAttribute("aria-pressed")).toBe("true");
    expect(thoughtButton(container, "低").getAttribute("aria-pressed")).toBe("false");
    click(thoughtButton(container, "默认思考档位"));
    expect(apply).not.toHaveBeenCalled();
    // picking a concrete thought while default is active still applies
    click(thoughtButton(container, "低"));
    expect(apply).toHaveBeenCalledWith({ providerId: "omp", modelId: "gpt-5", thought: "low" });
  });

  it("shows 当前模型 · 无思考 for a model without thoughts and hides the thought group", () => {
    const value: ModelLevelChoice = {
      providerId: "omp",
      modelId: "claude-sonnet",
      thought: "default",
    };
    const { container } = render(
      <LevelEditor models={MODELS} value={value} recent={[]} disabled={false} apply={vi.fn()} />,
    );
    expect(container.querySelector(".level-active")!.textContent).toContain("当前模型");
    expect(container.querySelector(".level-active")!.textContent).toContain(
      "claude-sonnet · 无思考",
    );
    expect(container.querySelector('[aria-label="思考强度"]')).toBeNull();
  });

  it("labels an unknown thought id with itself and still applies it", () => {
    const apply = vi.fn().mockResolvedValue(undefined);
    const models: Model[] = [
      {
        roles: ["default"],
        providerId: "omp",
        modelId: "odd-1",
        thoughts: ["default", "turbo"],
        defaultThought: "default",
      },
    ];
    const value: ModelLevelChoice = { providerId: "omp", modelId: "odd-1", thought: "default" };
    const { container } = render(
      <LevelEditor models={models} value={value} recent={[]} disabled={false} apply={apply} />,
    );
    // "default" is the default slot here (thoughtIsDefault undefined + thought default);
    // the unknown id renders verbatim instead of a translated label.
    const turbo = thoughtButton(container, "turbo");
    expect(turbo.getAttribute("aria-pressed")).toBe("false");
    click(turbo);
    expect(apply).toHaveBeenCalledWith({ providerId: "omp", modelId: "odd-1", thought: "turbo" });
  });

  it("shows no thought group when no model is selected", () => {
    const { container } = render(
      <LevelEditor models={MODELS} value={null} recent={[]} disabled={false} apply={vi.fn()} />,
    );
    expect(container.querySelector(".level-active")!.textContent).toContain("未选择");
    expect(container.querySelector('[aria-label="思考强度"]')).toBeNull();
  });
});

describe("LevelEditor restore", () => {
  it("hides the restore button when restore is undefined", () => {
    const { container } = render(
      <LevelEditor models={MODELS} value={null} recent={[]} disabled={false} apply={vi.fn()} />,
    );
    expect(container.querySelector(".level-restore")).toBeNull();
  });

  it("shows the restore target and applies null when clicked", () => {
    const apply = vi.fn().mockResolvedValue(undefined);
    const value: ModelLevelChoice = { providerId: "zai", modelId: "glm-5", thought: "medium" };
    const restore: ModelLevelChoice = { providerId: "omp", modelId: "gpt-5", thought: "high" };
    const { container } = render(
      <LevelEditor
        models={MODELS}
        value={value}
        recent={[]}
        disabled={false}
        restore={restore}
        apply={apply}
      />,
    );
    const btn = container.querySelector<HTMLButtonElement>(".level-restore")!;
    expect(btn.textContent).toContain("恢复默认模型：gpt-5 · omp · 高");
    click(btn);
    expect(apply).toHaveBeenCalledWith(null);
  });

  it("shows the unknown-target label when restore target is null", () => {
    const { container } = render(
      <LevelEditor
        models={MODELS}
        value={null}
        recent={[]}
        disabled={false}
        restore={null}
        apply={vi.fn()}
      />,
    );
    expect(container.querySelector(".level-restore")!.textContent).toContain(
      "恢复默认模型（目标暂无法确定）",
    );
  });
});

describe("LevelEditor provider swipe", () => {
  function touch(el: Element, type: string, points: { clientX: number; clientY: number }[]) {
    const ev = new Event(type, { bubbles: true, cancelable: true });
    // A real touchend reports touches.length === 0 with the lifted finger in changedTouches.
    Object.defineProperty(ev, "touches", { value: type === "touchend" ? [] : points });
    Object.defineProperty(ev, "changedTouches", { value: points });
    act(() => {
      el.dispatchEvent(ev);
    });
  }
  function results(container: HTMLElement) {
    return container.querySelector(".level-results")!;
  }

  it("swiping left advances to the next provider and right goes back", () => {
    const { container } = render(
      <LevelEditor models={MODELS} value={null} recent={[]} disabled={false} apply={vi.fn()} />,
    );
    const list = results(container);
    touch(list, "touchstart", [{ clientX: 200, clientY: 100 }]);
    touch(list, "touchend", [{ clientX: 100, clientY: 100 }]);
    expect(buttonByLabel(container, "供应商 omp").getAttribute("aria-pressed")).toBe("true");
    expect(visibleModelIds(container)).toEqual(["omp/gpt-5", "omp/claude-sonnet"]);

    touch(list, "touchstart", [{ clientX: 100, clientY: 100 }]);
    touch(list, "touchend", [{ clientX: 220, clientY: 100 }]);
    expect(buttonByLabel(container, "全部供应商").getAttribute("aria-pressed")).toBe("true");
    expect(visibleModelIds(container)).toHaveLength(4);
  });

  it("ignores short swipes, vertical-dominant swipes, multi-touch and swipes past the ends", () => {
    const { container } = render(
      <LevelEditor models={MODELS} value={null} recent={[]} disabled={false} apply={vi.fn()} />,
    );
    const list = results(container);
    // too short
    touch(list, "touchstart", [{ clientX: 200, clientY: 100 }]);
    touch(list, "touchend", [{ clientX: 170, clientY: 100 }]);
    expect(buttonByLabel(container, "全部供应商").getAttribute("aria-pressed")).toBe("true");
    // vertical dominant: dx=60 but dy=60 -> needs >= 90
    touch(list, "touchstart", [{ clientX: 200, clientY: 100 }]);
    touch(list, "touchend", [{ clientX: 140, clientY: 160 }]);
    expect(buttonByLabel(container, "全部供应商").getAttribute("aria-pressed")).toBe("true");
    // multi-touch start invalidates the swipe
    touch(list, "touchstart", [
      { clientX: 200, clientY: 100 },
      { clientX: 210, clientY: 100 },
    ]);
    touch(list, "touchend", [{ clientX: 80, clientY: 100 }]);
    expect(buttonByLabel(container, "全部供应商").getAttribute("aria-pressed")).toBe("true");
    // right swipe at first tab: no previous provider
    touch(list, "touchstart", [{ clientX: 100, clientY: 100 }]);
    touch(list, "touchend", [{ clientX: 300, clientY: 100 }]);
    expect(buttonByLabel(container, "全部供应商").getAttribute("aria-pressed")).toBe("true");
    // touchcancel drops the pending swipe
    touch(list, "touchstart", [{ clientX: 200, clientY: 100 }]);
    touch(list, "touchcancel", [{ clientX: 200, clientY: 100 }]);
    touch(list, "touchend", [{ clientX: 80, clientY: 100 }]);
    expect(buttonByLabel(container, "全部供应商").getAttribute("aria-pressed")).toBe("true");
  });
});
