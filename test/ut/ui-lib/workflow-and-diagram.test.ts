import { describe, expect, it } from "bun:test";
import {
  isAmendWorkflowToolCall,
  isCreateWorkflowToolCall,
  isEscalateToolCall,
  isEvalWorkflowSnippetToolCall,
  isFillWorkflowHoleToolCall,
  isGetWorkflowRunToolCall,
  isListModelsToolCall,
  isListSavedWorkflowsToolCall,
  isListWorkflowRunsToolCall,
  isResolveWorkflowQuestionToolCall,
  isResumeWorkflowRunToolCall,
  isSaveWorkflowToolCall,
} from "../../../packages/ui/src/lib/workflowToolNames.js";
import {
  foldWorkflowRunRail,
  workflowRunParallelPhaseLabel,
  WORKFLOW_RUN_PARALLEL_SEPARATOR,
} from "../../../packages/ui/src/lib/workflowRunLine.js";
import {
  formatWorkflowAge,
  formatWorkflowDuration,
  formatWorkflowTimestamp,
  formatWorkflowTokenCount,
} from "../../../packages/ui/src/lib/workflowObservationFormat.js";
import {
  workDurationParts,
  workDurationUnitSeparator,
  formatRunningWorkDuration,
} from "../../../packages/ui/src/lib/workDuration.js";
import {
  clampDiagramScale,
  fitDiagramToViewport,
  MAX_DIAGRAM_SCALE,
  MIN_DIAGRAM_SCALE,
  panDiagram,
  zoomDiagramAtPoint,
} from "../../../packages/ui/src/lib/diagramViewport.js";
import {
  isLikelyMermaidCode,
  isMermaidLanguage,
  shouldRenderMermaidCodeBlock,
} from "../../../packages/ui/src/lib/mermaidLanguage.js";
import {
  getCurrentMermaidDocumentVisibility,
  resolveMermaidAutoRenderDecision,
} from "../../../packages/ui/src/lib/mermaidRenderBudget.js";

describe("workflow tool names by token", () => {
  const cases: Array<[string, (s: never) => boolean, string]> = [
    ["SaveWorkflow", isSaveWorkflowToolCall, "save_workflow"],
    ["ListSavedWorkflows", isListSavedWorkflowsToolCall, "list-saved-workflows"],
    ["escalate", isEscalateToolCall, "Escalate"],
    ["ResolveWorkflowQuestion", isResolveWorkflowQuestionToolCall, "resolve.workflow.question"],
    ["GetWorkflowRun", isGetWorkflowRunToolCall, "get_workflow_run"],
    ["ListWorkflowRuns", isListWorkflowRunsToolCall, "LISTWORKFLOWRUNS"],
    ["EvalWorkflowSnippet", isEvalWorkflowSnippetToolCall, "eval-workflow-snippet"],
    ["ResumeWorkflowRun", isResumeWorkflowRunToolCall, "resumeWorkflowRun"],
    ["ListModels", isListModelsToolCall, "list.models"],
    ["CreateWorkflow", isCreateWorkflowToolCall, "create-workflow"],
    ["AmendWorkflow", isAmendWorkflowToolCall, "amend_workflow"],
    ["FillWorkflowHole", isFillWorkflowHoleToolCall, "fillWorkflowHole"],
  ];
  it("matches each canonical name across toolName/kind/title/raw spellings", () => {
    for (const [canonical, fn, variant] of cases) {
      const f = fn as (s: Record<string, unknown>) => boolean;
      expect(f({ toolName: canonical }), canonical).toBe(true);
      expect(f({ toolName: variant }), variant).toBe(true);
      expect(f({ kind: canonical })).toBe(true);
      expect(f({ title: ` ${canonical} ` })).toBe(true);
      expect(f({ raw: { toolName: canonical } })).toBe(true);
      expect(f({ raw: { tool_name: variant } })).toBe(true);
      expect(f({ raw: { name: canonical } })).toBe(true);
      expect(f({ toolName: "unrelated" })).toBe(false);
      expect(f({})).toBe(false);
      expect(f({ toolName: null, raw: "not-record" })).toBe(false);
      expect(f({ toolName: `${canonical}Extra` })).toBe(false);
    }
  });
  it("does not cross-match sibling names", () => {
    expect(isSaveWorkflowToolCall({ toolName: "ListSavedWorkflows" })).toBe(false);
    expect(isListWorkflowRunsToolCall({ toolName: "GetWorkflowRun" })).toBe(false);
    expect(isCreateWorkflowToolCall({ toolName: "AmendWorkflow" })).toBe(false);
  });
});

const phase = (name: string, status: string, extra: Record<string, unknown> = {}) =>
  ({ name, status, ...extra }) as never;

describe("workflow run rail folding", () => {
  it("returns an implicit empty rail for no phases", () => {
    expect(foldWorkflowRunRail([])).toEqual({ stations: [], hidden: 0, implicit: true });
  });
  it("keeps up to six stations fully, marking reached/twin/hole", () => {
    const rail = foldWorkflowRunRail([
      phase("a", "done"),
      phase("b", "running"),
      phase("c", "pending"),
      phase("hole", "pending", { hole: "open" }),
      phase("wait", "pending", { hole: "waiting" }),
    ]);
    expect(rail.implicit).toBe(false);
    expect(rail.hidden).toBe(0);
    expect(rail.stations.map((s) => [s.name, s.reached])).toEqual([
      ["a", true],
      ["b", true],
      ["c", false],
      ["hole", false],
      ["wait", true],
    ]);
    expect(rail.stations[3]?.hole).toBe("open");
    expect(rail.stations[4]?.hole).toBe("waiting");
  });
  it("folds long rails to a 5-station window around the running station", () => {
    const phases = Array.from({ length: 10 }, (_, i) =>
      phase(`s${i}`, i === 7 ? "running" : i < 7 ? "done" : "pending"),
    );
    const rail = foldWorkflowRunRail(phases);
    expect(rail.stations).toHaveLength(5);
    expect(rail.stations.map((s) => s.name)).toEqual(["s5", "s6", "s7", "s8", "s9"]);
    expect(rail.hidden).toBe(5);
  });
  it("anchors on a waiting hole and clamps the window at the edges", () => {
    const waiting = Array.from({ length: 9 }, (_, i) =>
      phase(`s${i}`, "done", i === 1 ? { hole: "waiting" } : {}),
    );
    expect(foldWorkflowRunRail(waiting).stations.map((s) => s.name)).toEqual([
      "s0",
      "s1",
      "s2",
      "s3",
      "s4",
    ]);
    const firstRunning = Array.from({ length: 9 }, (_, i) =>
      phase(`s${i}`, i === 0 ? "running" : "pending"),
    );
    expect(foldWorkflowRunRail(firstRunning).stations.map((s) => s.name)).toEqual([
      "s0",
      "s1",
      "s2",
      "s3",
      "s4",
    ]);
    const noneReached = Array.from({ length: 9 }, (_, i) => phase(`s${i}`, "pending"));
    expect(foldWorkflowRunRail(noneReached).stations.map((s) => s.name)).toEqual([
      "s0",
      "s1",
      "s2",
      "s3",
      "s4",
    ]);
    const lastDone = Array.from({ length: 9 }, (_, i) =>
      phase(`s${i}`, i === 8 ? "done" : "pending"),
    );
    expect(foldWorkflowRunRail(lastDone).stations.map((s) => s.name)).toEqual([
      "s4",
      "s5",
      "s6",
      "s7",
      "s8",
    ]);
  });
  it("marks the second station of a parallel band as twin, also after folding", () => {
    const rail = foldWorkflowRunRail([
      phase("a", "done", { alongside: [1] }),
      phase("b", "running"),
      phase("c", "pending"),
    ]);
    expect(rail.stations[0]?.twin).toBeUndefined();
    expect(rail.stations[1]?.twin).toBe(true);
    expect(rail.stations[2]?.twin).toBeUndefined();
    const long = Array.from({ length: 8 }, (_, i) =>
      phase(`s${i}`, i === 6 ? "running" : "pending", i === 5 ? { alongside: [6] } : {}),
    );
    const folded = foldWorkflowRunRail(long);
    expect(folded.stations.map((s) => s.name)).toContain("s6");
    expect(folded.stations.find((s) => s.name === "s6")?.twin).toBe(true);
  });
  it("labels parallel running phases only when more than one runs", () => {
    expect(workflowRunParallelPhaseLabel([phase("a", "running")])).toBeUndefined();
    expect(
      workflowRunParallelPhaseLabel([phase("a", "done"), phase("b", "pending")]),
    ).toBeUndefined();
    expect(workflowRunParallelPhaseLabel([])).toBeUndefined();
    expect(
      workflowRunParallelPhaseLabel([
        phase("a", "running"),
        phase("b", "done"),
        phase("c", "running"),
      ]),
    ).toBe(`a${WORKFLOW_RUN_PARALLEL_SEPARATOR}c`);
  });
});

describe("workflow observation formatting", () => {
  it("formats token counts across magnitudes and non-finite values", () => {
    expect(formatWorkflowTokenCount(0)).toBe("0");
    expect(formatWorkflowTokenCount(999.6)).toBe("1000");
    expect(formatWorkflowTokenCount(1000)).toBe("1k");
    expect(formatWorkflowTokenCount(1500)).toBe("1.5k");
    expect(formatWorkflowTokenCount(999_999)).toBe("1000k");
    expect(formatWorkflowTokenCount(1_000_000)).toBe("1M");
    expect(formatWorkflowTokenCount(2_540_000)).toBe("2.5M");
    expect(formatWorkflowTokenCount(-1500)).toBe("-1.5k");
    expect(formatWorkflowTokenCount(Number.NaN)).toBe("NaN");
    expect(formatWorkflowTokenCount(Number.POSITIVE_INFINITY)).toBe("Infinity");
  });
  it("formats durations with at most two adjacent units", () => {
    expect(formatWorkflowDuration(0)).toBe("0s");
    expect(formatWorkflowDuration(999)).toBe("0s");
    expect(formatWorkflowDuration(40_000)).toBe("40s");
    expect(formatWorkflowDuration(310_000)).toBe("5m 10s");
    expect(formatWorkflowDuration(3_600_000)).toBe("1h 00m");
    expect(formatWorkflowDuration(8_100_000)).toBe("2h 15m");
    expect(formatWorkflowDuration(86_400_000)).toBe("1d 0h");
    expect(formatWorkflowDuration(175_000_000)).toBe("2d 0h");
    expect(formatWorkflowDuration(-5000)).toBe("0s");
    expect(formatWorkflowDuration(Number.NaN)).toBe("0s");
  });
  it("computes age from the snapshot time and omits it when unknown", () => {
    expect(formatWorkflowAge(100_000, 60_000)).toBe("40s");
    expect(formatWorkflowAge(undefined, 60_000)).toBeUndefined();
    expect(formatWorkflowAge(100_000, undefined)).toBeUndefined();
    expect(formatWorkflowAge(Number.NaN, 0)).toBeUndefined();
    expect(formatWorkflowAge(0, 100_000)).toBe("0s");
  });
  it("formats timestamps in the requested locale and passes non-finite through", () => {
    const out = formatWorkflowTimestamp(Date.UTC(2024, 0, 2, 3, 4), "en-US");
    expect(out).toContain("01/02");
    expect(formatWorkflowTimestamp(Number.NaN)).toBe("NaN");
    expect(formatWorkflowTimestamp(Date.UTC(2024, 0, 2, 3, 4), "en-US")).toBe(out);
  });
});

describe("work duration parts and running format", () => {
  const fmt = ({ id }: { id: string }) =>
    (
      ({
        "chat.history.duration.day": "d",
        "chat.history.duration.hour": "h",
        "chat.history.duration.minute": "m",
        "chat.history.duration.second": "s",
      }) as Record<string, string>
    )[id] ?? id;
  it("rounds to at least one second and keeps at most two non-zero parts", () => {
    expect(workDurationParts(0, fmt)).toEqual([{ value: 1, unit: "s" }]);
    expect(workDurationParts(400, fmt)).toEqual([{ value: 1, unit: "s" }]);
    expect(workDurationParts(42_000, fmt)).toEqual([{ value: 42, unit: "s" }]);
    expect(workDurationParts(102_000, fmt)).toEqual([
      { value: 1, unit: "m" },
      { value: 42, unit: "s" },
    ]);
    expect(workDurationParts(3_780_000, fmt)).toEqual([
      { value: 1, unit: "h" },
      { value: 3, unit: "m" },
    ]);
    expect(workDurationParts(90_061_000, fmt)).toEqual([
      { value: 1, unit: "d" },
      { value: 1, unit: "h" },
    ]);
    expect(workDurationParts(86_400_000 + 60_000, fmt)).toEqual([
      { value: 1, unit: "d" },
      { value: 1, unit: "m" },
    ]);
  });
  it("spaces zh/ru units and formats running durations with floored seconds", () => {
    expect(workDurationUnitSeparator("zh-CN")).toBe(" ");
    expect(workDurationUnitSeparator("ru-RU")).toBe(" ");
    expect(workDurationUnitSeparator("en-US")).toBe("");
    expect(workDurationUnitSeparator("zh-TW")).toBe("");
    expect(formatRunningWorkDuration(0, fmt, "en-US")).toBe("0s");
    expect(formatRunningWorkDuration(61_500, fmt, "en-US")).toBe("1m 1s");
    expect(formatRunningWorkDuration(3_661_000, fmt, "zh-CN")).toBe("1 h 1 m 1 s");
    expect(formatRunningWorkDuration(3_600_000, fmt, "en-US")).toBe("1h 0m 0s");
    expect(formatRunningWorkDuration(-1000, fmt, "en-US")).toBe("0s");
  });
});

describe("diagram viewport transforms", () => {
  it("clamps scale to [0.25, 4] and resets non-finite to 1", () => {
    expect(clampDiagramScale(0.01)).toBe(MIN_DIAGRAM_SCALE);
    expect(clampDiagramScale(99)).toBe(MAX_DIAGRAM_SCALE);
    expect(clampDiagramScale(Number.NaN)).toBe(1);
    expect(clampDiagramScale(Number.POSITIVE_INFINITY)).toBe(1);
    expect(clampDiagramScale(2)).toBe(2);
  });
  it("zooms around the pointer keeping the diagram point stable", () => {
    const t = { scale: 1, translateX: 10, translateY: 20 };
    const zoomed = zoomDiagramAtPoint(t, { x: 110, y: 120 }, 2);
    expect(zoomed).toEqual({ scale: 2, translateX: -90, translateY: -80 });
    // diagram point under pointer invariant
    expect((110 - zoomed.translateX) / zoomed.scale).toBe((110 - t.translateX) / t.scale);
    expect(zoomDiagramAtPoint(t, { x: 0, y: 0 }, 100).scale).toBe(MAX_DIAGRAM_SCALE);
    expect(
      zoomDiagramAtPoint({ scale: Number.NaN, translateX: 0, translateY: 0 }, { x: 5, y: 5 }, 1),
    ).toEqual({ scale: 1, translateX: 0, translateY: 0 });
  });
  it("pans by delta without mutating the input", () => {
    const t = { scale: 2, translateX: 1, translateY: 2 };
    expect(panDiagram(t, { x: 3, y: -1 })).toEqual({ scale: 2, translateX: 4, translateY: 1 });
    expect(t).toEqual({ scale: 2, translateX: 1, translateY: 2 });
  });
  it("fits diagrams with padding/offsets and falls back for degenerate sizes", () => {
    expect(
      fitDiagramToViewport({
        diagramWidth: 100,
        diagramHeight: 100,
        viewportWidth: 232,
        viewportHeight: 232,
      }),
    ).toEqual({ scale: 1.68, translateX: 32, translateY: 32 });
    const fit = fitDiagramToViewport({
      diagramWidth: 400,
      diagramHeight: 100,
      viewportWidth: 400,
      viewportHeight: 400,
      padding: 0,
    });
    expect(fit.scale).toBe(1);
    expect(fit.translateX).toBe(0);
    const offset = fitDiagramToViewport({
      diagramWidth: 100,
      diagramHeight: 100,
      diagramX: 50,
      diagramY: 20,
      viewportWidth: 200,
      viewportHeight: 200,
      padding: 0,
    });
    expect(offset).toEqual({ scale: 2, translateX: -100, translateY: -40 });
    expect(
      fitDiagramToViewport({
        diagramWidth: 0,
        diagramHeight: 10,
        viewportWidth: 100,
        viewportHeight: 100,
      }),
    ).toEqual({ scale: 1, translateX: 0, translateY: 0 });
    expect(
      fitDiagramToViewport({
        diagramWidth: 10,
        diagramHeight: 10,
        viewportWidth: 0,
        viewportHeight: 100,
      }).scale,
    ).toBe(1);
    // oversized padding clamps available space to 1px -> tiny scale clamped to min
    expect(
      fitDiagramToViewport({
        diagramWidth: 100,
        diagramHeight: 100,
        viewportWidth: 10,
        viewportHeight: 10,
        padding: 100,
      }).scale,
    ).toBe(MIN_DIAGRAM_SCALE);
  });
});

describe("mermaid language detection", () => {
  it("recognises mermaid/mmd case-insensitively with trimming", () => {
    expect(isMermaidLanguage("Mermaid")).toBe(true);
    expect(isMermaidLanguage(" mmd ")).toBe(true);
    expect(isMermaidLanguage("typescript")).toBe(false);
    expect(isMermaidLanguage("")).toBe(false);
  });
  it("detects diagram starts only at the first meaningful line", () => {
    expect(isLikelyMermaidCode("graph TD\n A-->B")).toBe(true);
    expect(isLikelyMermaidCode("\n\n  flowchart LR\n A-->B")).toBe(true);
    expect(isLikelyMermaidCode("sequenceDiagram\n A->>B")).toBe(true);
    expect(isLikelyMermaidCode("---\ntitle: x\n---\ngantt\n task")).toBe(true);
    expect(isLikelyMermaidCode("const x = 1")).toBe(false);
    expect(isLikelyMermaidCode("graphite is a mineral")).toBe(false);
    expect(isLikelyMermaidCode("timelineX stuff")).toBe(false);
    expect(isLikelyMermaidCode("")).toBe(false);
    expect(isLikelyMermaidCode("   \n  ")).toBe(false);
  });
  it("renders explicit mermaid always, autodetects only plain-text blocks", () => {
    expect(shouldRenderMermaidCodeBlock("mermaid", "anything")).toBe(true);
    expect(shouldRenderMermaidCodeBlock("", "graph TD")).toBe(true);
    expect(shouldRenderMermaidCodeBlock("text", "graph TD")).toBe(true);
    expect(shouldRenderMermaidCodeBlock("plain", "graph TD")).toBe(true);
    expect(shouldRenderMermaidCodeBlock("ts", "graph TD")).toBe(false);
    expect(shouldRenderMermaidCodeBlock("", "const x=1")).toBe(false);
  });
});

describe("mermaid render budget", () => {
  it("measures lines, edges and nodes and approves small visible sources", () => {
    const d = resolveMermaidAutoRenderDecision("graph TD\nA[one] --> B(two)\nC{three} --> D");
    expect(d.shouldRender).toBe(true);
    if (d.shouldRender) {
      expect(d.metrics.lineCount).toBe(3);
      expect(d.metrics.edgeLikeTokenCount).toBe(2);
      // node tokens only count at line starts: A[one] and C{three}, not mid-line B(two)
      expect(d.metrics.nodeLikeTokenCount).toBe(2);
      expect(d.metrics.complexityScore).toBe(7);
      expect(d.metrics.sourceChars).toBeGreaterThan(0);
    }
    expect(resolveMermaidAutoRenderDecision("")).toMatchObject({
      shouldRender: true,
      metrics: { lineCount: 0, complexityScore: 0 },
    });
  });
  it("skips hidden/prerender/unloaded documents but allows unknown", () => {
    for (const state of ["hidden", "prerender", "unloaded"] as const) {
      expect(
        resolveMermaidAutoRenderDecision("graph TD", { documentVisibilityState: state }),
      ).toMatchObject({ shouldRender: false, reason: "document-hidden" });
    }
    expect(
      resolveMermaidAutoRenderDecision("graph TD", { documentVisibilityState: "unknown" })
        .shouldRender,
    ).toBe(true);
    expect(
      resolveMermaidAutoRenderDecision("graph TD", { documentVisibilityState: "visible" })
        .shouldRender,
    ).toBe(true);
  });
  it("enforces source, line and complexity budgets in that order", () => {
    expect(resolveMermaidAutoRenderDecision("x".repeat(10), { maxSourceChars: 5 })).toMatchObject({
      shouldRender: false,
      reason: "source-too-large",
    });
    expect(resolveMermaidAutoRenderDecision("a\nb\nc", { maxLines: 2 })).toMatchObject({
      shouldRender: false,
      reason: "line-count-too-large",
    });
    expect(
      resolveMermaidAutoRenderDecision("A --> B --> C", { maxComplexityScore: 2 }),
    ).toMatchObject({ shouldRender: false, reason: "complexity-too-large" });
    // document-hidden wins over size
    expect(
      resolveMermaidAutoRenderDecision("x".repeat(50), {
        maxSourceChars: 5,
        documentVisibilityState: "hidden",
      }),
    ).toMatchObject({ reason: "document-hidden" });
    // at-budget is allowed (strict >)
    expect(resolveMermaidAutoRenderDecision("abcde", { maxSourceChars: 5 }).shouldRender).toBe(
      true,
    );
  });
  it("defaults to visible when no document exists", () => {
    expect(getCurrentMermaidDocumentVisibility()).toBe("visible");
  });
});
