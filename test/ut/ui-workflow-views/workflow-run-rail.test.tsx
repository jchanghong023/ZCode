// @vitest-environment jsdom
import { describe, expect, it, vi } from "bun:test";
import { WorkflowRunRail } from "../../../packages/ui/src/components/workflow-run-line/WorkflowRunRail.js";
import type { WorkflowRunRail as WorkflowRunRailModel } from "../../../packages/ui/src/lib/workflowRunLine.js";
import { render } from "../support/render.js";
import { intl } from "./fixtures.js";

const fakeIntl = {
  formatMessage: (desc: { id: string }, values?: Record<string, string>) =>
    desc.id === "taskList.workflowRun.moreStations" ? `+${values?.count ?? ""}` : desc.id,
};

function station(
  name: string,
  status: WorkflowRunRailModel["stations"][number]["status"],
  over: Partial<WorkflowRunRailModel["stations"][number]> = {},
): WorkflowRunRailModel["stations"][number] {
  return { name, status, reached: status !== "pending", ...over };
}

function rail(
  stations: WorkflowRunRailModel["stations"],
  over: Partial<WorkflowRunRailModel> = {},
): WorkflowRunRailModel {
  return { stations, hidden: 0, implicit: false, ...over };
}

function draw(model: WorkflowRunRailModel) {
  return render(intl(<WorkflowRunRail rail={model} intl={fakeIntl} />));
}

describe("WorkflowRunRail 隐式单灯", () => {
  it("implicit 时只画一枚运行灯，没有站点也没有尾计数", () => {
    const { container } = draw({ ...rail([]), implicit: true });
    const root = container.querySelector("[data-workflow-run-rail='true']")!;
    expect(root.getAttribute("data-implicit")).toBe("true");
    expect(container.querySelectorAll("[data-rail-station]")).toHaveLength(0);
    expect(container.textContent).not.toContain("+");
  });
});

describe("WorkflowRunRail 站点与轨段", () => {
  it("按状态逐站画灯：到达的站段是 strong、未到的段是 faint，首站前没有段", () => {
    const { container } = draw(
      rail([station("调研", "done"), station("开发", "running"), station("验收", "pending")]),
    );
    const lamps = [...container.querySelectorAll("[data-rail-station]")];
    expect(lamps.map((l) => l.getAttribute("data-rail-station"))).toEqual([
      "done",
      "running",
      "pending",
    ]);
    expect(lamps.map((l) => l.getAttribute("title"))).toEqual(["调研", "开发", "验收"]);
    const segments = [...container.querySelectorAll("[data-rail-segment]")];
    expect(segments.map((s) => s.getAttribute("data-rail-segment"))).toEqual(["strong", "faint"]);
    expect(container.querySelectorAll("[data-rail-twin]")).toHaveLength(0);
  });

  it("twin 站画双线段：两条 1px 线、reached 决定强弱", () => {
    const { container } = draw(
      rail([
        station("A", "running"),
        station("B", "pending", { twin: true, reached: false }),
        station("C", "done", { twin: true, reached: true }),
      ]),
    );
    const twins = [...container.querySelectorAll("[data-rail-twin='true']")];
    expect(twins).toHaveLength(2);
    expect(twins[0]?.getAttribute("data-rail-segment")).toBe("faint");
    expect(twins[1]?.getAttribute("data-rail-segment")).toBe("strong");
    for (const twin of twins) expect(twin.children).toHaveLength(2);
  });

  it("hole 站画虚线灯：waiting 与 open 的边框色不同、状态仍在属性上", () => {
    const { container } = draw(
      rail([
        station("补全甲", "running", { hole: "waiting" }),
        station("补全乙", "pending", { hole: "open" }),
        station("普通站", "done"),
      ]),
    );
    const holes = [...container.querySelectorAll("[data-rail-hole]")];
    expect(holes.map((h) => h.getAttribute("data-rail-hole"))).toEqual(["waiting", "open"]);
    expect(holes[0]?.className).toContain("border-warning");
    expect(holes[0]?.className).toContain("border-dashed");
    expect(holes[1]?.className).toContain("border-foreground-subtlest");
    expect(container.querySelectorAll("[data-rail-station]")).toHaveLength(3);
  });

  it("hidden>0 时尾巴用 intl 写 +n，hidden=0 时没有尾巴", () => {
    const withHidden = draw(rail([station("A", "done")], { hidden: 4 }));
    expect(withHidden.container.textContent).toContain("+4");
    const plain = draw(rail([station("A", "done")]));
    expect(plain.container.querySelector("[data-workflow-run-rail]")?.textContent).not.toContain(
      "+",
    );
  });

  it("状态变化时按新模型重画：pending 变 running 后前段变强", () => {
    const view = draw(rail([station("A", "done"), station("B", "pending")]));
    expect(view.container.querySelector("[data-rail-station='pending']")).not.toBeNull();
    view.rerender(
      intl(
        <WorkflowRunRail
          rail={rail([station("A", "done"), station("B", "running")])}
          intl={fakeIntl}
        />,
      ),
    );
    expect(view.container.querySelector("[data-rail-station='pending']")).toBeNull();
    expect(view.container.querySelector("[data-rail-station='running']")).not.toBeNull();
    expect(view.container.querySelector("[data-rail-segment='strong']")).not.toBeNull();
  });

  it("空 stations 且非 implicit 时画空轨道、不崩", () => {
    const onWarn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { container } = draw(rail([]));
    expect(container.querySelector("[data-workflow-run-rail='true']")).not.toBeNull();
    expect(container.querySelectorAll("[data-rail-station]")).toHaveLength(0);
    onWarn.mockRestore();
  });
});
