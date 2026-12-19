// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "../support/render.js";
import { encodeCustomModelValue } from "../../../packages/ui/src/lib/zcodeCustomModelValue.js";
import type {
  WorkflowSettingsModelFace,
  WorkflowSettingsModelScope,
} from "../../../packages/ui/src/components/workflow-timeline/useWorkflowSettingsModelChoices.js";
import { useWorkflowSettingsModelChoices } from "../../../packages/ui/src/components/workflow-timeline/useWorkflowSettingsModelChoices.js";
import type { WorkflowRunSettingsModel } from "../../../packages/ui/src/components/workflow-timeline/workflowRunSettings.js";

const SESSION_VALUE = "workflow-settings:session-model";
const FALLBACK_NAME = "chat.toolCall.workflow.run.settings.model.sessionFallback";

interface Choices {
  loading: boolean;
  catalogFailed: boolean;
  noCatalog: boolean;
  groups: unknown[];
  providerName: (providerId: string) => string | undefined;
  sessionBadge: string;
  sessionModelItem: { key: string; value: string; name: string; badgeLabel: string };
  sessionModelName: string;
  describe: (model: WorkflowRunSettingsModel) => WorkflowSettingsModelFace;
  pick: (value: string, current: WorkflowRunSettingsModel) => WorkflowRunSettingsModel;
}

const hoisted = vi.hoisted(() => ({
  catalogState: { status: "loading" } as unknown,
  intl: {
    formatMessage: (descriptor: { id: string }, values?: Record<string, string | number>) =>
      values === undefined
        ? descriptor.id
        : `${descriptor.id}#${Object.entries(values)
            .map(([k, v]) => `${k}=${v}`)
            .join(",")}`,
  },
  buildGroups: vi.fn((..._args: unknown[]): unknown[] => []),
  resolveThought: vi.fn((..._args: unknown[]): unknown => null),
  complete: vi.fn((..._args: unknown[]): unknown => undefined),
}));

vi.mock("@/hooks/useModelSelectionView.js", () => ({
  useModelSelectionView: () => ({ state: hoisted.catalogState }),
}));
vi.mock("@/i18n/IntlProvider.js", () => ({
  useZCodeIntl: () => ({ intl: hoisted.intl }),
}));
vi.mock("@/lib/modelSelectionGroups.js", () => ({
  buildRegistryModelSelectGroups: (...args: unknown[]) => hoisted.buildGroups(...args),
}));
vi.mock("@/lib/modelThoughtOption.js", () => ({
  resolveModelThoughtOption: (...args: unknown[]) => hoisted.resolveThought(...args),
}));
vi.mock("@/lib/modelSelection/index.js", () => ({
  completeNewModelSelection: (...args: unknown[]) => hoisted.complete(...args),
}));

const VIEW = {
  providers: [
    { providerId: "prov", providerName: "Prov" },
    { providerId: "other", providerName: "Other" },
  ],
};

function probe(scope: WorkflowSettingsModelScope) {
  let captured: Choices | undefined;
  function Probe({ scope: s }: { scope: WorkflowSettingsModelScope }) {
    captured = useWorkflowSettingsModelChoices(s) as unknown as Choices;
    return null;
  }
  const rendered = render(<Probe scope={scope} />);
  return { ...rendered, Probe, get: () => captured! };
}

beforeEach(() => {
  hoisted.buildGroups.mockClear();
  hoisted.buildGroups.mockImplementation((..._args: unknown[]) => []);
  hoisted.resolveThought.mockClear();
  hoisted.resolveThought.mockImplementation(() => null);
  hoisted.complete.mockClear();
  hoisted.complete.mockImplementation(() => undefined);
  hoisted.catalogState = { status: "loading" };
});

describe("useWorkflowSettingsModelChoices：目录状态", () => {
  it("loading：字段禁用态，组为空；会话项只有兜底名；describe/pick 仍可用（无档位）", () => {
    const { get } = probe({ workspacePath: "/ws" });
    const choices = get();
    expect(choices.loading).toBe(true);
    expect(choices.catalogFailed).toBe(false);
    expect(choices.noCatalog).toBe(false);
    expect(choices.groups).toEqual([]);
    expect(choices.sessionModelName).toBe(FALLBACK_NAME);
    expect(choices.sessionBadge).toBe("chat.toolCall.workflow.run.settings.model.session");
    expect(choices.sessionModelItem).toEqual({
      key: "workflow-settings:session-model",
      value: SESSION_VALUE,
      name: FALLBACK_NAME,
      badgeLabel: "chat.toolCall.workflow.run.settings.model.session",
    });
    expect(choices.describe({ kind: "session" })).toEqual({
      value: SESSION_VALUE,
      triggerLabel: FALLBACK_NAME,
      unavailable: false,
      thoughtOption: null,
    });
    expect(
      choices.describe({ kind: "model", providerId: "prov", modelId: "model", level: "high" }),
    ).toEqual({
      value: encodeCustomModelValue("prov", "model"),
      triggerLabel: "model",
      unavailable: false,
      thoughtOption: null,
    });
    expect(
      choices.pick(SESSION_VALUE, { kind: "model", providerId: "prov", modelId: "model" }),
    ).toEqual({
      kind: "session",
    });
    expect(choices.pick(encodeCustomModelValue("prov", "model"), { kind: "session" })).toEqual({
      kind: "model",
      providerId: "prov",
      modelId: "model",
    });
    expect(hoisted.complete).not.toHaveBeenCalled();
  });

  it("unavailable 按加载中处理；error 是 catalogFailed 且不再 loading", () => {
    hoisted.catalogState = { status: "unavailable" };
    expect(probe({ workspacePath: "/ws" }).get().loading).toBe(true);
    expect(probe({ workspacePath: "/ws" }).get().catalogFailed).toBe(false);

    hoisted.catalogState = { status: "error", error: new Error("boom") };
    const failed = probe({ workspacePath: "/ws" }).get();
    expect(failed.loading).toBe(false);
    expect(failed.catalogFailed).toBe(true);
    expect(failed.groups).toEqual([]);
    expect(failed.noCatalog).toBe(false);
  });
});

describe("useWorkflowSettingsModelChoices：ready 目录", () => {
  function ready(groups: unknown[]) {
    hoisted.catalogState = { status: "ready", view: VIEW };
    hoisted.buildGroups.mockImplementation(() => groups);
    return probe({
      workspacePath: "/ws",
      sessionModel: { providerId: "prov", modelId: "session-model" },
    });
  }

  it("组装时徽标文案走注入 format；providerName 查表；会话名拼 provider 显示名", () => {
    const { get } = ready([{ key: "g", items: [] }]);
    const choices = get();
    expect(choices.loading).toBe(false);
    expect(choices.catalogFailed).toBe(false);
    expect(choices.noCatalog).toBe(false);
    expect(hoisted.buildGroups).toHaveBeenCalledWith(expect.anything(), VIEW, {
      apiKeyBadgeLabel: "settings.modelProvider.connectionMode.apiKeyBadge",
      codingPlanBadgeLabel: "settings.modelProvider.connectionMode.codingPlanBadge",
      startPlanLabel: "settings.modelProvider.connectionMode.startPlan",
      startPlanBadgeLabel: "settings.modelProvider.connectionMode.startPlanBadge",
      teamPlanBadgeLabel: "settings.modelProvider.connectionMode.teamPlanBadge",
    });
    expect(choices.providerName("prov")).toBe("Prov");
    expect(choices.providerName("missing")).toBeUndefined();
    expect(choices.sessionModelName).toBe("Prov/session-model");
    expect(choices.sessionModelItem.name).toBe("Prov/session-model");
    expect(choices.describe({ kind: "session" }).triggerLabel).toBe("Prov/session-model");
  });

  it("describe 已列出的模型：triggerLabel 拼显示名，thoughtOption 带当前档查询", () => {
    const thought = { id: "opt-high" };
    hoisted.resolveThought.mockImplementation(() => thought);
    const listed = encodeCustomModelValue("prov", "model");
    const { get } = ready([{ key: "g", items: [{ key: "k", value: listed, name: "x" }] }]);
    const face = get().describe({
      kind: "model",
      providerId: "prov",
      modelId: "model",
      level: "high",
    });
    expect(face).toEqual({
      value: listed,
      triggerLabel: "Prov/model",
      unavailable: false,
      thoughtOption: thought,
    });
    expect(hoisted.resolveThought).toHaveBeenCalledWith(
      expect.objectContaining({
        modelSelectionView: VIEW,
        providerId: "prov",
        modelId: "model",
        currentValue: "high",
      }),
    );
  });

  it("describe 清单里找不到的模型：unavailable=true 且不给思考档（点下去也只会失败）", () => {
    hoisted.resolveThought.mockImplementation(() => ({ id: "should-not-use" }));
    const listed = encodeCustomModelValue("prov", "model");
    const { get } = ready([{ key: "g", items: [{ key: "k", value: listed, name: "x" }] }]);
    const face = get().describe({ kind: "model", providerId: "gone", modelId: "old" });
    expect(face.unavailable).toBe(true);
    expect(face.thoughtOption).toBeNull();
    expect(face.triggerLabel).toBe("old");
    expect(hoisted.resolveThought).not.toHaveBeenCalled();
  });

  it("目录读好但一个模型都没有：noCatalog=true，此时 describe 不判 unavailable", () => {
    hoisted.resolveThought.mockImplementation(() => ({ id: "opt" }));
    const { get } = ready([]);
    const choices = get();
    expect(choices.noCatalog).toBe(true);
    const face = choices.describe({ kind: "model", providerId: "prov", modelId: "model" });
    expect(face.unavailable).toBe(false);
  });

  it("pick 换模型取注册表默认档；同模型保留当前档且不查默认；回会话模型", () => {
    hoisted.complete.mockImplementation((...args: unknown[]) => {
      const picked = args[1] as { providerId: string; modelId: string };
      return {
        providerId: picked.providerId,
        modelId: picked.modelId,
        options: { reasoningLevel: "low" },
      };
    });
    const listed = encodeCustomModelValue("prov", "model");
    const { get } = ready([{ key: "g", items: [{ key: "k", value: listed, name: "x" }] }]);
    const choices = get();
    expect(choices.pick(listed, { kind: "session" })).toEqual({
      kind: "model",
      providerId: "prov",
      modelId: "model",
      level: "low",
    });
    expect(hoisted.complete).toHaveBeenCalledTimes(1);

    expect(
      choices.pick(listed, { kind: "model", providerId: "prov", modelId: "model", level: "high" }),
    ).toEqual({ kind: "model", providerId: "prov", modelId: "model", level: "high" });
    expect(hoisted.complete).toHaveBeenCalledTimes(1);

    expect(
      choices.pick(SESSION_VALUE, { kind: "model", providerId: "prov", modelId: "model" }),
    ).toEqual({
      kind: "session",
    });
  });

  it("会话模型缺席时会话名只用兜底词；providerName 恰是 id 时拼接结果照旧（走 formatProviderModelLabel）", () => {
    hoisted.catalogState = {
      status: "ready",
      view: { providers: [{ providerId: "prov", providerName: "prov" }] },
    };
    hoisted.buildGroups.mockImplementation(() => []);
    const { get } = probe({
      workspacePath: "/ws",
      sessionModel: { providerId: "prov", modelId: "m" },
    });
    expect(get().sessionModelName).toBe("prov/m");
  });

  it("同 scope 重渲染时 describe/pick/会话项引用稳定（下游 memo 组件不白渲染）", () => {
    const p = ready([{ key: "g", items: [] }]);
    const first = p.get();
    p.rerender(
      <p.Probe
        scope={{
          workspacePath: "/ws",
          sessionModel: { providerId: "prov", modelId: "session-model" },
        }}
      />,
    );
    const second = p.get();
    expect(second.describe).toBe(first.describe);
    expect(second.pick).toBe(first.pick);
    expect(second.sessionModelItem).toBe(first.sessionModelItem);
  });
});
