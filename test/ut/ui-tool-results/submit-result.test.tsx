// @vitest-environment jsdom
import { describe, expect, it, vi } from "bun:test";
import { findCodeViewerLineElement } from "../../../packages/ui/src/components/ui/code-viewer.js";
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

const toolName = "submit_result";

function detailsHeading(container: HTMLElement) {
  return [...container.querySelectorAll("h4")].find(
    (heading) => heading.textContent === "提交内容",
  );
}

describe("submitted workflow results", () => {
  it("shows a short single-line preview and preserves literal prose through expansion and collapse", async () => {
    const result = `# 复核结果\n\n  **边界情况**  ${"正文".repeat(90)}\n最后一行`;
    const { container } = renderToolNode(
      makeNode({
        toolName,
        input: { result },
        output: "The result was accepted.",
      }),
    );
    const collapsed = "# 复核结果 **边界情况** " + "正文".repeat(90) + " 最后一行";
    expect(toggleButton(container).textContent).toContain(`${collapsed.slice(0, 160)}…`);
    expect(textOf(container)).toContain("已提交结果");
    expect(textOf(container)).not.toContain("最后一行");
    await expand(container);
    const details = detailsHeading(container)?.closest("section");
    expect(details?.querySelector("p")?.textContent).toBe(result);
    expect(details?.querySelector("strong, h1, pre")).toBeNull();
    expect(textOf(container)).not.toContain("The result was accepted.");
    await click(toggleButton(container, true));
    expect(textOf(container)).not.toContain("最后一行");
    expect(toggleButton(container).getAttribute("aria-expanded")).toBe("false");
  });

  it.each([
    [
      "direct object",
      { result: { accepted: true, issues: ["样例遗漏"] } },
      '{"accepted":true,"issues":["样例遗漏"]}',
      '{\n  "accepted": true,\n  "issues": [\n    "样例遗漏"\n  ]\n}',
    ],
    [
      "serialized input and result",
      JSON.stringify({ result: '{"count":2,"ok":false}' }),
      '{"count":2,"ok":false}',
      '{\n  "count": 2,\n  "ok": false\n}',
    ],
    ["serialized array", { result: '["甲",null]' }, '["甲",null]', '[\n  "甲",\n  null\n]'],
    ["explicit null", { result: null }, "null", "null"],
    ["explicit false", { result: false }, "false", "false"],
  ] as const)(
    "expands %s as formatted data rather than prose",
    async (_label, input, preview, code) => {
      const { container } = renderToolNode(makeNode({ toolName, input }));
      expect(toggleButton(container).textContent).toContain(preview);
      await expand(container);
      const details = detailsHeading(container)?.closest("section");
      if (!details) throw new Error("Submitted details are missing");
      const lines = code.split("\n");
      await vi.waitFor(() => {
        expect(
          lines.map((_, index) => findCodeViewerLineElement(details, index + 1)?.textContent),
        ).toEqual(lines);
      });
      expect(details.querySelector("p")).toBeNull();
    },
  );

  it.each(["false", "42", "null", '"{\\"count\\":2}"'])(
    "keeps JSON scalar text %s as the submitted prose",
    async (result) => {
      const { container } = renderToolNode(makeNode({ toolName, input: { result } }));
      await expand(container);
      expect(detailsHeading(container)?.closest("section")?.querySelector("p")?.textContent).toBe(
        result,
      );
    },
  );

  it("keeps an explicitly blank result expandable while falling back to the saved title", async () => {
    const { container } = renderToolNode(
      makeNode({
        toolName,
        title: "空白报告",
        input: { result: " \n " },
      }),
    );
    expect(toggleButton(container).textContent).toContain("空白报告");
    await expand(container);
    expect(detailsHeading(container)?.closest("section")?.querySelector("p")?.textContent).toBe(
      " \n ",
    );
  });

  it.each([[undefined], [{}], [" "], ['{"result":'], ["[]"], ["null"], [[]]] as const)(
    "withholds the detail trigger for an incomplete or non-record input (%j)",
    (input) => {
      const { container } = renderToolNode(makeNode({ toolName, status: "pending", input }));
      expect(textOf(container)).toContain("正在提交结果");
      expect(textOf(container)).toContain("submit_result");
      expect(container.querySelector("[aria-expanded]")).toBeNull();
      expect(detailsHeading(container)).toBeUndefined();
    },
  );

  it("streams an expandable result before acknowledgment and keeps it open when accepted", async () => {
    const node = makeNode({ toolName, status: "in_progress", input: { result: "临时结论" } });
    const { container, update } = renderToolNode(node);
    expect(toggleButton(container).textContent).toContain("正在提交结果");
    await expand(container);
    update({
      ...node,
      toolCall: { ...node.toolCall, status: "completed", input: { result: "最终结论" } },
    });
    expect(toggleButton(container, true).textContent).toContain("已提交结果");
    expect(detailsHeading(container)?.closest("section")?.querySelector("p")?.textContent).toBe(
      "最终结论",
    );
    expect(textOf(container)).not.toContain("临时结论");
  });

  it.each(["denied", "stopped"])(
    "labels a %s submission as stopped while retaining the attempted result",
    async (status) => {
      const { container } = renderToolNode(
        makeNode({ toolName, status, input: { result: "未提交的报告" } }),
      );
      expect(toggleButton(container).textContent).toContain("提交已停止");
      expect(textOf(container)).not.toContain("提交被驳回");
      await expand(container);
      expect(detailsHeading(container)?.closest("section")?.querySelector("p")?.textContent).toBe(
        "未提交的报告",
      );
    },
  );

  it.each([
    [
      "explicit wrapped error",
      "```text\n<tool_use_error>报告缺少核对项</tool_use_error>\n```",
      "次要错误",
      "报告缺少核对项",
    ],
    ["plain historical output", " ", "需要补充复核证据", "需要补充复核证据"],
  ] as const)(
    "rejects the result without expanding it and copies the %s",
    async (_label, error, output, reason) => {
      const platform = makePlatform();
      const { container } = renderToolNode(
        makeNode({
          toolName,
          error,
          output,
          status: "failed",
          input: { result: "未通过的内容\n需要重新提交" },
        }),
        { platform: platform.service },
      );
      expect(textOf(container)).toContain("提交被驳回");
      expect(textOf(container)).not.toContain("提交内容");
      expect(container.querySelector("[aria-label='展开工具详情']")).toBeNull();
      await click(buttonByLabel(container, "查看失败原因"));
      expect(textOf(container)).toContain(reason);
      await click(buttonByLabel(container, "复制"));
      expect(platform.clipboard).toEqual([reason]);
    },
  );

  it("shows rejection without offering a reason when the snapshot did not record one", () => {
    const { container } = renderToolNode(
      makeNode({ toolName, status: "failed", output: { status: "failed" } }),
    );
    expect(textOf(container)).toContain("提交被驳回");
    expect(
      container.querySelector("[aria-label='查看失败原因'], [aria-label='展开工具详情']"),
    ).toBeNull();
  });

  it("retries loading the full submission under the same tool ID without closing open details", async () => {
    const node = makeNode({
      toolName,
      input: { result: "仅保留摘要" },
      snapshotRefs: [
        {
          field: "input",
          refId: "submission-input",
          hash: "revision-a",
          fullBytes: 8192,
          previewBytes: 256,
        },
      ],
    });
    const reload = vi
      .fn<(toolId: string) => Promise<boolean>>()
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);
    const { container, update } = renderToolNode(node, { onLoadFullToolCallFields: reload });
    await expand(container);
    await click(buttonByLabel(container, "加载完整工具数据"));
    await click(buttonByLabel(container, "加载失败，重试"));
    expect(reload.mock.calls).toEqual([[node.toolCall.toolId], [node.toolCall.toolId]]);
    update({
      ...node,
      toolCall: { ...node.toolCall, input: { result: "摘要\n追加的完整正文" }, snapshotRefs: [] },
    });
    expect(detailsHeading(container)?.closest("section")?.querySelector("p")?.textContent).toBe(
      "摘要\n追加的完整正文",
    );
    expect(textOf(container)).not.toContain("加载完整工具数据");
  });
});
