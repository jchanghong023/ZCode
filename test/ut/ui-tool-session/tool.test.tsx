// @vitest-environment jsdom
import { expect, it, onTestFinished, vi } from "vitest";
import {
  Tool,
  ToolContent,
  ToolHeader,
  ToolInput,
  ToolOutput,
  type ToolPart,
} from "../../../packages/ui/src/components/ai-elements/tool.js";
import { findCodeViewerLineElement } from "../../../packages/ui/src/components/ui/code-viewer.js";
import { render } from "../support/render.js";
import { buttonByLabel, click, textOf, wrap } from "../ui-tool-views/fixtures.js";

async function expectCode(container: HTMLElement, lines: string[]) {
  await vi.waitFor(
    () => {
      const renderedLines = lines.map(
        (_, index) => findCodeViewerLineElement(container, index + 1)?.textContent,
      );
      expect(renderedLines).toEqual(lines);
    },
    { timeout: 2500 },
  );
}

it("工具标题从静态多段名称派生，可展开查看详情，再收起", async () => {
  const { container } = render(
    wrap(
      <Tool>
        <ToolHeader type="tool-list-open-tabs" state="input-available" />
        <ToolContent>
          <p>仅展开时可看的结果</p>
        </ToolContent>
      </Tool>,
    ),
  );
  const header = buttonByLabel(container, "list-open-tabsRunning");
  expect(header.getAttribute("aria-expanded")).toBe("false");
  expect(textOf(container)).not.toContain("仅展开时可看的结果");
  await click(header);
  expect(header.getAttribute("aria-expanded")).toBe("true");
  expect(textOf(container)).toContain("仅展开时可看的结果");
  await click(header);
  expect(header.getAttribute("aria-expanded")).toBe("false");
  expect(textOf(container)).not.toContain("仅展开时可看的结果");
});

it("动态工具状态更新不重置展开，消费方可提供标题覆盖技术名称", async () => {
  const node = (state: ToolPart["state"], title?: string) =>
    wrap(
      <Tool>
        <ToolHeader type="dynamic-tool" toolName="calendar_lookup" title={title} state={state} />
        <ToolContent>日历详情</ToolContent>
      </Tool>,
    );
  const { container, rerender } = render(node("input-streaming"));
  await click(buttonByLabel(container, "calendar_lookupPending"));

  const transitions = [
    ["approval-requested", "Awaiting Approval"],
    ["approval-responded", "Responded"],
    ["output-denied", "Denied"],
    ["output-error", "Error"],
    ["output-available", "Completed"],
  ] as const;
  for (const [state, label] of transitions) {
    rerender(node(state, "查询日历"));
    const header = buttonByLabel(container, `查询日历${label}`);
    expect(header.getAttribute("aria-expanded")).toBe("true");
    expect(textOf(container)).toContain("日历详情");
  }
  expect(textOf(container)).not.toContain("calendar_lookup");
});

it("参数始终显示为缩进 JSON，Android 视口出现长行时自动折行", async () => {
  const root = document.documentElement;
  const hadAndroidClass = root.classList.contains("android-chat");
  onTestFinished(() => {
    root.classList.toggle("android-chat", hadAndroidClass);
  });
  root.classList.remove("android-chat");
  const query = "周一".repeat(80);
  const node = wrap(<ToolInput input={{ query, dates: [2, 3] }} />);
  const { container, rerender } = render(node);
  const lines = ["{", `  "query": "${query}",`, '  "dates": [', "    2,", "    3", "  ]", "}"];
  expect(container.querySelector("h4")?.textContent).toBe("调用参数");
  await expectCode(container, lines);
  const block = container.querySelector("diffs-container")?.shadowRoot?.querySelector("pre");
  expect(block?.getAttribute("data-overflow")).toBe("scroll");

  root.classList.add("android-chat");
  rerender(wrap(<ToolInput input={{ query, dates: [2, 3] }} />));
  await vi.waitFor(() => {
    expect(
      container
        .querySelector("diffs-container")
        ?.shadowRoot?.querySelector("pre")
        ?.getAttribute("data-overflow"),
    ).toBe("wrap");
  });
  await expectCode(container, lines);
});

it("结构化输出展示保留层级的 JSON，不隐式转成对象字符串", async () => {
  const result = { matches: [{ title: "后续安排" }], done: false };
  const { container } = render(wrap(<ToolOutput output={result} errorText={undefined} />));
  expect(container.querySelector("h4")?.textContent).toBe("结果");
  await expectCode(container, [
    "{",
    '  "matches": [',
    "    {",
    '      "title": "后续安排"',
    "    }",
    "  ],",
    '  "done": false',
    "}",
  ]);
});

it("即便输出看似图表语法，也逐行显示原文本而不渲染图表或 JSON 字符串", async () => {
  const lines = ["flowchart LR", '  A["初稿"] --> B["定稿"]'];
  const { container } = render(
    wrap(<ToolOutput output={lines.join("\n")} errorText={undefined} />),
  );
  expect(container.querySelector("h4")?.textContent).toBe("结果");
  await expectCode(container, lines);
});

it("工具输出可以承载可交互结果，更新为数字时仍能显示", async () => {
  const onAction = vi.fn<() => void>();
  const { container, rerender } = render(
    wrap(
      <ToolOutput output={<button onClick={onAction}>查看来源</button>} errorText={undefined} />,
    ),
  );
  await click(buttonByLabel(container, "查看来源"));
  expect(onAction).toHaveBeenCalledOnce();

  rerender(wrap(<ToolOutput output={42} errorText={undefined} />));
  expect(textOf(container)).toBe("结果42");
  expect(container.querySelector("button")).toBeNull();
});

it("错误存在时用可读的错误替换无效结果，清空后不留空结果分区", () => {
  const { container, rerender } = render(
    wrap(<ToolOutput output={{ error: "调试负载不应显示" }} errorText={"请求失败\n请检查连接"} />),
  );
  expect(container.querySelector("h4")?.textContent).toBe("错误");
  expect(textOf(container)).toBe("错误请求失败\n请检查连接");
  expect(container.querySelector("diffs-container")).toBeNull();

  rerender(wrap(<ToolOutput output="" errorText="" />));
  expect(container.querySelector("h4")).toBeNull();
});
