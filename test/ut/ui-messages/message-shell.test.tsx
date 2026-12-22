// @vitest-environment jsdom
import { createElement } from "react";
import { describe, expect, it, vi } from "bun:test";
import {
  Message,
  MessageAction,
  MessageActions,
  MessageBranch,
  MessageBranchContent,
  MessageBranchNext,
  MessageBranchPage,
  MessageBranchPrevious,
  MessageBranchSelector,
  MessageContent,
  MessageToolbar,
} from "../../../packages/ui/src/components/ai-elements/message.js";
import { click, keyDown, Providers, renderWithProviders } from "./helpers.js";

describe("Message / MessageContent 角色布局", () => {
  it("user 消息靠右并带 is-user 标记，assistant 消息带 is-assistant", () => {
    const { container, rerender } = renderWithProviders(
      <Message from="user" data-testid="m">
        <MessageContent>你好</MessageContent>
      </Message>,
    );
    const userMessage = container.querySelector("[data-testid='m']");
    expect(userMessage?.className).toContain("is-user");
    expect(userMessage?.className).toContain("ml-auto");
    expect(userMessage?.textContent).toContain("你好");
    expect(container.querySelector("[data-testid='m'] > div")?.textContent).toBe("你好");

    rerender(
      <Providers>
        <Message from="assistant" data-testid="m">
          <MessageContent>回复</MessageContent>
        </Message>
      </Providers>,
    );
    const assistantMessage = container.querySelector("[data-testid='m']");
    expect(assistantMessage?.className).toContain("is-assistant");
    expect(assistantMessage?.className).not.toContain("is-user");
  });

  it("自定义 className 合并到消息与内容容器", () => {
    const { container } = renderWithProviders(
      <Message from="user" className="custom-msg">
        <MessageContent className="custom-body">内容</MessageContent>
      </Message>,
    );
    expect(container.firstElementChild?.className).toContain("custom-msg");
    expect(container.querySelector(".custom-body")?.textContent).toBe("内容");
  });
});

describe("MessageActions / MessageAction", () => {
  it("渲染动作栏、tooltip 作为无障碍名称，点击回调触发", () => {
    const onCopy = vi.fn();
    const { container } = renderWithProviders(
      <MessageActions className="actions-bar">
        <MessageAction label="复制" tooltip="复制消息" onClick={onCopy}>
          <span>copy-icon</span>
        </MessageAction>
        <MessageAction tooltip="点赞" onClick={vi.fn()}>
          <span>thumb</span>
        </MessageAction>
      </MessageActions>,
    );
    expect(container.querySelector(".actions-bar")).not.toBeNull();
    const buttons = Array.from(container.querySelectorAll("button"));
    expect(buttons).toHaveLength(2);
    // label 优先于 tooltip 成为 sr-only 文案；无 label 时回退 tooltip
    expect(buttons[0]?.textContent).toContain("复制");
    expect(buttons[0]?.textContent).toContain("copy-icon");
    expect(buttons[0]?.getAttribute("type")).toBe("button");
    expect(buttons[1]?.textContent).toContain("点赞");

    click(buttons[0]!);
    expect(onCopy).toHaveBeenCalledTimes(1);
  });

  it("variant/size 透传给底层 Button", () => {
    const { container } = renderWithProviders(
      <MessageAction label="危险操作" variant="destructive" size="sm" onClick={vi.fn()}>
        x
      </MessageAction>,
    );
    const button = container.querySelector("button");
    expect(button?.getAttribute("data-variant")).toBe("destructive");
    expect(button?.getAttribute("data-size")).toBe("sm");
  });
});

function branchTree(defaultBranch?: number, onBranchChange?: (index: number) => void) {
  return (
    <MessageBranch defaultBranch={defaultBranch} onBranchChange={onBranchChange}>
      <MessageBranchContent>
        {[
          <div key="a">第一条回复</div>,
          <div key="b">第二条回复</div>,
          <div key="c">第三条回复</div>,
        ]}
      </MessageBranchContent>
      <MessageBranchSelector>
        <MessageBranchPrevious />
        <MessageBranchPage />
        <MessageBranchNext />
      </MessageBranchSelector>
    </MessageBranch>
  );
}

describe("MessageBranch 分支切换", () => {
  it("默认展示第一条，点击下一条切换并报告页码与回调", () => {
    const onBranchChange = vi.fn();
    const { container } = renderWithProviders(branchTree(0, onBranchChange));
    const visible = () =>
      ["第一条回复", "第二条回复", "第三条回复"].filter((text) => {
        const branch = Array.from(container.querySelectorAll("div")).find(
          (div) =>
            div.textContent?.trim() === text &&
            div.parentElement?.className.includes("overflow-hidden"),
        );
        return branch?.parentElement?.className.split(/\s+/).includes("hidden") === false;
      });
    expect(visible()).toEqual(["第一条回复"]);
    expect(container.textContent).toContain("1 of 3");

    click(container.querySelector("button[aria-label='Next branch']")!);
    expect(visible()).toEqual(["第二条回复"]);
    expect(container.textContent).toContain("2 of 3");
    expect(onBranchChange).toHaveBeenLastCalledWith(1);
  });

  it("下一条在末尾回到第一条，上一条在开头回到最后一条", () => {
    const onBranchChange = vi.fn();
    const { container } = renderWithProviders(branchTree(2, onBranchChange));
    expect(container.textContent).toContain("3 of 3");

    click(container.querySelector("button[aria-label='Next branch']")!);
    expect(container.textContent).toContain("1 of 3");
    expect(onBranchChange).toHaveBeenLastCalledWith(0);

    click(container.querySelector("button[aria-label='Previous branch']")!);
    expect(container.textContent).toContain("3 of 3");
    expect(onBranchChange).toHaveBeenLastCalledWith(2);
  });

  it("defaultBranch 指定初始分支", () => {
    const { container } = renderWithProviders(branchTree(1));
    expect(container.textContent).toContain("2 of 3");
    const hiddenTexts = Array.from(container.querySelectorAll("div"))
      .filter((div) => div.className.split(/\s+/).includes("hidden"))
      .map((div) => div.textContent?.trim());
    expect(hiddenTexts).toContain("第一条回复");
    expect(hiddenTexts).toContain("第三条回复");
  });

  it("单分支时隐藏选择器且前后切换钮禁用", () => {
    const { container } = renderWithProviders(
      <MessageBranch>
        <MessageBranchContent>
          <div>唯一回复</div>
        </MessageBranchContent>
        <MessageBranchSelector>
          <MessageBranchPrevious />
          <MessageBranchPage />
          <MessageBranchNext />
        </MessageBranchSelector>
      </MessageBranch>,
    );
    expect(container.textContent).toContain("唯一回复");
    expect(container.textContent).not.toContain("of");
    // 单分支时选择器整体不渲染（含前后钮与页码）
    expect(container.querySelector("button[aria-label='Previous branch']")).toBeNull();
    expect(container.querySelector("button[aria-label='Next branch']")).toBeNull();
  });

  it("单分支下选择器之外的前后钮禁用，点击不改变当前分支", () => {
    const { container } = renderWithProviders(
      <MessageBranch>
        <MessageBranchContent>
          <div>唯一回复</div>
        </MessageBranchContent>
        <MessageBranchPrevious />
        <MessageBranchNext />
        <MessageBranchPage />
      </MessageBranch>,
    );
    const previous = container.querySelector<HTMLButtonElement>(
      "button[aria-label='Previous branch']",
    );
    const next = container.querySelector<HTMLButtonElement>("button[aria-label='Next branch']");
    expect(previous?.disabled).toBe(true);
    expect(next?.disabled).toBe(true);
    expect(container.textContent).toContain("1 of 1");
    click(next!);
    expect(container.textContent).toContain("唯一回复");
  });

  it("自定义前后钮文案覆盖默认箭头，页码键盘事件不触发切换", () => {
    const { container } = renderWithProviders(
      <MessageBranch>
        <MessageBranchContent>
          {[<div key="a">甲</div>, <div key="b">乙</div>]}
        </MessageBranchContent>
        <MessageBranchSelector>
          <MessageBranchPrevious>旧版本</MessageBranchPrevious>
          <MessageBranchPage />
          <MessageBranchNext>新版本</MessageBranchNext>
        </MessageBranchSelector>
      </MessageBranch>,
    );
    expect(container.textContent).toContain("旧版本");
    expect(container.textContent).toContain("新版本");
    keyDown(container.querySelector("button[aria-label='Next branch']")!, "ArrowRight");
    expect(container.textContent).toContain("1 of 2");
  });

  it("在 MessageBranch 外使用子组件会明确报错", () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      expect(() => renderWithProviders(createElement(MessageBranchPage, null, "页码"))).toThrow(
        "MessageBranch components must be used within MessageBranch",
      );
    } finally {
      errorSpy.mockRestore();
    }
  });
});

describe("MessageToolbar", () => {
  it("渲染工具栏子元素并合并自定义 class", () => {
    const { container } = renderWithProviders(
      <MessageToolbar className="my-toolbar">
        <span>左侧</span>
        <span>右侧</span>
      </MessageToolbar>,
    );
    const toolbar = container.querySelector(".my-toolbar");
    expect(toolbar?.textContent).toContain("左侧");
    expect(toolbar?.textContent).toContain("右侧");
    expect(toolbar?.className).toContain("justify-between");
  });
});
