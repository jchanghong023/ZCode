// @vitest-environment jsdom
import { act } from "react";
import { beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "bun:test";
import { ConversationUserInputBubble } from "../../../packages/ui/src/v4/ConversationUserInputBubble.js";
import { ConversationUserInputBody } from "../../../packages/ui/src/v4/ConversationUserInputBody.js";
import { ConversationUserInputContent } from "../../../packages/ui/src/v4/ConversationUserInputContent.js";
import { ConversationUserInputEpilogue } from "../../../packages/ui/src/v4/ConversationUserInputEpilogue.js";
import { ServiceProvider } from "../../../packages/ui/src/hooks/useServices.js";
import type { IServiceAccessor } from "@zcode/services";
import { click, renderWith, stubMatchMedia, stubResizeObserver, until, wrap } from "./helpers.js";
import { render } from "../support/render.js";

let fakeScrollHeight = 0;

beforeAll(() => {
  stubMatchMedia(false);
  stubResizeObserver();
  Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
    configurable: true,
    get() {
      return this.getAttribute?.("data-v4-user-input-collapsible-content") === "true"
        ? fakeScrollHeight
        : 0;
    },
  });
});

function bubbleEl(container: HTMLElement): Element | null {
  return container.querySelector('[data-v4-user-input-bubble="true"]');
}

describe("ConversationUserInputBubble", () => {
  it("空文本且无尾注不渲染气泡；仅尾注时仍渲染披露气泡", async () => {
    const empty = renderWith(<ConversationUserInputBubble text="   " rowId={1} />);
    expect(bubbleEl(empty.container)).toBeNull();

    const only = renderWith(
      <ConversationUserInputBubble text="  " rowId={2} epilogue="引擎规定的结果标准" />,
    );
    expect(bubbleEl(only.container)).not.toBeNull();
    expect(only.container.textContent).toContain("工作流引擎附加说明");
    expect(only.container.querySelector('[data-v4-user-input-epilogue-body="true"]')).toBeNull();
    const toggle = [...only.container.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("工作流引擎附加说明"),
    )!;
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    await click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(
      only.container.querySelector('[data-v4-user-input-epilogue-body="true"]')?.textContent,
    ).toBe("引擎规定的结果标准");
    await click(toggle);
    expect(only.container.querySelector('[data-v4-user-input-epilogue-body="true"]')).toBeNull();
  });

  it("正文与尾注同在时两者都出现，尾注展开去掉首部分隔线并保留后续分隔", async () => {
    const { container } = renderWith(
      <ConversationUserInputBubble
        text="脚本指令正文"
        rowId={3}
        epilogue={"\n\n---\n第一段标准\n\n---\n第二段 Schema"}
      />,
    );
    expect(container.textContent).toContain("脚本指令正文");
    const toggle = [...container.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("工作流引擎附加说明"),
    )!;
    await click(toggle);
    const pre = container.querySelector('[data-v4-user-input-epilogue-body="true"]');
    expect(pre?.textContent).toBe("第一段标准\n\n---\n第二段 Schema");
  });

  it("频道提及节点与原文一致时画成成员芯片，不一致时回退纯文本", () => {
    const parts = [
      { type: "text" as const, text: "你好 " },
      {
        type: "channelMention" as const,
        refId: "r1",
        name: "小助手",
        channel: "feishu" as const,
        targetId: "ou_abc123",
        idType: "open_id" as const,
        entityType: "bot" as const,
      },
      { type: "text" as const, text: " 请处理" },
    ];
    const ok = renderWith(
      <ConversationUserInputBubble text="你好 @小助手 请处理" rowId={4} contentParts={parts} />,
    );
    const chip = ok.container.querySelector('[data-channel-mention="feishu"]');
    expect(chip).not.toBeNull();
    expect(chip?.textContent).toContain("小助手");
    expect(chip?.getAttribute("title")).toContain("Feishu");

    const mismatch = renderWith(
      <ConversationUserInputBubble text="完全不同的原文" rowId={5} contentParts={parts} />,
    );
    expect(mismatch.container.querySelector("[data-channel-mention]")).toBeNull();
    expect(mismatch.container.textContent).toContain("完全不同的原文");
  });

  it("只有文本节点时仍走普通提及解析（技能被画成芯片）", () => {
    const { container } = renderWith(
      <ConversationUserInputBubble
        text="用 $code-review 审查这次改动"
        rowId={6}
        contentParts={[{ type: "text", text: "用 $code-review 审查这次改动" }]}
      />,
    );
    expect(container.textContent).toContain("Code Review");
    expect(container.textContent).not.toContain("$code-review");
  });
});

describe("ConversationUserInputEpilogue", () => {
  it("展开后尾注末尾空白被收掉，正文不展示", async () => {
    const { container } = renderWith(<ConversationUserInputEpilogue text={"尾注正文  \n\n"} />);
    const toggle = container.querySelector("button")!;
    await click(toggle);
    expect(container.querySelector('[data-v4-user-input-epilogue-body="true"]')?.textContent).toBe(
      "尾注正文",
    );
  });
});

describe("ConversationUserInputBody 折叠", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
  });

  function measure() {
    act(() => {
      vi.advanceTimersToNextFrame();
    });
  }

  it("短内容没有展开按钮且高度固定为折叠值", () => {
    fakeScrollHeight = 80;
    const { container } = renderWith(
      <ConversationUserInputBody contentText="短消息" rowId={10}>
        短消息
      </ConversationUserInputBody>,
    );
    measure();
    expect(container.querySelector('button[aria-label="展开"]')).toBeNull();
    const content = container.querySelector('[data-v4-user-input-collapsible-content="true"]');
    expect((content as HTMLElement).style.maxHeight).toBe("120px");
  });

  it("临界高度 121px 不可展开、122px 可展开（1px 容差）", () => {
    fakeScrollHeight = 121;
    const { container, rerender } = renderWith(
      <ConversationUserInputBody contentText="临界下" rowId={11}>
        临界下
      </ConversationUserInputBody>,
    );
    measure();
    expect(container.querySelector('button[aria-label="展开"]')).toBeNull();

    fakeScrollHeight = 122;
    rerender(
      wrap(
        <ConversationUserInputBody contentText="临界上" rowId={12}>
          临界上
        </ConversationUserInputBody>,
      ),
    );
    measure();
    expect(container.querySelector('button[aria-label="展开"]')).not.toBeNull();
  });

  it("长内容可展开/收起，展开高度等于真实内容高度", async () => {
    fakeScrollHeight = 300;
    const { container } = renderWith(
      <ConversationUserInputBody contentText="很长的消息" rowId={13}>
        很长的消息
      </ConversationUserInputBody>,
    );
    measure();
    const content = container.querySelector(
      '[data-v4-user-input-collapsible-content="true"]',
    ) as HTMLElement;
    expect(content.style.maxHeight).toBe("120px");
    const toggle = container.querySelector('button[aria-label="展开"]') as HTMLButtonElement;
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    await click(toggle);
    expect(toggle.getAttribute("aria-label")).toBe("收起");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(content.style.maxHeight).toBe("300px");
    await click(container.querySelector('button[aria-label="收起"]')!);
    expect(container.querySelector('button[aria-label="展开"]')).not.toBeNull();
    expect(content.style.maxHeight).toBe("120px");
  });

  it("切换到另一条消息或同行文本变化后回到收起态", async () => {
    fakeScrollHeight = 300;
    const first = renderWith(
      wrap(
        <ConversationUserInputBody contentText="第一条长消息" rowId={20}>
          第一条长消息
        </ConversationUserInputBody>,
      ),
    );
    measure();
    await click(first.container.querySelector('button[aria-label="展开"]')!);
    expect(first.container.querySelector('button[aria-label="收起"]')).not.toBeNull();

    first.rerender(
      wrap(
        <ConversationUserInputBody contentText="第一条长消息" rowId={21}>
          第一条长消息
        </ConversationUserInputBody>,
      ),
    );
    measure();
    expect(first.container.querySelector('button[aria-label="收起"]')).toBeNull();
    expect(first.container.querySelector('button[aria-label="展开"]')).not.toBeNull();

    await click(first.container.querySelector('button[aria-label="展开"]')!);
    first.rerender(
      wrap(
        <ConversationUserInputBody contentText="改过的长消息文本" rowId={21}>
          改过的长消息文本
        </ConversationUserInputBody>,
      ),
    );
    measure();
    expect(first.container.querySelector('button[aria-label="收起"]')).toBeNull();
  });
});

describe("ConversationUserInputContent 提及与命令", () => {
  it("普通文本原样透传", () => {
    const { container } = renderWith(<ConversationUserInputContent text="普通一句话，没有提及" />);
    expect(container.textContent).toBe("普通一句话，没有提及");
  });

  it("技能、子代理、会话与元素提及画成标签并保留原文结构", () => {
    const { container } = renderWith(
      <ConversationUserInputContent text="用 $code-review 审查，交给 @reviewer，参考 [#发布会话](#session_42) 与 [@提交按钮](zcode-element://el-7)" />,
    );
    expect(container.textContent).toContain("Code Review");
    expect(container.textContent).toContain("审查，交给");
    expect(container.textContent).toContain("reviewer");
    expect(container.textContent).toContain("发布会话");
    expect(container.textContent).toContain("提交按钮");
    expect(container.textContent).not.toContain("$code-review");
    expect(container.textContent).not.toContain("zcode-element://");
  });

  it("文件与目录提及显示文件名，图片文件无服务时不做成按钮", () => {
    const { container } = renderWith(
      <ConversationUserInputContent text="看 [report.pdf](./docs/report.pdf) 和 [截图](images/cat.png) 以及 [@附件目录](docs/)" />,
    );
    expect(container.textContent).toContain("report.pdf");
    expect(container.textContent).toContain("截图");
    expect(container.textContent).toContain("附件目录");
    expect(container.querySelector("[data-image-file-mention]")).toBeNull();
  });

  it("图片文件提及在有文件服务时是按钮，点击后读取媒体并打开预览，失败时预览报错", async () => {
    const readMediaPreview = vi.fn(async () => ({ mediaType: "image/png", dataBase64: "QUJD" }));
    const services = { fileService: { readMediaPreview } } as unknown as IServiceAccessor;
    const ctx = { workspacePath: "/workspace" };
    const ok = render(
      wrap(
        <ServiceProvider services={services}>
          <ConversationUserInputContent
            text="看 [运行截图](images/cat.png) 结果"
            imagePreviewContext={ctx}
          />
        </ServiceProvider>,
      ),
    );
    const button = [...ok.container.querySelectorAll("button")].find((b) =>
      b.getAttribute("aria-label")?.includes("运行截图"),
    );
    expect(button).toBeDefined();
    await click(button!);
    await until(() => expect(document.body.innerHTML).toContain("data:image/png;base64,QUJD"));
    expect(readMediaPreview).toHaveBeenCalledWith({ path: "/workspace/images/cat.png" });
    ok.unmount();

    const failing = vi.fn(async () => {
      throw new Error("read failed");
    });
    const badServices = {
      fileService: { readMediaPreview: failing },
    } as unknown as IServiceAccessor;
    const bad = render(
      wrap(
        <ServiceProvider services={badServices}>
          <ConversationUserInputContent
            text="看 [运行截图](images/cat.png) 结果"
            imagePreviewContext={ctx}
          />
        </ServiceProvider>,
      ),
    );
    const badButton = [...bad.container.querySelectorAll("button")].find((b) =>
      b.getAttribute("aria-label")?.includes("运行截图"),
    )!;
    await click(badButton);
    await until(() => expect(document.body.textContent).toContain("这张图片已无法预览。"));
  });

  it("首个 /goal 命令画成目标芯片且不暴露斜杠语法，后续 /goal 保持原文", () => {
    const { container } = renderWith(
      <ConversationUserInputContent text="/goal 写好发布说明，然后 /goal 再补充" />,
    );
    const chips = container.querySelectorAll('[data-v4-user-input-command="goal"]');
    expect(chips).toHaveLength(1);
    expect(chips[0]!.textContent?.trim()).toBe("goal");
    expect(container.textContent).toContain("写好发布说明，然后 /goal 再补充");
    expect(container.textContent).not.toContain("/goal 写好");
  });

  it("/target 同样是权威目标命令；大小写不敏感", () => {
    const { container } = renderWith(<ConversationUserInputContent text="/TARGET 完成迁移" />);
    expect(container.querySelectorAll('[data-v4-user-input-command="goal"]')).toHaveLength(1);
    expect(container.textContent).toContain("完成迁移");
  });

  it("携带附件或上下文时 /goal 只是普通原文，不画目标芯片", () => {
    const withAttachment = renderWith(
      <ConversationUserInputContent text="/goal 整理附件" attachments={[{ ref: "r1" }]} />,
    );
    expect(
      withAttachment.container.querySelector('[data-v4-user-input-command="goal"]'),
    ).toBeNull();
    expect(withAttachment.container.textContent).toContain("/goal 整理附件");

    const withContext = renderWith(
      <ConversationUserInputContent text="/goal 整理引用" contextAttachmentCount={1} />,
    );
    expect(withContext.container.querySelector('[data-v4-user-input-command="goal"]')).toBeNull();
    expect(withContext.container.textContent).toContain("/goal 整理引用");
  });

  it("正文中间的 /goal 与 /compact 不冒充目标命令", () => {
    const mid = renderWith(<ConversationUserInputContent text="请先 /goal 再继续" />);
    expect(mid.container.querySelector('[data-v4-user-input-command="goal"]')).toBeNull();
    expect(mid.container.textContent).toContain("/goal");

    const compact = renderWith(<ConversationUserInputContent text="/compact" />);
    expect(compact.container.querySelector('[data-v4-user-input-command="goal"]')).toBeNull();
    expect(compact.container.textContent).toContain("compact");
  });

  it("普通斜杠命令画成通用命令标签", () => {
    const { container } = renderWith(<ConversationUserInputContent text="执行 /help 看看" />);
    expect(container.textContent).toContain("help");
    expect(container.querySelector('[data-v4-user-input-command="goal"]')).toBeNull();
  });
});
