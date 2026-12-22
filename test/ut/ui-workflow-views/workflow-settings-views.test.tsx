// @vitest-environment jsdom
import { describe, expect, it, vi } from "bun:test";
import {
  WorkflowAskBoundLine,
  WorkflowAskPlainSettings,
  WorkflowAskWasTail,
} from "../../../packages/ui/src/components/workflow-timeline/WorkflowAskSettingsParts.js";
import {
  WorkflowRunSettingsBoundField,
  WorkflowRunSettingsModelField,
} from "../../../packages/ui/src/components/workflow-timeline/WorkflowRunSettingsFields.js";
import { WorkflowSettingsChangeRow } from "../../../packages/ui/src/components/workflow-timeline/WorkflowSettingsChangeRow.js";
import { render } from "../support/render.js";
import { blur, click, intl, typeInto } from "./fixtures.js";

const inputOf = (container: HTMLElement, testid: string) =>
  container.querySelector(`[data-testid='${testid}']`) as HTMLInputElement;

describe("WorkflowAskPlainSettings 旧 agent 纯文本行", () => {
  it("两者都没有时整块缺席", () => {
    const { container } = render(
      intl(<WorkflowAskPlainSettings maxConcurrency={undefined} subagentModel={undefined} />),
    );
    expect(container.textContent).toBe("");
  });

  it("只有并发时只画并发句；只有模型时只画模型句（tooltip 是规范串）", () => {
    const onlyBound = render(
      intl(<WorkflowAskPlainSettings maxConcurrency={4} subagentModel={undefined} />),
    );
    expect(onlyBound.container.textContent).toContain("最多 4 个子代理同时运行");
    expect(
      onlyBound.container.querySelector("[data-testid='workflow-permission-subagent-model']"),
    ).toBeNull();
    const onlyModel = render(
      intl(
        <WorkflowAskPlainSettings
          maxConcurrency={undefined}
          subagentModel={{ text: "GLM-5", tooltip: "zhipu/glm-5" }}
        />,
      ),
    );
    expect(onlyModel.container.textContent).toContain("子代理运行在 GLM-5");
    expect(
      onlyModel.container
        .querySelector("[data-testid='workflow-permission-subagent-model']")
        ?.getAttribute("title"),
    ).toBe("zhipu/glm-5");
  });

  it("脚本点名模型时模型句改口「默认运行在」", () => {
    const { container } = render(
      intl(
        <WorkflowAskPlainSettings
          maxConcurrency={undefined}
          scriptNamesModels
          subagentModel={{ text: "GLM-5", tooltip: "t" }}
        />,
      ),
    );
    expect(container.textContent).toContain("子代理默认运行在 GLM-5");
  });
});

describe("WorkflowAskBoundLine 确认窗并发步进器", () => {
  function drawBound(over: Partial<Parameters<typeof WorkflowAskBoundLine>[0]> = {}) {
    const onChange = vi.fn();
    const onReset = vi.fn();
    const view = render(
      intl(
        <WorkflowAskBoundLine
          bound={4}
          changed={false}
          defaultConcurrency={13}
          disabled={false}
          initial={13}
          onChange={onChange}
          onReset={onReset}
          {...over}
        />,
      ),
    );
    return { ...view, onChange, onReset };
  }

  it("尾巴：停在默认值说「= 默认」，偏离默认说「默认 N」", () => {
    const atDefault = drawBound({ bound: 13 });
    expect(
      atDefault.container.querySelector("[data-testid='workflow-permission-settings-bound-tail']")
        ?.textContent,
    ).toContain("= 默认");
    const offDefault = drawBound({ bound: 4 });
    expect(
      offDefault.container.querySelector("[data-testid='workflow-permission-settings-bound-tail']")
        ?.textContent,
    ).toContain("默认 13");
  });

  it("默认并发未知时：bound 为 null 说「不设上限」，有数时没有尾巴", () => {
    const none = drawBound({ bound: null, defaultConcurrency: undefined });
    expect(
      none.container.querySelector("[data-testid='workflow-permission-settings-bound-tail']")
        ?.textContent,
    ).toContain("不设上限");
    const some = drawBound({ bound: 5, defaultConcurrency: undefined });
    expect(
      some.container.querySelector("[data-testid='workflow-permission-settings-bound-tail']"),
    ).toBeNull();
  });

  it("增减按钮改值；减到 1 时减按钮禁用、加不受上限限制", () => {
    const { container, onChange } = drawBound({ bound: 2 });
    click(container.querySelector("[data-testid='workflow-permission-settings-bound-increase']")!);
    expect(onChange).toHaveBeenCalledWith(3);
    click(container.querySelector("[data-testid='workflow-permission-settings-bound-decrease']")!);
    expect(onChange).toHaveBeenCalledWith(1);
    const atOne = drawBound({ bound: 1 });
    expect(
      (
        atOne.container.querySelector(
          "[data-testid='workflow-permission-settings-bound-decrease']",
        ) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    expect(
      (
        atOne.container.querySelector(
          "[data-testid='workflow-permission-settings-bound-increase']",
        ) as HTMLButtonElement
      ).disabled,
    ).toBe(false);
  });

  it("直接敲数字：合法数即时上报（向下取整夹到 ≥1），非法输入被忽略", () => {
    const { container, onChange } = drawBound({ bound: 4 });
    const input = inputOf(container, "workflow-permission-settings-bound-value");
    typeInto(input, "7");
    expect(onChange).toHaveBeenCalledWith(7);
    onChange.mockClear();
    typeInto(input, "abc");
    expect(onChange).not.toHaveBeenCalled();
    typeInto(input, "0");
    expect(onChange).toHaveBeenCalledWith(1);
  });

  it("changed 时出现「原为 initial ↺」，点恢复钮回起点；disabled 时步进器全禁用", () => {
    const { container, onReset } = drawBound({ bound: 4, changed: true, initial: 13 });
    expect(
      container.querySelector("[data-testid='workflow-permission-settings-bound-was']")
        ?.textContent,
    ).toContain("原为 13");
    click(container.querySelector("[data-testid='workflow-permission-settings-bound-reset']")!);
    expect(onReset).toHaveBeenCalledTimes(1);
    const disabled = drawBound({ disabled: true, changed: true });
    expect(
      (
        disabled.container.querySelector(
          "[data-testid='workflow-permission-settings-bound-increase']",
        ) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    expect(inputOf(disabled.container, "workflow-permission-settings-bound-value").disabled).toBe(
      true,
    );
  });
});

describe("WorkflowAskWasTail", () => {
  it("画「原为 value」并给恢复按钮（aria-label 与 title 都是恢复原值）", () => {
    const onReset = vi.fn();
    const { container } = render(
      intl(<WorkflowAskWasTail disabled={false} onReset={onReset} testId="x" value="旧模型" />),
    );
    expect(container.querySelector("[data-testid='x-was']")?.textContent).toContain("旧模型");
    const reset = container.querySelector("[data-testid='x-reset']")!;
    expect(reset.getAttribute("aria-label")).toBe("恢复原值");
    click(reset);
    expect(onReset).toHaveBeenCalledTimes(1);
  });
});

describe("WorkflowRunSettingsBoundField 弹层并发字段", () => {
  function drawField(over: Partial<Parameters<typeof WorkflowRunSettingsBoundField>[0]> = {}) {
    const onChange = vi.fn();
    const view = render(
      intl(
        <WorkflowRunSettingsBoundField
          bound={4}
          defaultConcurrency={13}
          disabled={false}
          onChange={onChange}
          {...over}
        />,
      ),
    );
    return { ...view, onChange };
  }

  it("提示：停在默认说「= 默认」、偏离说「默认 N」、默认未知时不画提示", () => {
    const at = drawField({ bound: 13 });
    expect(at.container.textContent).toContain("= 默认");
    const off = drawField({ bound: 2 });
    expect(off.container.textContent).toContain("默认 13");
    const unknown = drawField({ defaultConcurrency: undefined });
    const root = unknown.container.querySelector("[data-testid='workflow-run-settings-bound']")!;
    expect(root.textContent).not.toContain("默认");
  });

  it("敲合法数字即时上报；清空后失焦交回默认并发（D 已知停在 D）", () => {
    const { container, onChange } = drawField({});
    const input = inputOf(container, "workflow-run-settings-bound-value");
    typeInto(input, "9");
    expect(onChange).toHaveBeenCalledWith(9);
    onChange.mockClear();
    typeInto(input, "");
    blur(input);
    expect(onChange).toHaveBeenCalledWith(13);
  });

  it("默认未知时清空失焦交回「无自设界」（null）", () => {
    const { container, onChange } = drawField({ defaultConcurrency: undefined });
    const input = inputOf(container, "workflow-run-settings-bound-value");
    typeInto(input, "");
    blur(input);
    expect(onChange).toHaveBeenCalledWith(null);
  });

  it("步进：减到 1 禁用，bound=null 时增减都禁用、输入框空", () => {
    const atOne = drawField({ bound: 1 });
    expect(
      (
        atOne.container.querySelector(
          "[data-testid='workflow-run-settings-bound-decrease']",
        ) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    const none = drawField({ bound: null });
    expect(
      (
        none.container.querySelector(
          "[data-testid='workflow-run-settings-bound-increase']",
        ) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    expect(inputOf(none.container, "workflow-run-settings-bound-value").value).toBe("");
  });

  it("外部 bound 变化时输入框文本跟随（不硬弹回旧值）", () => {
    const view = drawField({ bound: 4 });
    const input = inputOf(view.container, "workflow-run-settings-bound-value");
    expect(input.value).toBe("4");
    view.rerender(
      intl(
        <WorkflowRunSettingsBoundField
          bound={8}
          defaultConcurrency={13}
          disabled={false}
          onChange={vi.fn()}
        />,
      ),
    );
    expect(inputOf(view.container, "workflow-run-settings-bound-value").value).toBe("8");
  });
});

describe("WorkflowRunSettingsModelField 弹层模型字段", () => {
  const leadingItem = {
    key: "session",
    value: "workflow-settings:session-model",
    name: "会话模型名",
    badgeLabel: "会话",
  };

  it("noCatalog 时整格退成一句话、没有选择触发器（上限仍可调是在表单层的事）", () => {
    const { container } = render(
      intl(
        <WorkflowRunSettingsModelField
          disabled={false}
          groups={[]}
          leadingItem={leadingItem}
          noCatalog
          onLevelChange={vi.fn()}
          onValueChange={vi.fn()}
          thoughtOption={null}
          triggerLabel="会话模型名"
          value="workflow-settings:session-model"
        />,
      ),
    );
    expect(container.querySelector("[data-testid='workflow-run-settings-model']")).not.toBeNull();
    expect(
      container.querySelector("[data-testid='workflow-run-settings-model-trigger']"),
    ).toBeNull();
    expect(container.textContent).toContain("没有可选的模型目录");
  });

  it("有目录时触发器显示当前模型名；warning 徽标挂「不可用」；disabled 时触发器禁用", () => {
    const { container } = render(
      intl(
        <WorkflowRunSettingsModelField
          badge={{ text: "不可用", tone: "warning" }}
          disabled
          groups={[]}
          leadingItem={leadingItem}
          noCatalog={false}
          onLevelChange={vi.fn()}
          onValueChange={vi.fn()}
          thoughtOption={null}
          triggerLabel="已删的模型"
          value="custom:provider/model-x"
        />,
      ),
    );
    const trigger = container.querySelector(
      "[data-testid='workflow-run-settings-model-trigger']",
    ) as HTMLButtonElement;
    expect(trigger).not.toBeNull();
    expect(trigger.textContent).toContain("已删的模型");
    expect(trigger.disabled).toBe(true);
    expect(
      container.querySelector("[data-testid='workflow-run-settings-model-badge']")?.textContent,
    ).toContain("不可用");
  });
});

describe("WorkflowSettingsChangeRow 设置轮记录行", () => {
  it("模型与上限都改了：种类词在前、两段在后、时刻在末尾，各段以 · 相隔", () => {
    const { container } = render(
      intl(
        <WorkflowSettingsChangeRow
          amend={{
            subagentModel: { to: "zhipu/glm-5" },
            maxConcurrency: { to: 4 },
            ceiling: 13,
          }}
          at={new Date(2026, 0, 2, 9, 30).getTime()}
        />,
      ),
    );
    const text = container.querySelector(
      "[data-testid='workflow-settings-change-row']",
    )?.textContent;
    expect(text).toContain("已调整设置");
    expect(text).toContain("子代理改用");
    expect(text).toContain("glm-5");
    expect(text).toContain("最多 4 个同时运行");
    expect(text).toContain("09:30");
  });

  it("providerName 在场时模型名拼出 provider 人话名；缺席退回裸 modelId", () => {
    const withName = render(
      intl(
        <WorkflowSettingsChangeRow
          amend={{ subagentModel: { to: "uuid-provider/model-x" } }}
          providerName={(id) => (id === "uuid-provider" ? "智谱" : undefined)}
        />,
      ),
    );
    expect(withName.container.textContent).toContain("智谱");
    const bare = render(
      intl(
        <WorkflowSettingsChangeRow amend={{ subagentModel: { to: "some-provider/model-x" } }} />,
      ),
    );
    // 没有 providerName 时退回裸 modelId——canonical 里的 providerId 永远不上屏
    expect(bare.container.textContent).toContain("子代理改用 model-x");
    expect(bare.container.textContent).not.toContain("some-provider");
  });

  it("改回会话模型与上限恢复为默认各说各的话；没给 at 时没有时刻段", () => {
    const { container } = render(
      intl(
        <WorkflowSettingsChangeRow
          amend={{
            subagentModel: {},
            maxConcurrency: { to: 13 },
            ceiling: 13,
          }}
        />,
      ),
    );
    expect(container.textContent).toContain("子代理改回会话模型");
    expect(container.textContent).toContain("上限恢复为默认");
    expect(container.textContent).not.toMatch(/\d{2}:\d{2}/);
  });

  it("只有上限改了时模型段缺席（只有改过的设置在场）", () => {
    const { container } = render(
      intl(
        <WorkflowSettingsChangeRow amend={{ maxConcurrency: { from: 13, to: 2 }, ceiling: 13 }} />,
      ),
    );
    expect(container.textContent).not.toContain("子代理改");
    expect(container.textContent).toContain("最多 2 个同时运行");
  });
});
