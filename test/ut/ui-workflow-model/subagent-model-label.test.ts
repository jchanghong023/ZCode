// @vitest-environment jsdom
import { describe, expect, it } from "bun:test";
import {
  describeWorkflowSubagentModel,
  workflowSubagentModelCardLabel,
  workflowSubagentModelText,
  workflowSubagentModelTooltip,
  type WorkflowSubagentModelDeps,
} from "../../../packages/ui/src/components/workflow-timeline/subagent-model-label.js";
import { fakeFormatMessage } from "./fixtures.js";

const deps = (over: Partial<WorkflowSubagentModelDeps> = {}): WorkflowSubagentModelDeps => ({
  formatMessage: fakeFormatMessage,
  ...over,
});

describe("describeWorkflowSubagentModel", () => {
  it("规范串解析：provider 名拼进标签，档位走思考词表 key", () => {
    const label = describeWorkflowSubagentModel(
      "prov/model$high",
      deps({ providerName: (id) => (id === "prov" ? "Prov" : undefined) }),
    );
    expect(label).toEqual({
      canonical: "prov/model$high",
      level: "chat.toolbar.thoughtLevel.value.high",
      name: "Prov/model",
    });
  });

  it("没有档位时 label 没有 level 键", () => {
    const label = describeWorkflowSubagentModel("prov/model", deps());
    expect(label).toEqual({ canonical: "prov/model", name: "model" });
    expect("level" in label).toBe(false);
  });

  it("providerName 缺席或恰是 providerId 时都不显示 provider id", () => {
    expect(describeWorkflowSubagentModel("prov/model", deps()).name).toBe("model");
    expect(
      describeWorkflowSubagentModel("prov/model", deps({ providerName: (id) => id })).name,
    ).toBe("model");
    // providerName trim 后恰是 providerId（清单拿 id 充名）同样视为没给名字。
    expect(
      describeWorkflowSubagentModel("prov/model", deps({ providerName: () => " prov " })).name,
    ).toBe("model");
    expect(
      describeWorkflowSubagentModel("prov/model", deps({ providerName: () => "  " })).name,
    ).toBe("model");
  });

  it("未知档位原样显示（provider 自定义档名）；已知档位大小写不敏感", () => {
    expect(describeWorkflowSubagentModel("prov/model$turbo", deps()).level).toBe("turbo");
    expect(describeWorkflowSubagentModel("prov/model$HIGH", deps()).level).toBe(
      "chat.toolbar.thoughtLevel.value.high",
    );
  });

  it("两边空白被 trim，canonical 存 trim 后的串", () => {
    const label = describeWorkflowSubagentModel("  prov/model$low  ", deps());
    expect(label.canonical).toBe("prov/model$low");
    expect(label.level).toBe("chat.toolbar.thoughtLevel.value.low");
  });

  it("解析失败退回裸名：砍 provider 前缀与 $level 后缀，都砍空了就用原串", () => {
    const cases: [string, string][] = [
      ["modelonly", "modelonly"],
      ["prov/", "prov/"],
      ["/model", "/model"],
      ["prov/$high", "$high"],
      ["$high", "$high"],
      ["", ""],
    ];
    for (const [canonical, name] of cases) {
      expect(describeWorkflowSubagentModel(canonical, deps())).toEqual({ canonical, name });
    }
  });
});

describe("workflowSubagentModelText / Tooltip / CardLabel", () => {
  it("没有档位时 text 就是模型名本身（不调 withLevel）", () => {
    const label = describeWorkflowSubagentModel("prov/model", deps());
    expect(workflowSubagentModelText(fakeFormatMessage, label)).toBe("model");
  });

  it("有档位时走 withLevel 句子", () => {
    const label = describeWorkflowSubagentModel("prov/model$high", deps());
    expect(workflowSubagentModelText(fakeFormatMessage, label)).toBe(
      "chat.toolCall.workflow.subagentModel.withLevel#level=chat.toolbar.thoughtLevel.value.high,model=model",
    );
  });

  it("tooltip = 解释句 + 换行 + 规范串（规范串只在这里出现）", () => {
    const label = describeWorkflowSubagentModel("prov/model$turbo", deps());
    expect(workflowSubagentModelTooltip(fakeFormatMessage, label)).toBe(
      "chat.toolCall.workflow.subagentModel.tooltip#model=chat.toolCall.workflow.subagentModel.withLevel#level=turbo,model=model\nprov/model$turbo",
    );
  });

  it("cardLabel：undefined 缺席；有值时 name 只给名字、title 给完整 tooltip", () => {
    expect(workflowSubagentModelCardLabel(undefined, deps())).toBeUndefined();
    const card = workflowSubagentModelCardLabel(
      "prov/model$high",
      deps({ providerName: () => "Prov" }),
    );
    expect(card?.name).toBe("Prov/model");
    expect(card?.title).toContain("prov/model$high");
    expect(card?.title).toContain("Prov/model");
  });

  it("cardLabel 空串不是缺席：给出空名字与只有换行的 tooltip", () => {
    const card = workflowSubagentModelCardLabel("", deps());
    expect(card).toEqual({
      name: "",
      title: "chat.toolCall.workflow.subagentModel.tooltip#model=\n",
    });
  });
});
