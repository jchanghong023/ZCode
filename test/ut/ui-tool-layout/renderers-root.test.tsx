// @vitest-environment jsdom
import { describe, expect, it, vi } from "bun:test";
import {
  CollapsedChangeSummary,
  getEditKindLabelMessageId,
  renderDiffCount,
  renderFileChip,
  renderJoinedFileChips,
} from "../../../packages/ui/src/ToolCallBlocks/renderers.js";
import type { RawToolCallFileSummary } from "../../../packages/ui/src/ToolCallBlocks/fileSummaryTypes.js";
import { click, flush, mount, textOf, wrap } from "./harness.js";
import { render } from "../support/render.js";

function summary(patch: Partial<RawToolCallFileSummary> = {}): RawToolCallFileSummary {
  return {
    path: "src/a.ts",
    actionLabel: "Edited",
    operationKind: "update",
    fileName: "a.ts",
    filePath: "src/a.ts",
    fileIconSrc: "",
    ...patch,
  };
}

describe("renderDiffCount", () => {
  it("缺失或双零时不渲染任何计数", () => {
    for (const stat of [undefined, { added: 0, removed: 0 }, { added: -1, removed: -2 }] as const) {
      const view = mount(<>{renderDiffCount(stat)}</>);
      expect(textOf(view.container).trim()).toBe("");
    }
  });

  it("仅新增/仅删除/双向时分别渲染对应分量与可访问标签", () => {
    const addedOnly = mount(<>{renderDiffCount({ added: 12, removed: 0 })}</>);
    expect(addedOnly.container.querySelector('[aria-label="+12"]')).toBeTruthy();
    expect(addedOnly.container.querySelector('[aria-label="-0"]')).toBeNull();
    expect(textOf(addedOnly.container)).toContain("+12");

    const removedOnly = mount(<>{renderDiffCount({ added: 0, removed: 3 })}</>);
    expect(removedOnly.container.querySelector('[aria-label="-3"]')).toBeTruthy();
    expect(textOf(removedOnly.container)).toContain("-3");

    const both = mount(<>{renderDiffCount({ added: 4, removed: 9 })}</>);
    expect(both.container.querySelector('[aria-label="+4"]')).toBeTruthy();
    expect(both.container.querySelector('[aria-label="-9"]')).toBeTruthy();
  });

  it("animateInitial 选项透传不改变数值呈现", () => {
    const view = mount(<>{renderDiffCount({ added: 1, removed: 1 }, { animateInitial: true })}</>);
    expect(textOf(view.container)).toContain("+1");
    expect(textOf(view.container)).toContain("-1");
  });
});

describe("renderFileChip / renderJoinedFileChips", () => {
  it("静态芯片显示文件名叶名且不可点击", () => {
    const view = mount(<>{renderFileChip({ summary: summary({ path: "deep/dir/b.tsx" }) })}</>);
    expect(textOf(view.container)).toContain("b.tsx");
    expect(textOf(view.container)).not.toContain("deep/dir");
    expect(view.container.querySelector("button")).toBeNull();
  });

  it("可点击芯片点击触发回调且阻止冒泡到 React 父级（摘要行不被误切换）", async () => {
    const onClick = vi.fn();
    const parentHandler = vi.fn();
    const view = mount(
      <div onClick={parentHandler}>
        {renderFileChip({ summary: summary({ path: "src/c.ts" }), clickable: true, onClick })}
      </div>,
    );
    const btn = view.container.querySelector("button") as HTMLButtonElement;
    expect(btn).toBeTruthy();
    expect(textOf(view.container)).toContain("c.ts");
    await click(btn);
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(parentHandler).not.toHaveBeenCalled();
  });

  it("多芯片以逗号连接，点击各芯片把对应 summary 交回回调", async () => {
    const onClick = vi.fn();
    const files = [
      summary({ path: "src/a.ts" }),
      summary({ path: "src/b.ts" }),
      summary({ path: "src/c.ts" }),
    ];
    const view = mount(<>{renderJoinedFileChips(files, { clickable: true, onClick })}</>);
    expect(textOf(view.container)).toContain("a.ts");
    expect(textOf(view.container)).toContain(",b.ts");
    expect(textOf(view.container)).toContain(",c.ts");
    const buttons = [...view.container.querySelectorAll("button")];
    expect(buttons.length).toBe(3);
    await click(buttons[1] as HTMLElement);
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(onClick.mock.calls[0]?.[0]?.path).toBe("src/b.ts");
  });

  it("空数组渲染空容器；非点击模式芯片不可点", () => {
    const empty = mount(<>{renderJoinedFileChips([], {})}</>);
    expect(textOf(empty.container).trim()).toBe("");
    const plain = mount(<>{renderJoinedFileChips([summary()])}</>);
    expect(plain.container.querySelector("button")).toBeNull();
  });
});

describe("getEditKindLabelMessageId", () => {
  it("全 write→wrote/writing、全 delete→deleted/deleting，其余→edited/editing", () => {
    expect(getEditKindLabelMessageId(["write"], [], false)).toBe("chat.toolCall.edit.wrote");
    expect(getEditKindLabelMessageId(["write"], [], true)).toBe("chat.toolCall.edit.writing");
    expect(getEditKindLabelMessageId(["write", "write"], [], false)).toBe(
      "chat.toolCall.edit.wrote",
    );
    expect(getEditKindLabelMessageId(["delete"], [], false)).toBe("chat.toolCall.edit.deleted");
    expect(getEditKindLabelMessageId(["delete"], [], true)).toBe("chat.toolCall.edit.deleting");
    expect(getEditKindLabelMessageId(["update"], [], false)).toBe("chat.toolCall.edit.edited");
    expect(getEditKindLabelMessageId(["update"], [], true)).toBe("chat.toolCall.edit.editing");
    expect(getEditKindLabelMessageId(["write", "update"], [], false)).toBe(
      "chat.toolCall.edit.edited",
    );
    expect(getEditKindLabelMessageId([], ["Created"], false)).toBe("chat.toolCall.edit.wrote");
    expect(getEditKindLabelMessageId([], ["Deleted"], true)).toBe("chat.toolCall.edit.deleting");
    expect(getEditKindLabelMessageId([], [], false)).toBe("chat.toolCall.edit.edited");
  });
});

describe("CollapsedChangeSummary", () => {
  const files = [
    summary({ path: "src/a.ts" }),
    summary({ path: "src/b.ts" }),
    summary({ path: "src/c.ts" }),
  ];

  it("不在组边界内时全部文件可见可点，点击交回对应文件", async () => {
    const onOpenFile = vi.fn();
    const view = mount(
      <CollapsedChangeSummary files={files} label="变更" onOpenFile={onOpenFile} />,
    );
    expect(textOf(view.container)).toContain("变更");
    expect(textOf(view.container)).toContain("a.ts");
    expect(view.container.querySelector("[data-change-summary-overflow]")).toBeNull();
    const buttons = [...view.container.querySelectorAll("button")];
    expect(buttons.length).toBe(3);
    await click(buttons[2] as HTMLElement);
    expect(onOpenFile).toHaveBeenCalledWith(expect.objectContaining({ path: "src/c.ts" }));
  });

  it("无 onOpenFile 时芯片为静态文本", () => {
    const view = mount(<CollapsedChangeSummary files={files} label="变更" />);
    expect(view.container.querySelector("button")).toBeNull();
    expect(textOf(view.container)).toContain("b.ts");
  });

  it("在组边界内且宽度不足（jsdom 零宽）时折叠为 +N 溢出徽标，隐藏项不可见", async () => {
    const view = render(
      wrap(
        <div data-consecutive-summary-group="true">
          <CollapsedChangeSummary files={files} label="变更了" />
        </div>,
      ),
    );
    await flush();
    expect(textOf(view.container)).toContain("变更了");
    expect(view.container.querySelector("[data-change-summary-overflow]")?.textContent).toBe("+3");
  });

  it("空文件列表只显示 label", () => {
    const view = mount(<CollapsedChangeSummary files={[]} label="无变更" />);
    expect(textOf(view.container)).toContain("无变更");
    expect(view.container.querySelector("[data-change-summary-overflow]")).toBeNull();
  });
});
