// @vitest-environment jsdom
import { describe, expect, it, vi } from "bun:test";
import {
  buttonByLabel,
  click,
  expand,
  makeNode,
  makePlatform,
  renderToolNode,
  textOf,
  toggleButton,
} from "../ui-tool-views/fixtures.js";

describe("fallback record disclosure", () => {
  it.each([
    [
      { title: "release audit", dryRun: false, owner: null },
      "release audit",
      ["title", "dryRun", "owner"],
      ["release audit", "false", "null"],
    ],
    [{ title: "review queue", filters: { states: ["draft", "pending"] } }, "review queue", [], []],
  ] as const)(
    "keeps the original request copyable while presenting the input shape",
    async (input, summary, keys, values) => {
      const platform = makePlatform();
      const { container } = renderToolNode(
        makeNode({ toolName: "InspectRegistry", input, output: "Read only" }),
        {
          platform: platform.service,
        },
      );
      expect(toggleButton(container).textContent).toContain(summary);
      await expand(container);
      const details = container.querySelector("[data-fallback-details]");
      const payload = JSON.stringify(input, null, 2);
      if (keys.length) {
        expect(
          Array.from(details?.querySelectorAll("dt") ?? [], (term) => term.textContent),
        ).toEqual<typeof keys>(keys);
        expect(
          Array.from(details?.querySelectorAll("dd") ?? [], (definition) => definition.textContent),
        ).toEqual<typeof values>(values);
      } else {
        expect(details?.querySelector("pre")?.textContent).toBe(payload);
      }
      expect(details?.textContent).toContain("Read only");
      await click(buttonByLabel(container, "复制 调用参数"));
      expect(platform.clipboard).toEqual([payload]);
    },
  );

  it("keeps a completed wait receipt visible and copyable after the waiting state", async () => {
    const platform = makePlatform();
    const node = makeNode({ toolName: "Wait", status: "in_progress" });
    const { container, update } = renderToolNode(node, { platform: platform.service });
    expect(textOf(container)).toContain("等待结果");
    expect(container.querySelector("[aria-label='展开工具详情']")).toBeNull();
    update({
      ...node,
      toolCall: { ...node.toolCall, status: "completed", output: "The archive worker finished" },
    });
    expect(textOf(container)).not.toContain("等待结果");
    await expand(container);
    expect(textOf(container)).toContain("The archive worker finished");
    await click(buttonByLabel(container, "复制 结果"));
    expect(platform.clipboard).toEqual(["The archive worker finished"]);
  });

  it("allows recovery of an unrecorded knowledge result without pretending there were zero matches", async () => {
    const node = makeNode({
      toolName: "mcp__docs_knowledge_search",
      snapshotRefs: [
        {
          field: "output",
          refId: "knowledge-output",
          hash: "knowledge-hash",
          fullBytes: 2200,
          previewBytes: 0,
        },
      ],
    });
    const load = vi.fn<(id: string) => boolean>().mockReturnValue(true);
    const { container, update } = renderToolNode(node, { onLoadFullToolCallFields: load });
    expect(textOf(container)).toContain("未记录结果");
    expect(textOf(container)).not.toContain("未找到匹配");
    expect(textOf(container)).not.toContain("加载完整工具数据");
    await expand(container);
    await click(buttonByLabel(container, "加载完整工具数据"));
    expect(load.mock.calls).toEqual([[node.toolCall.toolId]]);
    update({
      ...node,
      toolCall: {
        ...node.toolCall,
        snapshotRefs: [],
        output: "Recovered archived search response",
      },
    });
    expect(textOf(container)).not.toContain("未记录结果");
    expect(textOf(container)).toContain("Recovered archived search response");
  });

  it("renders a generic plan as Markdown but preserves a plan-shaped OpenSpec receipt verbatim", async () => {
    const output = {
      plan: "## Release checklist\n\n- Publish notes",
      planFilePath: "release/checklist.md",
      revision: 12,
    };
    const generic = renderToolNode(makeNode({ toolName: "CreateChecklist", output }));
    await expand(generic.container);
    expect(generic.container.querySelector("h2")?.textContent).toBe("Release checklist");
    expect(textOf(generic.container)).toContain("/workspace/release/checklist.md");
    expect(textOf(generic.container)).not.toContain('"revision"');
    generic.unmount();

    const platform = makePlatform();
    const { container } = renderToolNode(
      makeNode({
        toolName: "openspec",
        input: { action: "show", change: "release-checklist" },
        output,
      }),
      { platform: platform.service },
    );
    expect(toggleButton(container).textContent).toContain("OpenSpec");
    expect(toggleButton(container).textContent).toContain("show · release-checklist");
    await expand(container);
    expect(container.querySelector("h2")).toBeNull();
    expect(textOf(container)).toContain('"revision": 12');
    await click(buttonByLabel(container, "复制 结果"));
    expect(platform.clipboard).toEqual([JSON.stringify(output, null, 2)]);
  });

  it.each([
    [
      "vibe_wait",
      { op: "wait", settled: [], stillRunning: [], timedOut: false },
      ["没有待等待的子代理", "No active jobs were registered"],
      ["等待超时"],
    ],
    [
      "vibe_list",
      { op: "list", workers: [] },
      ["当前没有可用的子代理"],
      ["No active jobs were registered"],
    ],
    [
      "vibe_list",
      { op: "list", workers: [{ id: "proof-reader", state: "idle", queued: 0 }] },
      ["proof-reader · 空闲"],
      ["排队", "No active jobs were registered"],
    ],
    [
      "vibe_kill",
      { op: "kill", id: "proof-reader", cancelledTurn: false },
      ["子代理：proof-reader", "已关闭子代理会话"],
      ["已取消进行中的轮次", "No active jobs were registered"],
    ],
  ] as const)(
    "renders distinct recorded worker outcomes for %s",
    async (toolName, result, visible, hidden) => {
      const { container } = renderToolNode(
        makeNode({
          toolName,
          output: "No active jobs were registered",
          raw: { display: { kind: "vibe", result } },
        }),
      );
      await expand(container);
      for (const text of visible) expect(textOf(container)).toContain(text);
      for (const text of hidden) expect(textOf(container)).not.toContain(text);
    },
  );
});
