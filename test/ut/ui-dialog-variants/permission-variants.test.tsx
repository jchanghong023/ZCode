// @vitest-environment jsdom
import { act, type ComponentProps } from "react";
import { afterEach, expect, it, vi } from "bun:test";
import type {
  ZCodePermissionOption,
  ZCodePermissionRequest,
} from "../../../packages/shared/src/zcode-task-types-core.js";
import type {
  IServiceAccessor,
  WebModelSelectionView,
} from "../../../packages/services/src/index.js";
import type { IPlatformService } from "../../../packages/shared/src/index.js";
import { ConfirmDialogHost } from "../../../packages/ui/src/ConfirmDialog.js";
import { TooltipProvider } from "../../../packages/ui/src/components/ui/tooltip.js";
import { PlatformProvider } from "../../../packages/ui/src/hooks/usePlatform.js";
import { PermissionDialog } from "../../../packages/ui/src/PermissionDialog.js";
import { ServiceProvider } from "../../../packages/ui/src/hooks/useServices.js";
import { ZCodeIntlProvider } from "../../../packages/ui/src/i18n/IntlProvider.js";
import { render } from "../support/render.js";
import { button, click, element, focus, frame, key, typeValue, useFrameClock } from "./dom.js";

const allow: ZCodePermissionOption = {
  optionId: "approve-call",
  name: "Allow",
  kind: "allow_once",
  response: { decision: "allow" },
};
const deny: ZCodePermissionOption = {
  optionId: "deny-call",
  name: "Deny",
  kind: "reject_once",
  response: { decision: "deny" },
};
const denyAlways: ZCodePermissionOption = {
  optionId: "deny-recurring",
  name: "Always deny",
  kind: "reject_always",
  response: { decision: "deny" },
};
const switchMode: ZCodePermissionOption = {
  optionId: "fullAccess",
  name: "Full access",
  kind: "allow_always",
  response: { decision: "allow" },
};
const allowSession: ZCodePermissionOption = {
  optionId: "allow-session",
  name: "Always allow in this session",
  kind: "allow_always",
  response: { decision: "allow" },
};

type DialogProps = ComponentProps<typeof PermissionDialog>;

function request(patch: Partial<ZCodePermissionRequest> = {}): ZCodePermissionRequest {
  return {
    type: "permission_request",
    taskId: "task-8",
    traceId: "trace-3",
    requestId: "permission-9",
    kind: "customOperation",
    description: "",
    raw: null,
    options: [allow, deny],
    ...patch,
  };
}

function mount(
  initial: ZCodePermissionRequest,
  props: Partial<DialogProps> = {},
  services?: IServiceAccessor,
) {
  const respond = vi.fn<DialogProps["onRespond"]>();
  const writeClipboardText = vi.fn<IPlatformService["writeClipboardText"]>();
  const platform: IPlatformService = {
    saveFile: async () => {
      throw new Error("Unexpected file save");
    },
    downloadPublishedFile: async () => {
      throw new Error("Unexpected download");
    },
    writeClipboardText,
    changeInterfaceZoom: () => {
      throw new Error("Unexpected zoom change");
    },
    openExternal: () => {
      throw new Error("Unexpected navigation");
    },
    reportTelemetryEvent: async () => {},
    reportArmsCustomEvent: async () => {},
  };
  function tree(current: ZCodePermissionRequest) {
    const children = (
      <TooltipProvider>
        <PermissionDialog
          workspacePath="/project"
          onRespond={respond}
          {...props}
          request={current}
        />
        <ConfirmDialogHost />
      </TooltipProvider>
    );
    return (
      <ZCodeIntlProvider>
        <PlatformProvider platform={platform}>
          {services ? <ServiceProvider services={services}>{children}</ServiceProvider> : children}
        </PlatformProvider>
      </ZCodeIntlProvider>
    );
  }
  const view = render(tree(initial));
  return {
    root: view.container,
    respond,
    update: (current: ZCodePermissionRequest) => view.rerender(tree(current)),
  };
}

function option(root: ParentNode, kind: string): HTMLButtonElement {
  return element(root, `[role=option][data-permission-option-kind=${kind}]`);
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("区分单次拒绝与始终拒绝，把拒绝理由交给所选的持久拒绝项", () => {
  const { root, respond } = mount(request({ options: [denyAlways, deny, allow], freeText: true }));
  const permanent = option(root, "rejectAlways");
  expect(permanent.getAttribute("aria-label")).toBe("始终拒绝");
  expect(permanent.textContent).toContain("后续相同权限请求也会直接拒绝");
  typeValue(element(root, "textarea"), "  此操作不符合访问策略  ");
  click(permanent);
  expect(permanent.getAttribute("aria-selected")).toBe("true");
  expect(respond).not.toHaveBeenCalled();
  key(permanent, "Enter");
  expect(respond.mock.calls).toEqual([["permission-9", denyAlways, "此操作不符合访问策略"]]);
});

it("数字键只进入反馈行，反馈行可键盘退出、折返且不丢未发送的草稿", () => {
  useFrameClock();
  const { root, respond } = mount(request({ freeText: true }));
  const first = option(root, "allowOnce");
  const last = option(root, "rejectOnce");
  const input = element<HTMLTextAreaElement>(root, "textarea");
  frame();
  expect(document.activeElement).toBe(first);
  key(first, "3");
  frame();
  expect(document.activeElement).toBe(input);
  expect(button(root, "确认").disabled).toBe(true);
  typeValue(input, "  先补充验收条件  ");
  key(input, "Tab", { shiftKey: true });
  frame();
  expect(document.activeElement).toBe(last);
  key(last, "Tab");
  frame();
  expect(document.activeElement).toBe(input);
  key(input, "ArrowDown");
  frame();
  expect(document.activeElement).toBe(first);
  key(first, "Tab", { shiftKey: true });
  frame();
  expect(document.activeElement).toBe(input);
  key(input, "Escape");
  expect(document.activeElement).not.toBe(input);
  expect(respond).not.toHaveBeenCalled();
  click(element(input.parentElement ?? root, "span"));
  expect(document.activeElement).toBe(input);
  click(button(root, "确认"));
  expect(respond.mock.calls).toEqual([["permission-9", deny, "先补充验收条件"]]);
});

it("不存在的快捷项不抢按键，也不改变当前可确认的授权", () => {
  const { root, respond } = mount(request({ options: [allow] }));
  const first = option(root, "allowOnce");
  expect(key(first, "3")).toBe(false);
  expect(respond).not.toHaveBeenCalled();
  click(button(root, "确认"));
  expect(respond.mock.calls).toEqual([["permission-9", allow, undefined]]);
});

it.each([
  {
    kind: "Write",
    raw: { input: { file_path: "/project/release-notes.md" } },
    summary: "release-notes.md",
  },
  {
    kind: "Skill",
    raw: { input: { skill: "release-review", args: "--draft" } },
    summary: "release-review",
  },
  {
    kind: "WebFetch",
    raw: { input: { url: "https://example.test/release", prompt: "读取变更摘要" } },
    summary: "https://example.test/release",
    absent: "读取变更摘要",
  },
  {
    kind: "WebSearch",
    raw: { input: { query: "release policy" } },
    summary: "查找 release policy",
  },
  {
    kind: "other",
    raw: {
      tool_name: "mcp__inventory__read",
      reason: "需要查询库存",
      input: { internalPayload: "not user facing" },
    },
    summary: "mcp__inventory__read",
    absent: "internalPayload",
    reason: "需要查询库存",
  },
  { kind: "mcp__inventory__read", raw: null, summary: "mcp__inventory__read" },
])("展示 $summary 的待审批预览而不声称已执行", ({ kind, raw, summary, absent, reason }) => {
  const { root, respond } = mount(request({ kind, raw }));
  expect(root.textContent).toContain("等待确认");
  expect(root.textContent).toContain(summary);
  expect(root.textContent).not.toContain("没有输出");
  if (absent) expect(root.textContent).not.toContain(absent);
  if (reason) expect(root.textContent).toContain(reason);
  expect(respond).not.toHaveBeenCalled();
  click(option(root, "allowOnce"));
  expect(respond.mock.calls).toEqual([["permission-9", allow, undefined]]);
});

it("保存前可从第一项反向进入脚本开关查看脚本，不会误提交保存", () => {
  const script = "console.log('inventory-preview');";
  const { root, respond } = mount(
    request({
      kind: "SaveWorkflow",
      raw: { name: "库存汇总", path: "/project/workflows/inventory.ts", script },
    }),
  );
  const first = option(root, "allowOnce");
  const disclosure = button(root, "显示完整脚本");
  expect(disclosure.getAttribute("aria-expanded")).toBe("false");
  focus(first);
  expect(key(first, "Tab", { shiftKey: true })).toBe(true);
  expect(document.activeElement).toBe(disclosure);
  click(disclosure);
  expect(disclosure.getAttribute("aria-expanded")).toBe("true");
  const disclosureId = disclosure.getAttribute("aria-controls");
  const panel = document.getElementById(disclosureId ?? "");
  expect(panel?.getAttribute("data-state")).toBe("open");
  expect(button(root, "收起完整脚本")).toBe(disclosure);
  expect(respond).not.toHaveBeenCalled();
});

it("模式选择器可双向键盘穿行；改选全量模式只选中该项，不提前授权", async () => {
  useFrameClock();
  const { root, respond } = mount(request({ options: [allow, switchMode, deny] }), {
    modeSwitch: "choose",
  });
  const row = element<HTMLButtonElement>(root, '[data-testid="permission-allow-switch"]');
  const picker = element<HTMLButtonElement>(root, '[data-testid="permission-target-picker"]');
  const reject = option(root, "rejectOnce");
  frame();
  focus(row);
  expect(key(row, "Tab")).toBe(true);
  expect(document.activeElement).toBe(picker);
  expect(key(picker, "Tab", { shiftKey: true })).toBe(true);
  expect(document.activeElement).toBe(row);
  key(row, "Tab");
  expect(key(picker, "Tab")).toBe(true);
  expect(document.activeElement).toBe(reject);
  focus(picker);
  key(picker, "Enter");
  click(element(document.body, '[role="menuitemradio"][data-testid="permission-target-yolo"]'));
  expect(row.getAttribute("aria-selected")).toBe("true");
  expect(respond).not.toHaveBeenCalled();
  expect(document.body.querySelector('[data-testid="yolo-confirmation-dialog"]')).toBeNull();
  click(button(root, "确认"));
  const risk = element(document.body, '[data-testid="yolo-confirmation-risk"]');
  const proceed = element<HTMLButtonElement>(
    document.body,
    '[data-testid="yolo-confirmation-confirm"]',
  );
  expect(proceed.disabled).toBe(true);
  click(risk);
  await act(async () => proceed.click());
  expect(respond.mock.calls).toEqual([["permission-9", switchMode, undefined]]);
});

it("模式选择器在授权列表末尾时正向 Tab 交还给浏览器进入确认区", () => {
  const { root, respond } = mount(request({ options: [allow, switchMode] }), {
    modeSwitch: "choose",
  });
  const picker = element(root, '[data-testid="permission-target-picker"]');
  focus(picker);
  expect(key(picker, "Tab")).toBe(false);
  expect(respond).not.toHaveBeenCalled();
});

it("命令预览溢出时首项的反向 Tab 不被选项循环拦截，展开命令也不应答", () => {
  const scrolling = Object.getOwnPropertyDescriptor(Element.prototype, "scrollHeight")?.get;
  vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(function (this: Element) {
    return this.matches('[data-testid="execute-command"]') ? 140 : (scrolling?.call(this) ?? 0);
  });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe(): void {}
      disconnect(): void {}
    },
  );
  const command = "printf '%s\\n' first second third fourth";
  const { root, respond } = mount(request({ kind: "Bash", raw: { input: { command } } }));
  const preview = element(root, '[data-testid="execute-command"]');
  const expand = element(root, "[data-command-preview-toggle]");
  const first = option(root, "allowOnce");
  focus(first);
  expect(key(first, "Tab", { shiftKey: true })).toBe(false);
  expect(expand.getAttribute("aria-expanded")).toBe("false");
  click(expand);
  expect(expand.getAttribute("aria-expanded")).toBe("true");
  expect(preview.tabIndex).toBe(0);
  expect(preview.textContent).toContain(command);
  expect(respond).not.toHaveBeenCalled();
});

const catalog: WebModelSelectionView = {
  revision: 9,
  providers: [
    {
      providerId: "team",
      providerName: "团队模型",
      config: {
        access: { type: "zhipu-account", accountType: "zai", mode: "start-plan", entitled: true },
      },
      models: [
        {
          modelId: "reviewer",
          config: {
            properties: { inputFormat: { supportsImage: false } },
            optionSpecs: { reasoningLevel: { values: ["low", "high"] } },
          },
        },
      ],
    },
  ],
};

function workflow(requestId = "workflow-9", subagentModel = "team/retired$low") {
  return request({
    requestId,
    kind: "CreateWorkflow",
    options: [allow, allowSession, deny],
    raw: {
      name: "库存核对",
      subagent_model: subagentModel,
      max_concurrency: 2,
      adjustable_settings: { subagent_model: true, concurrency_ceiling: 4 },
    },
  });
}

function catalogService(getView: () => Promise<WebModelSelectionView>): IServiceAccessor {
  return { modelSelectionService: { getView } } as IServiceAccessor;
}

async function pickModel(root: ParentNode, name: string): Promise<void> {
  const trigger = element<HTMLButtonElement>(
    root,
    '[data-testid="workflow-permission-settings-model-trigger"]',
  );
  expect(trigger.disabled).toBe(false);
  focus(trigger);
  key(trigger, "Enter");
  const item = element<HTMLElement>(document.body, `[role=menuitemradio] span[title="${name}"]`);
  await act(async () => item.click());
}

it("目录到达后禁用无效模型的全部放行路径；换有效模型后仅放行携带默认思考档", async () => {
  const { promise, resolve } = Promise.withResolvers<WebModelSelectionView>();
  const { root, respond } = mount(
    workflow(),
    { workspaceIdentity: "project-8" },
    catalogService(() => promise),
  );
  const first = option(root, "allowOnce");
  const session = option(root, "allowAlways");
  const reject = option(root, "rejectOnce");
  expect(
    element<HTMLButtonElement>(root, '[data-testid="workflow-permission-settings-model-trigger"]')
      .disabled,
  ).toBe(true);
  await act(async () => resolve(catalog));
  expect(first.getAttribute("aria-disabled")).toBe("true");
  expect(session.getAttribute("aria-disabled")).toBe("true");
  expect(button(root, "确认").disabled).toBe(true);
  expect(root.textContent).toContain("retired");
  expect(
    element(root, '[data-testid="workflow-permission-settings-model-unavailable"]').textContent,
  ).toContain("不可用");
  click(first);
  key(first, "2");
  key(session, "Enter");
  expect(respond).not.toHaveBeenCalled();
  focus(reject);
  expect(button(root, "确认").disabled).toBe(false);

  await pickModel(root, "reviewer");
  expect(first.hasAttribute("aria-disabled")).toBe(false);
  expect(session.hasAttribute("aria-disabled")).toBe(false);
  expect(root.textContent).toContain("reviewer");
  expect(
    root.querySelector('[data-testid="workflow-permission-settings-model-unavailable"]'),
  ).toBeNull();
  focus(first);
  const increase = element(root, '[data-testid="workflow-permission-settings-bound-increase"]');
  expect(key(first, "Tab", { shiftKey: true })).toBe(true);
  expect(document.activeElement).toBe(increase);
  focus(session);
  click(button(root, "确认"));
  expect(respond.mock.calls).toEqual([
    ["workflow-9", allowSession, undefined, { subagent_model: "team/reviewer$high" }],
  ]);
});

it("选回会话模型明确清除旧绑定，替换请求不复用这次模型修改", async () => {
  const { root, respond, update } = mount(
    workflow(),
    {
      workflowSessionModel: { providerId: "team", modelId: "reviewer" },
    },
    catalogService(async () => catalog),
  );
  await act(async () => {});
  await pickModel(root, "团队模型/reviewer");
  click(option(root, "allowOnce"));
  expect(respond.mock.calls).toEqual([["workflow-9", allow, undefined, { subagent_model: null }]]);
  update(workflow("workflow-10", "team/reviewer$low"));
  click(option(root, "allowOnce"));
  expect(respond.mock.calls.at(-1)).toEqual(["workflow-10", allow, undefined]);
});

it("只调整思考档时放行发出新档位，不改模型和并发", async () => {
  const { root, respond } = mount(
    workflow("workflow-thinking", "team/reviewer$high"),
    {},
    catalogService(async () => catalog),
  );
  await act(async () => {});
  const level = element(root, '[data-testid="chat-thought-level-select-trigger"]');
  focus(level);
  key(level, "Enter");
  const low = element(
    document.body,
    '[role="option"][data-testid="chat-thought-level-select-item-low"]',
  );
  await act(async () => low.click());
  expect(root.textContent).toContain("reviewer");
  expect(
    root.querySelector('[data-testid="workflow-permission-settings-model-reset"]'),
  ).not.toBeNull();
  expect(respond).not.toHaveBeenCalled();
  click(option(root, "allowOnce"));
  expect(respond.mock.calls).toEqual([
    ["workflow-thinking", allow, undefined, { subagent_model: "team/reviewer$low" }],
  ]);
});

it("目录读取失败显示原因，不把已配置模型静默替换成会话模型", async () => {
  const { promise, reject } = Promise.withResolvers<WebModelSelectionView>();
  const { root, respond } = mount(
    workflow(),
    {},
    catalogService(() => promise),
  );
  const trigger = '[data-testid="workflow-permission-settings-model-trigger"]';
  expect(element<HTMLButtonElement>(root, trigger).disabled).toBe(true);
  await act(async () => reject(new Error("catalog denied")));
  const modelLine = element(root, '[data-testid="workflow-permission-settings-model"]');
  expect(modelLine.textContent).toContain("模型目录读取失败");
  expect(modelLine.textContent).toContain("retired");
  expect(modelLine.querySelector(trigger)).toBeNull();
  click(option(root, "allowOnce"));
  expect(respond.mock.calls).toEqual([["workflow-9", allow, undefined]]);
});
