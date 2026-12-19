// @vitest-environment jsdom
import { act, useRef } from "react";
import { describe, expect, it, vi } from "vitest";
import { WorkflowAskSettings } from "../../../packages/ui/src/components/workflow-timeline/WorkflowAskSettingsLines.js";
import {
  useWorkflowRunSettingsPopoverState,
  WorkflowRunSettingsPopover,
  type WorkflowRunSettingsHost,
} from "../../../packages/ui/src/components/workflow-timeline/WorkflowRunSettingsPopover.js";
import { ServiceProvider } from "../../../packages/ui/src/hooks/useServices.js";
import type { CommandAck } from "../../../packages/shared/src/zcode-protocol-v4/index.js";
import { render } from "../support/render.js";
import { click, intl, makeRun } from "./fixtures.js";

/** 目录读取失败的宿主：模型不可选不是加载中，弹层/确认窗必须说清原因。 */
function failingServices() {
  return {
    modelSelectionService: {
      getView: vi.fn(() => Promise.reject(new Error("目录读取失败"))),
    },
  } as never;
}

async function flush() {
  await act(async () => {});
}

function drawAsk(over: Partial<Parameters<typeof WorkflowAskSettings>[0]> = {}) {
  const onContentChange = vi.fn();
  const onBlockedChange = vi.fn();
  const view = render(
    intl(
      <ServiceProvider services={failingServices()}>
        <WorkflowAskSettings
          adjustable={{ subagentModel: true, defaultConcurrency: 13 }}
          disabled={false}
          input={{}}
          onBlockedChange={onBlockedChange}
          onContentChange={onContentChange}
          scope={{ workspacePath: "F:/ws" }}
          {...over}
        />
      </ServiceProvider>,
    ),
  );
  return { ...view, onContentChange, onBlockedChange };
}

describe("WorkflowAskSettings 确认窗设置", () => {
  it("目录失败时模型行退成一句话并说「模型目录读取失败」，并发步进器照常可调", async () => {
    const view = drawAsk({});
    await flush();
    expect(view.container.textContent).toContain("模型目录读取失败");
    expect(
      document.querySelector("[data-testid='workflow-permission-settings-bound-value']"),
    ).not.toBeNull();
  });

  it("改并发经 onContentChange 交出只含改动项的内容；复位后内容回到 undefined", async () => {
    const view = drawAsk({ input: {} });
    await flush();
    click(document.querySelector("[data-testid='workflow-permission-settings-bound-increase']")!);
    expect(view.onContentChange).toHaveBeenLastCalledWith({ max_concurrency: 14 });
    expect(
      document.querySelector("[data-testid='workflow-permission-settings-bound-was']")?.textContent,
    ).toContain("原为 13");
    click(document.querySelector("[data-testid='workflow-permission-settings-bound-reset']")!);
    expect(view.onContentChange).toHaveBeenLastCalledWith(undefined);
  });

  it("入参带了自己的并发界时起点是入参值而不是默认值", async () => {
    drawAsk({ input: { max_concurrency: 4 } });
    await flush();
    const input = document.querySelector(
      "[data-testid='workflow-permission-settings-bound-value']",
    ) as HTMLInputElement;
    expect(input.value).toBe("4");
  });

  it("disabled 时步进器与模型控件都禁用", async () => {
    drawAsk({ disabled: true });
    await flush();
    expect(
      (
        document.querySelector(
          "[data-testid='workflow-permission-settings-bound-increase']",
        ) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  });
});

const ackOk: CommandAck = {
  commandId: "cmd-1",
  status: "accepted",
  revisionAtDecision: 1,
};

function drawPopover(
  apply: WorkflowRunSettingsHost["apply"],
  runOver: Parameters<typeof makeRun>[0] = {},
) {
  const onOpenChange = vi.fn();
  const host: WorkflowRunSettingsHost = {
    workspacePath: "F:/ws",
    apply,
  };
  const view = render(
    intl(
      <ServiceProvider services={failingServices()}>
        <WorkflowRunSettingsPopover
          anchorRef={{ current: null }}
          host={host}
          onOpenChange={onOpenChange}
          open
          run={makeRun({
            concurrencyCeiling: 13,
            concurrency: { cap: 13, ceiling: 13 },
            ...runOver,
          })}
        />
      </ServiceProvider>,
    ),
  );
  return { ...view, onOpenChange };
}

describe("WorkflowRunSettingsPopover 配置弹层", () => {
  it("打开时渲染表单：没改动时 Apply 禁用、后果句为空", async () => {
    const apply = vi.fn(async () => ackOk);
    drawPopover(apply);
    await flush();
    expect(document.querySelector("[data-testid='workflow-run-settings-popover']")).not.toBeNull();
    const applyBtn = document.querySelector(
      "[data-testid='workflow-run-settings-apply']",
    ) as HTMLButtonElement;
    expect(applyBtn.disabled).toBe(true);
    expect(
      document.querySelector("[data-testid='workflow-run-settings-consequence']")?.textContent,
    ).toBe("");
  });

  it("只改并发并 Apply：发 {maxConcurrency} 一项、被接受后弹层关闭", async () => {
    const apply = vi.fn(async () => ackOk);
    const view = drawPopover(apply);
    await flush();
    click(document.querySelector("[data-testid='workflow-run-settings-bound-increase']")!);
    const applyBtn = document.querySelector(
      "[data-testid='workflow-run-settings-apply']",
    ) as HTMLButtonElement;
    expect(applyBtn.disabled).toBe(false);
    expect(
      document.querySelector("[data-testid='workflow-run-settings-consequence']")?.textContent,
    ).not.toBe("");
    click(applyBtn);
    await flush();
    expect(apply).toHaveBeenCalledWith({ maxConcurrency: 14 });
    expect(view.onOpenChange).toHaveBeenCalledWith(false);
  });

  it("Apply 被拒（rejected ack）时弹层不关、原样念出拒绝原因", async () => {
    const apply = vi.fn(
      async (): Promise<CommandAck> => ({
        commandId: "cmd-2",
        status: "failed",
        reasonCode: "fault.bogus",
        revisionAtDecision: 1,
      }),
    );
    const view = drawPopover(apply);
    await flush();
    click(document.querySelector("[data-testid='workflow-run-settings-bound-increase']")!);
    click(document.querySelector("[data-testid='workflow-run-settings-apply']")!);
    await flush();
    expect(view.onOpenChange).not.toHaveBeenCalledWith(false);
    const rejection = document.querySelector("[data-testid='workflow-run-settings-rejection']")!;
    expect(rejection).not.toBeNull();
    expect(rejection.textContent).toContain("fault.bogus");
  });

  it("Apply 命令抛错时同样给出拒绝块且按钮恢复可点", async () => {
    const apply = vi.fn(async (): Promise<CommandAck> => {
      throw new Error("连接断了");
    });
    drawPopover(apply);
    await flush();
    click(document.querySelector("[data-testid='workflow-run-settings-bound-increase']")!);
    click(document.querySelector("[data-testid='workflow-run-settings-apply']")!);
    await flush();
    expect(
      document.querySelector("[data-testid='workflow-run-settings-rejection']")?.textContent,
    ).toContain("连接断了");
    const applyBtn = document.querySelector(
      "[data-testid='workflow-run-settings-apply']",
    ) as HTMLButtonElement;
    expect(applyBtn.disabled).toBe(false);
  });

  it("已停 run 改并发时后果句说的是修订语义（与运行中只改并发的就地生效不同）", async () => {
    const apply = vi.fn(async () => ackOk);
    drawPopover(apply, { status: "stopped", stopReason: "user" });
    await flush();
    click(document.querySelector("[data-testid='workflow-run-settings-bound-increase']")!);
    const consequence = document.querySelector(
      "[data-testid='workflow-run-settings-consequence']",
    )?.textContent;
    expect(consequence).not.toBe("");
    click(document.querySelector("[data-testid='workflow-run-settings-apply']")!);
    await flush();
    expect(apply).toHaveBeenCalledWith({ maxConcurrency: 14 });
  });
});

describe("useWorkflowRunSettingsPopoverState 触发点开关", () => {
  function Harness() {
    const { anchorRef, open, toggleFrom } = useWorkflowRunSettingsPopoverState();
    const a = useRef<HTMLButtonElement>(null);
    const b = useRef<HTMLButtonElement>(null);
    return (
      <div>
        <button
          data-testid="anchor-a"
          onClick={() => a.current && toggleFrom(a.current)}
          ref={a}
          type="button"
        >
          甲
        </button>
        <button
          data-testid="anchor-b"
          onClick={() => b.current && toggleFrom(b.current)}
          ref={b}
          type="button"
        >
          乙
        </button>
        <span data-testid="anchor-current">
          {anchorRef.current === a.current ? "a" : anchorRef.current === b.current ? "b" : "none"}
        </span>
        <span data-testid="open-state">{String(open)}</span>
      </div>
    );
  }

  it("同一个触发点再点一次是关；换到另一个触发点是移过去重开（再点新触发点即关可证锚已移）", () => {
    const { container } = render(intl(<Harness />));
    const a = container.querySelector("[data-testid='anchor-a']")!;
    const b = container.querySelector("[data-testid='anchor-b']")!;
    const state = () => container.querySelector("[data-testid='open-state']")?.textContent;
    expect(state()).toBe("false");
    click(a);
    expect(state()).toBe("true");
    // 换到 b：仍开着（锚移过去重开，而不是关掉）
    click(b);
    expect(state()).toBe("true");
    // 再点 b 就关——锚确实已经是 b，否则这一下只会再次「打开」
    click(b);
    expect(state()).toBe("false");
    click(a);
    expect(state()).toBe("true");
    click(a);
    expect(state()).toBe("false");
  });
});
