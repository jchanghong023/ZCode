// @vitest-environment jsdom
import { act } from "react";
import { expect, it, vi } from "bun:test";
import type { WebModelSelectionView } from "../../../packages/services/src/index.js";
import {
  WORKFLOW_RUN_SETTINGS_REJECTED_FAULT_PREFIX,
  type CommandAck,
} from "../../../packages/shared/src/zcode-protocol-v4/index.js";
import {
  TID_CHAT_THOUGHT_LEVEL_SELECT_ITEM,
  TID_CHAT_THOUGHT_LEVEL_SELECT_TRIGGER,
  testId,
} from "../../../packages/shared/src/test-ids.js";
import {
  useWorkflowRunSettingsPopoverState,
  WorkflowRunSettingsPopover,
  type WorkflowRunSettingsHost,
} from "../../../packages/ui/src/components/workflow-timeline/WorkflowRunSettingsPopover.js";
import { ServiceProvider } from "../../../packages/ui/src/hooks/useServices.js";
import { render } from "../support/render.js";
import { makeRun, type Run } from "../ui-workflow-model/fixtures.js";
import { click, intl, keyDown } from "../ui-workflow-views/fixtures.js";

const catalog: WebModelSelectionView = {
  revision: 1,
  providers: [
    {
      providerId: "fixture",
      providerName: "Fixture Models",
      config: { access: { type: "api-key" } },
      models: [
        {
          modelId: "analysis-v1",
          config: {
            properties: { inputFormat: { supportsImage: false } },
            optionSpecs: { reasoningLevel: { values: ["low", "high"] } },
          },
        },
      ],
    },
  ],
};
const accepted: CommandAck = { commandId: "apply", status: "accepted", revisionAtDecision: 2 };

function mount(apply: WorkflowRunSettingsHost["apply"], run = makeRun({ concurrencyCeiling: 5 })) {
  const onCardClick = vi.fn();
  const onCardKey = vi.fn();
  const services = { modelSelectionService: { getView: async () => catalog } } as never;
  const host = {
    apply,
    workspacePath: "/fixture/popover",
    sessionModel: { providerId: "fixture", modelId: "session-v1" },
  };
  function Harness({ run }: { run: Run }) {
    const { anchorRef, open, setOpen, toggleFrom } = useWorkflowRunSettingsPopoverState();
    return (
      <div onClick={onCardClick} onKeyDown={onCardKey}>
        <button
          data-testid="settings-anchor"
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            toggleFrom(event.currentTarget);
          }}
        >
          <span data-testid="settings-anchor-icon" aria-hidden />
          配置
        </button>
        <WorkflowRunSettingsPopover
          anchorRef={anchorRef}
          host={host}
          onOpenChange={setOpen}
          open={open}
          run={run}
        />
      </div>
    );
  }
  const draw = (snapshot: Run) =>
    intl(
      <ServiceProvider services={services}>
        <Harness run={snapshot} />
      </ServiceProvider>,
    );
  const view = render(draw(run));
  return {
    ...view,
    onCardClick,
    onCardKey,
    updateRun: (snapshot: Run) => view.rerender(draw(snapshot)),
  };
}

const el = <T extends HTMLElement = HTMLElement>(id: string) =>
  document.querySelector<T>(`[data-testid="${id}"]`);
const open = () => click(el("settings-anchor")!);
const applyButton = () => el<HTMLButtonElement>("workflow-run-settings-apply")!;
const input = () => el<HTMLInputElement>("workflow-run-settings-bound-value")!;

it("拒绝诊断保留原草稿，编辑即清除旧诊断，并发重试提交新值", async () => {
  const ack = Promise.withResolvers<CommandAck>();
  const apply = vi
    .fn<WorkflowRunSettingsHost["apply"]>()
    .mockReturnValueOnce(ack.promise)
    .mockResolvedValueOnce(accepted);
  const run = makeRun({ concurrencyCeiling: 5 });
  const view = mount(apply, run);
  open();
  await act(async () => {});
  const plus = el<HTMLButtonElement>("workflow-run-settings-bound-increase")!;
  click(plus);
  expect(input().value).toBe("6");
  view.updateRun({ ...run, concurrency: { cap: 5, ceiling: 5, limit: 4 } });
  expect(input().value).toBe("6");

  click(applyButton());
  expect(applyButton().textContent).toContain("应用中");
  expect(applyButton().disabled).toBe(true);
  expect(input().disabled).toBe(true);
  expect(plus.disabled).toBe(true);
  click(applyButton());
  expect(apply.mock.calls).toEqual([[{ maxConcurrency: 6 }]]);
  const message = "workflow.ts:4 缺少 deploy 阶段\n请补上工作区参数";
  await act(async () =>
    ack.resolve({
      commandId: "apply",
      revisionAtDecision: 1,
      status: "failed",
      reasonCode: `${WORKFLOW_RUN_SETTINGS_REJECTED_FAULT_PREFIX}compile_failed`,
      message,
    }),
  );
  const rejection = el("workflow-run-settings-rejection")!;
  expect(rejection.textContent).toContain("保存的脚本已无法");
  expect(rejection.querySelector("pre")?.textContent).toBe(message);
  expect(input().value).toBe("6");
  expect(input().disabled).toBe(false);
  click(plus);
  expect(el("workflow-run-settings-rejection")).toBeNull();
  click(applyButton());
  await act(async () => {});
  expect(apply.mock.calls).toEqual([[{ maxConcurrency: 6 }], [{ maxConcurrency: 7 }]]);
  expect(el("workflow-run-settings-popover")).toBeNull();
});

it("弹层门户里的点击和编辑键不折叠外层卡；同一锚点的子元素仍能一次关掉弹层", async () => {
  const view = mount(vi.fn(async () => accepted));
  const icon = el("settings-anchor-icon")!;
  click(icon);
  await act(async () => {});
  const editor = input();
  click(editor);
  keyDown(editor, "Enter");
  keyDown(editor, " ");
  expect(view.onCardClick).not.toHaveBeenCalled();
  expect(view.onCardKey).not.toHaveBeenCalled();
  expect(el("workflow-run-settings-popover")).not.toBeNull();
  act(() => icon.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true })));
  expect(el("workflow-run-settings-popover")).not.toBeNull();
  click(icon);
  expect(el("workflow-run-settings-popover")).toBeNull();
});

it("目录加载后，已退役模型阻止提交；选新模型及思考档后才发送显式模型", async () => {
  const oldScroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");
  if (oldScroll === undefined) {
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
      configurable: true,
      value: vi.fn(),
    });
  }
  try {
    const apply = vi.fn(async () => accepted);
    mount(apply, makeRun({ concurrencyCeiling: 5, subagentModel: "retired/legacy$high" }));
    open();
    await act(async () => {});
    click(el("workflow-run-settings-bound-increase")!);
    expect(el("workflow-run-settings-model-badge")?.textContent).toBe("不可用");
    expect(applyButton().disabled).toBe(true);
    click(applyButton());
    expect(apply).not.toHaveBeenCalled();

    const modelTrigger = el("workflow-run-settings-model-trigger")!;
    keyDown(modelTrigger, "ArrowDown");
    keyDown(
      document.querySelector('[data-model-provider-key="registry-provider:fixture"]')!,
      "ArrowRight",
    );
    const model = [...document.querySelectorAll('[role="menuitemradio"]')].find((item) =>
      item.textContent?.includes("analysis-v1"),
    );
    click(model!);
    expect(el("workflow-run-settings-model-badge")).toBeNull();
    const thought = el(TID_CHAT_THOUGHT_LEVEL_SELECT_TRIGGER)!;
    keyDown(thought, "ArrowDown");
    click(el(testId(TID_CHAT_THOUGHT_LEVEL_SELECT_ITEM, "low"))!);
    expect(el("workflow-run-settings-consequence")?.textContent).toContain("将停止当前运行");
    click(applyButton());
    await act(async () => {});
    expect(apply.mock.calls).toEqual<unknown>([
      [{ subagentModel: "fixture/analysis-v1$low", maxConcurrency: 6 }],
    ]);
    expect(el("workflow-run-settings-popover")).toBeNull();
  } finally {
    if (oldScroll === undefined) Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  }
});

it("旧表单在关闭后收到的成功 ACK 不会关闭重新打开的草稿", async () => {
  const ack = Promise.withResolvers<CommandAck>();
  const apply = vi.fn(() => ack.promise);
  mount(apply);
  open();
  await act(async () => {});
  click(el("workflow-run-settings-bound-increase")!);
  click(applyButton());
  expect(apply).toHaveBeenCalledWith({ maxConcurrency: 6 });
  open();
  expect(el("workflow-run-settings-popover")).toBeNull();
  open();
  await act(async () => {});
  click(el("workflow-run-settings-bound-decrease")!);
  expect(input().value).toBe("4");
  await act(async () => ack.resolve(accepted));
  expect(el<HTMLInputElement>("workflow-run-settings-bound-value")?.value).toBe("4");
});
