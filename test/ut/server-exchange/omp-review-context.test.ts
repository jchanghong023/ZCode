import { describe, expect, it } from "bun:test";
import type { AIReqMaterialView } from "@zcode/services/aireq";
import { prepareReviewContext } from "../../../packages/server/src/aireq/omp-materials.js";
import type { ProductionStore } from "../../../packages/server/src/aireq/production-store.js";
import type { DocumentReviewRun } from "../../../packages/server/src/aireq/document-review.js";

function store(zone: "yellow" | "red"): ProductionStore {
  return { zone } as ProductionStore;
}
function material(path: string, kind: AIReqMaterialView["kind"], srId?: string): AIReqMaterialView {
  return {
    projectId: "proj1",
    irId: "IR1",
    path,
    kind,
    ...(srId === undefined ? {} : { srId }),
    content: `内容:${path}`,
    valid: true,
    sha256: "x".repeat(64),
    size: 1,
  };
}
function run(agent: DocumentReviewRun["agent"]): DocumentReviewRun {
  return {
    id: "review-1",
    projectId: "proj1",
    irId: "IR1",
    sessionId: "session-1",
    version: 3,
    agent,
    title: "评审",
    prompt: "原始评审提示",
    promptSnapshot: "追加指令",
    materials: [
      material("docs/areq/IR1/requirements.md", "ir"),
      material("docs/areq/IR1/sr-dependencies.json", "solution"),
      material("docs/areq/IR1/SR-1/spec.md", "sr", "SR-1"),
    ],
  };
}

describe("OMP 评审上下文的分区与材料选择", () => {
  it("需求评审只适用于黄区且只携带 IR 材料，方案审查只适用于红区且携带全部材料", () => {
    const yellow = prepareReviewContext(store("yellow"), run("requirements"), () => "D:\\work");
    expect(yellow.cwd).toBe("D:\\work");
    expect(yellow.instructions).toContain("原始评审提示");
    expect(yellow.instructions).toContain("独立评审");
    const requirementsPrompt = JSON.parse(yellow.prompt) as Record<string, unknown>;
    expect(requirementsPrompt).toMatchObject({
      projectId: "proj1",
      irId: "IR1",
      version: 3,
      reviewId: "review-1",
      additionalInstructions: "追加指令",
    });
    expect(requirementsPrompt["files"]).toEqual([
      { path: "docs/areq/IR1/requirements.md", content: "内容:docs/areq/IR1/requirements.md" },
    ]);

    const red = prepareReviewContext(store("red"), run("solution"), () => "D:\\red");
    const solutionPrompt = JSON.parse(red.prompt) as Record<string, unknown>;
    expect((solutionPrompt["files"] as unknown[]).length).toBe(3);
  });

  it("评审类型与部署区不一致时在读取工作目录前拒绝", () => {
    let cwdReads = 0;
    const readCwd = () => {
      cwdReads += 1;
      return "D:\\work";
    };
    expect(() => prepareReviewContext(store("red"), run("requirements"), readCwd)).toThrow(
      "此评审不属于当前部署区",
    );
    expect(() => prepareReviewContext(store("yellow"), run("solution"), readCwd)).toThrow(
      "此评审不属于当前部署区",
    );
    expect(cwdReads).toBe(0);
  });

  it("已中止的信号优先于工作目录检查，未配置工作目录时给出可执行提示", () => {
    const controller = new AbortController();
    controller.abort();
    expect(() =>
      prepareReviewContext(
        store("yellow"),
        run("requirements"),
        () => undefined,
        controller.signal,
      ),
    ).toThrow(expect.objectContaining({ name: "AbortError" }));
    expect(() =>
      prepareReviewContext(store("yellow"), run("requirements"), () => undefined),
    ).toThrow("请先在项目设置中配置工作目录");
  });
});
