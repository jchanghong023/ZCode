// @vitest-environment jsdom
import type { ReactNode } from "react";
import type { EdgeChange } from "@xyflow/react";
import { afterEach, describe, expect, it, vi } from "bun:test";
import { render } from "../support/render.js";
import { AIReqSrDependencyGraph } from "../../../packages/ui/src/aireq/documents/AIReqSrDependencyGraph.js";
import {
  Providers,
  click,
  flush,
  initEmployee,
  makeMaterial,
  makeSource,
  polyfillDom,
} from "./helpers.js";

polyfillDom();
initEmployee();

interface CapturedCanvas {
  nodes: { id: string; position: { x: number; y: number }; ariaLabel?: string }[];
  edges: { id: string; source: string; target: string; ariaLabel?: string; selected?: boolean }[];
}

const canvasBox = vi.hoisted(() => ({ current: null as CapturedCanvas | null }));

interface CanvasProps extends CapturedCanvas {
  children?: ReactNode;
  onEdgesChange?: (changes: EdgeChange[]) => void;
  onPaneClick?: () => void;
}

// jsdom does not measure React Flow nodes. Hand selection events to the real
// graph owner while rendering its relationship panel unchanged.
vi.mock("../../../packages/ui/src/components/ai-elements/canvas.js", () => ({
  Canvas({ nodes, edges, onPaneClick, onEdgesChange, children }: CanvasProps) {
    canvasBox.current = { nodes, edges };
    return (
      <>
        {edges.map((edge) => (
          <button
            key={edge.id}
            type="button"
            data-edge-button={edge.id}
            onClick={() => onEdgesChange?.([{ type: "select", id: edge.id, selected: true }])}
          >
            {edge.ariaLabel}
          </button>
        ))}
        <button type="button" data-pane-click="" onClick={onPaneClick}>
          清除选择
        </button>
        <button
          type="button"
          data-edge-deselect=""
          onClick={() => {
            const selected = edges.find((edge) => edge.selected);
            if (selected) onEdgesChange?.([{ type: "select", id: selected.id, selected: false }]);
          }}
        >
          取消所选边
        </button>
        {children}
      </>
    );
  },
}));

vi.mock("../../../packages/ui/src/components/ai-elements/controls.js", () => ({
  Controls: () => null,
}));

vi.mock("@xyflow/react", () => ({
  MarkerType: { ArrowClosed: "arrowclosed" },
  Position: { Bottom: "bottom", Top: "top" },
  Panel: ({ children }: { children?: ReactNode }) => <div data-testid="flow-panel">{children}</div>,
}));

afterEach(() => {
  vi.restoreAllMocks();
  canvasBox.current = null;
});

const DEP_PATH = "docs/areq/IR001/sr-dependencies.json";
const ROWS = [
  { id: "SR-001", title: "导出" },
  { id: "SR-002", title: "筛选" },
  { id: "SR-003", title: "汇总" },
];

function dependencyMaterial(content: string, sha = "sha-dep") {
  return makeMaterial({ path: DEP_PATH, sha256: sha, kind: "ir", content });
}

function setup(
  material = dependencyMaterial('{"SR-001":[],"SR-002":["SR-001"],"SR-003":["SR-002"]}'),
  rows = ROWS,
) {
  const source = makeSource();
  const tree = (mat = material) => (
    <Providers source={source}>
      <AIReqSrDependencyGraph material={mat} rows={rows} />
    </Providers>
  );
  const view = render(tree());
  return { ...view, tree };
}

describe("AIReqSrDependencyGraph", () => {
  it("lays nodes out by dependency depth and draws prerequisite-to-dependent edges", async () => {
    setup();
    await flush(2);
    expect(document.querySelector("[data-testid='sr-dependency-graph']")).not.toBeNull();
    expect(document.body.textContent).toContain("箭头从前置 SR 指向依赖它的 SR");
    const nodes = canvasBox.current?.nodes ?? [];
    expect(nodes.map((n) => n.id)).toEqual(["SR-001", "SR-002", "SR-003"]);
    expect(nodes[0]?.position.y).toBe(0);
    expect(nodes[1]?.position.y).toBe(180);
    expect(nodes[2]?.position.y).toBe(360);
    expect(nodes[1]?.ariaLabel).toContain("筛选");
    const edges = canvasBox.current?.edges ?? [];
    expect(edges.map((e) => [e.source, e.target])).toEqual([
      ["SR-001", "SR-002"],
      ["SR-002", "SR-003"],
    ]);
    expect(edges[0]?.ariaLabel).toBe("SR-002 依赖 SR-001");
  });

  it("selecting an edge shows the dependency panel; pane click and deselect clear it", async () => {
    setup();
    await flush(2);
    const firstEdgeButton = document.querySelector<HTMLButtonElement>("[data-edge-button]");
    expect(firstEdgeButton).toBeTruthy();
    await click(firstEdgeButton as HTMLButtonElement);
    await flush(2);
    expect(document.querySelector("[data-testid='flow-panel']")?.textContent).toContain("SR-002");
    expect(document.querySelector("[data-testid='flow-panel']")?.textContent).toContain("SR-001");
    expect(canvasBox.current?.edges[0]?.selected).toBe(true);

    await click(document.querySelector("[data-pane-click='']") as HTMLButtonElement);
    await flush(2);
    expect(document.querySelector("[data-testid='flow-panel']")).toBeNull();

    await click(firstEdgeButton as HTMLButtonElement);
    await flush(2);
    expect(document.querySelector("[data-testid='flow-panel']")).not.toBeNull();
    await click(document.querySelector("[data-edge-deselect='']") as HTMLButtonElement);
    await flush(2);
    expect(document.querySelector("[data-testid='flow-panel']")).toBeNull();
  });

  it("changing the material scope clears the previous edge selection", async () => {
    const { rerender, tree } = setup();
    await flush(2);
    await click(document.querySelector("[data-edge-button]") as HTMLButtonElement);
    await flush(2);
    expect(document.querySelector("[data-testid='flow-panel']")).not.toBeNull();

    rerender(
      tree(
        dependencyMaterial('{"SR-001":[],"SR-002":["SR-001"],"SR-003":["SR-002"]}', "sha-dep-2"),
      ),
    );
    await flush(2);
    expect(document.querySelector("[data-testid='flow-panel']")).toBeNull();
  });

  it("renders the raw file with the specific issue for invalid dependency documents", async () => {
    setup(dependencyMaterial('{"SR-001":["SR-002"],"SR-002":["SR-001"],"SR-003":[]}'));
    await flush(2);
    const alert = document.querySelector("[role='alert']");
    expect(alert?.textContent).toContain("循环");
    expect(document.querySelector("pre")?.textContent).toContain("SR-001");
    expect(document.querySelector("[data-testid='sr-dependency-graph']")).toBeNull();
  });

  it("invalid JSON falls back to the raw source instead of a blank graph", async () => {
    setup(dependencyMaterial("not json"));
    await flush(2);
    expect(document.querySelector("[role='alert']")?.textContent).toContain("不是有效 JSON");
    expect(document.body.textContent).toContain("not json");
  });

  it("a row without a title blocks the graph with an explanatory issue", async () => {
    setup(dependencyMaterial('{"SR-001":[]}'), [{ id: "SR-001", title: "" }]);
    await flush(2);
    expect(document.querySelector("[role='alert']")?.textContent).toContain("缺少节点名称");
  });

  it("no SR rows renders the empty note instead of an empty canvas", async () => {
    setup(dependencyMaterial("{}"), []);
    await flush(2);
    expect(document.body.textContent).toContain("此材料未记录 SR。");
    expect(document.querySelector("[data-testid='sr-dependency-graph']")).toBeNull();
  });

  it("independent SRs still render and say they can be scheduled independently", async () => {
    setup(dependencyMaterial('{"SR-001":[],"SR-002":[],"SR-003":[]}'));
    await flush(2);
    expect(document.body.textContent).toContain("各 SR 无前置依赖，可独立安排。");
    expect(canvasBox.current?.nodes).toHaveLength(3);
    expect(canvasBox.current?.edges).toHaveLength(0);
  });
});
