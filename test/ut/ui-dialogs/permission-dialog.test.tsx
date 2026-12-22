// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import type {
  ZCodePermissionOption,
  ZCodePermissionRequest,
} from "../../../packages/shared/src/zcode-task-types-core.js";
import { ConfirmDialogHost } from "../../../packages/ui/src/ConfirmDialog.js";
import { ZCodeIntlProvider } from "../../../packages/ui/src/i18n/IntlProvider.js";
import type { IServiceAccessor } from "../../../packages/services/src/index.js";
import { PermissionDialog } from "../../../packages/ui/src/PermissionDialog.js";
import { ServiceProvider } from "../../../packages/ui/src/hooks/useServices.js";
import { useConfirmDialogStore } from "../../../packages/ui/src/store/confirmDialogStore.js";
import { render } from "../support/render.js";

type RespondCall = {
  requestId: string;
  option: ZCodePermissionOption;
  feedback?: string;
  content?: Record<string, unknown>;
};

function optionOf(
  patch: Partial<ZCodePermissionOption> & { optionId: string },
): ZCodePermissionOption {
  return {
    kind: "allow_once",
    name: "Allow",
    response: { decision: "allow" },
    ...patch,
  };
}

const ALLOW = optionOf({ optionId: "allow-once", kind: "allow_once", name: "Allow" });
const ALLOW_ALWAYS = optionOf({
  optionId: "allow-always",
  kind: "allow_always",
  name: "Always allow",
  response: { decision: "allow" },
});
const DENY = optionOf({
  optionId: "deny-once",
  kind: "reject_once",
  name: "Deny",
  response: { decision: "deny" },
});

function requestOf(patch: Partial<ZCodePermissionRequest> = {}): ZCodePermissionRequest {
  return {
    type: "permission_request",
    taskId: "task-1",
    traceId: "trace-1",
    requestId: "req-1",
    description: "执行测试命令",
    kind: "Bash",
    title: "Bash",
    options: [ALLOW, ALLOW_ALWAYS, DENY],
    raw: { input: { command: "npm test" } },
    ...patch,
  };
}

function mount(request: ZCodePermissionRequest, props: Record<string, unknown> = {}) {
  const calls: RespondCall[] = [];
  const view = render(
    <ZCodeIntlProvider>
      <PermissionDialog
        request={request}
        workspacePath="/ws"
        onRespond={(requestId, option, feedback, content) => {
          calls.push({ requestId, option, feedback, content });
        }}
        {...props}
      />
    </ZCodeIntlProvider>,
  );
  return { view, calls };
}

function click(el: Element | null | undefined): void {
  if (!el) throw new Error("点击目标不存在");
  act(() => {
    (el as HTMLElement).click();
  });
}

function keydown(el: Element, init: KeyboardEventInit): void {
  act(() => {
    el.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }));
  });
}

function options(container: ParentNode): HTMLButtonElement[] {
  return [...container.querySelectorAll<HTMLButtonElement>('button[role="option"]')];
}

function optionByKind(container: ParentNode, kind: string): HTMLButtonElement {
  const found = options(container).find(
    (b) => b.getAttribute("data-permission-option-kind") === kind,
  );
  if (!found) throw new Error(`选项不存在: ${kind}`);
  return found;
}

function confirmButton(container: ParentNode): HTMLButtonElement {
  const found = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => b.getAttribute("aria-label") === "确认",
  );
  if (!found) throw new Error("确认按钮不存在");
  return found;
}

function focusOption(container: ParentNode, kind: string): HTMLButtonElement {
  const btn = optionByKind(container, kind);
  act(() => btn.focus());
  return btn;
}

function setTextareaValue(el: HTMLTextAreaElement, value: string): void {
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
    setter?.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function feedbackInput(container: ParentNode): HTMLTextAreaElement {
  const found = container.querySelector<HTMLTextAreaElement>(
    "textarea[data-permission-feedback-option]",
  );
  if (!found) throw new Error("反馈输入框不存在");
  return found;
}

beforeEach(() => {
  useConfirmDialogStore.setState({ pendingRequest: undefined });
  vi.spyOn(console, "error").mockImplementation(() => {});
  // jsdom 没有 ResizeObserver，命令渲染器在挂载测量时会直接引用它。
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    },
  );
});

afterEach(() => {
  useConfirmDialogStore.setState({ pendingRequest: undefined });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("PermissionDialog 选项列表与应答", () => {
  it("按允许一次、始终允许、拒绝的顺序展示带编号与说明的选项", () => {
    const { view } = mount(requestOf({ options: [DENY, ALLOW_ALWAYS, ALLOW] }));
    const rendered = options(view.container);
    expect(rendered.map((b) => b.getAttribute("data-permission-option-kind"))).toEqual([
      "allowOnce",
      "allowAlways",
      "rejectOnce",
    ]);
    expect(rendered[0]?.textContent).toContain("允许");
    expect(rendered[0]?.textContent).toContain("仅允许这一次");
    expect(rendered[1]?.textContent).toContain("始终允许");
    expect(rendered[2]?.textContent).toContain("拒绝");
    expect(view.container.textContent).toContain("需要权限");
  });

  it("点击已选中的第一个选项直接应答允许一次", () => {
    const { view, calls } = mount(requestOf());
    click(options(view.container)[0]);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.requestId).toBe("req-1");
    expect(calls[0]?.option.optionId).toBe("allow-once");
    expect(calls[0]?.feedback).toBeUndefined();
    expect(calls[0]?.content).toBeUndefined();
  });

  it("聚焦第二个选项后点底部确认应答始终允许", () => {
    const { view, calls } = mount(requestOf());
    focusOption(view.container, "allowAlways");
    click(confirmButton(view.container));
    expect(calls).toHaveLength(1);
    expect(calls[0]?.option.optionId).toBe("allow-always");
  });

  it("底部确认在没有任何选项时不可用", () => {
    const { view, calls } = mount(requestOf({ options: [] }));
    expect(options(view.container)).toHaveLength(0);
    expect(confirmButton(view.container).disabled).toBe(true);
    click(confirmButton(view.container));
    expect(calls).toEqual([]);
  });

  it("应答进行中时确认禁用、选项不响应", () => {
    const { view, calls } = mount(requestOf(), { responding: true });
    expect(confirmButton(view.container).disabled).toBe(true);
    click(options(view.container)[0]);
    focusOption(view.container, "rejectOnce");
    click(confirmButton(view.container));
    expect(calls).toEqual([]);
  });

  it("responseError 出现时以警示行展示，清除后消失", () => {
    const { view } = mount(requestOf(), { responseError: "审批未完成，请重试。" });
    const alert = view.container.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("审批未完成，请重试。");
    view.rerender(
      <ZCodeIntlProvider>
        <PermissionDialog request={requestOf()} workspacePath="/ws" onRespond={() => {}} />
      </ZCodeIntlProvider>,
    );
    expect(view.container.querySelector('[role="alert"]')).toBeNull();
  });
});

describe("PermissionDialog 键盘操作", () => {
  it("方向键移动选中项，Enter 应答当前项", () => {
    const { view, calls } = mount(requestOf());
    const first = options(view.container)[0]!;
    act(() => first.focus());
    keydown(first, { key: "ArrowDown" });
    expect(optionByKind(view.container, "allowAlways").getAttribute("aria-selected")).toBe("true");
    keydown(optionByKind(view.container, "allowAlways"), { key: "Enter" });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.option.optionId).toBe("allow-always");
  });

  it("向上越过第一项会绕回最后一项", () => {
    const { view } = mount(requestOf());
    const first = options(view.container)[0]!;
    act(() => first.focus());
    keydown(first, { key: "ArrowUp" });
    expect(optionByKind(view.container, "rejectOnce").getAttribute("aria-selected")).toBe("true");
  });

  it("数字键直接应答对应选项", () => {
    const { view, calls } = mount(requestOf());
    const first = options(view.container)[0]!;
    act(() => first.focus());
    keydown(first, { key: "3" });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.option.optionId).toBe("deny-once");
  });

  it("换请求后选中项与备注草稿归零", () => {
    const { view } = mount(requestOf({ freeText: true }), {});
    focusOption(view.container, "rejectOnce");
    setTextareaValue(feedbackInput(view.container), "草稿备注");
    view.rerender(
      <ZCodeIntlProvider>
        <PermissionDialog
          request={requestOf({ requestId: "req-2", freeText: true })}
          workspacePath="/ws"
          onRespond={() => {}}
        />
      </ZCodeIntlProvider>,
    );
    expect(options(view.container)[0]?.getAttribute("aria-selected")).toBe("true");
    expect(feedbackInput(view.container).value).toBe("");
  });
});

describe("PermissionDialog 反馈行（普通拒绝反馈）", () => {
  it("输入备注后回车以拒绝附备注应答，备注会被 trim", () => {
    const { view, calls } = mount(requestOf({ freeText: true }));
    const input = feedbackInput(view.container);
    act(() => input.focus());
    setTextareaValue(input, "  改用只读方式查  ");
    keydown(input, { key: "Enter" });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.option.optionId).toBe("deny-once");
    expect(calls[0]?.feedback).toBe("改用只读方式查");
  });

  it("Shift+Enter 不提交，多行备注可以写完再提交", () => {
    const { view, calls } = mount(requestOf({ freeText: true }));
    const input = feedbackInput(view.container);
    act(() => input.focus());
    setTextareaValue(input, "第一行");
    keydown(input, { key: "Enter", shiftKey: true });
    expect(calls).toEqual([]);
    setTextareaValue(input, "第一行\n第二行");
    keydown(input, { key: "Enter" });
    expect(calls[0]?.feedback).toBe("第一行\n第二行");
  });

  it("空白备注回车不提交，选中拒绝后点确认也不带空白备注", () => {
    const { view, calls } = mount(requestOf({ freeText: true }));
    const input = feedbackInput(view.container);
    act(() => input.focus());
    setTextareaValue(input, "   ");
    keydown(input, { key: "Enter" });
    expect(calls).toEqual([]);
    expect(confirmButton(view.container).disabled).toBe(true);
    focusOption(view.container, "rejectOnce");
    click(confirmButton(view.container));
    expect(calls).toHaveLength(1);
    expect(calls[0]?.feedback).toBeUndefined();
  });

  it("反馈行聚焦时确认按钮不可用直到有非空备注（以拒绝目标提交）", () => {
    const { view, calls } = mount(requestOf({ freeText: true }));
    const input = feedbackInput(view.container);
    act(() => input.focus());
    expect(confirmButton(view.container).disabled).toBe(true);
    setTextareaValue(input, "请改成先询问");
    expect(confirmButton(view.container).disabled).toBe(false);
    click(confirmButton(view.container));
    expect(calls[0]?.option.optionId).toBe("deny-once");
    expect(calls[0]?.feedback).toBe("请改成先询问");
  });

  it("拒绝选项本身点击时会带上反馈行里的备注", () => {
    const { view, calls } = mount(requestOf({ freeText: true }));
    setTextareaValue(feedbackInput(view.container), "不要删除文件");
    focusOption(view.container, "rejectOnce");
    keydown(optionByKind(view.container, "rejectOnce"), { key: "Enter" });
    expect(calls[0]?.feedback).toBe("不要删除文件");
  });

  it("没有可拒绝选项时即使 freeText 也没有反馈行", () => {
    const { view } = mount(requestOf({ freeText: true, options: [ALLOW] }));
    expect(view.container.querySelector("textarea[data-permission-feedback-option]")).toBeNull();
  });

  it("输入法组词时回车不提交反馈", () => {
    const { view, calls } = mount(requestOf({ freeText: true }));
    const input = feedbackInput(view.container);
    act(() => input.focus());
    setTextareaValue(input, "拼音候选");
    act(() => {
      input.dispatchEvent(new Event("compositionstart", { bubbles: true }));
    });
    keydown(input, { key: "Enter" });
    expect(calls).toEqual([]);
    act(() => {
      input.dispatchEvent(new Event("compositionend", { bubbles: true }));
    });
    keydown(input, { key: "Enter" });
    expect(calls).toHaveLength(1);
  });
});

describe("PermissionDialog 展示理由与选项命名", () => {
  it("用户可读的输入描述作为理由展示，协议通用理由不展示", () => {
    const shown = mount(
      requestOf({ raw: { input: { command: "npm test", description: "运行单元测试" } } }),
    );
    expect(shown.view.container.textContent).toContain("运行单元测试");

    // 通用协议理由放在请求描述里：理由段应抑制它（命令块本身不展示该字符串）。
    const generic = mount(
      requestOf({
        requestId: "req-2",
        description: "High risk tools require explicit approval",
        raw: { input: { command: "rm x" } },
      }),
    );
    expect(generic.view.container.textContent).not.toContain(
      "High risk tools require explicit approval",
    );
    const generic2 = mount(
      requestOf({
        requestId: "req-3",
        description: "Tool has side effects and requires approval",
        raw: { input: { command: "rm y" } },
      }),
    );
    expect(generic2.view.container.textContent).not.toContain(
      "Tool has side effects and requires approval",
    );
  });

  it("没有输入理由时回退到请求描述，空白描述不展示", () => {
    const byDescription = mount(requestOf({ description: "需要访问网络" }));
    expect(byDescription.view.container.textContent).toContain("需要访问网络");
  });

  it("始终允许的命令规则范围展示为前缀且不带 :*，仅限 bash 允许规则", () => {
    const withRules = mount(
      requestOf({
        options: [
          ALLOW,
          optionOf({
            optionId: "allow-always",
            kind: "allow_always",
            name: "Always allow",
            response: {
              decision: "allow",
              permissionUpdates: [
                {
                  type: "addRules",
                  behavior: "allow",
                  rules: [
                    { toolName: "bash", ruleContent: "npm run test:*" },
                    { toolName: "Bash", ruleContent: "git status:*" },
                    { toolName: "write", ruleContent: "src/*" },
                    { toolName: "bash", ruleContent: "no-suffix" },
                  ],
                },
                {
                  type: "addRules",
                  behavior: "deny",
                  rules: [{ toolName: "bash", ruleContent: "rm:*" }],
                },
              ],
            },
          }),
          DENY,
        ],
      }),
    );
    const text = withRules.view.container.textContent ?? "";
    expect(text).toContain("npm run test");
    expect(text).toContain("git status");
    expect(text).not.toContain("npm run test:*");
    expect(text).not.toContain("rm:*");
    expect(text).not.toContain("src/*");
  });

  it("规则前缀过长或多行时截断显示，多条时最多显示五条", () => {
    const long = "x".repeat(200);
    const rules = [
      { toolName: "bash", ruleContent: `${long}:*` },
      { toolName: "bash", ruleContent: "first line\nsecond line:*" },
      ...[1, 2, 3, 4, 5].map((i) => ({ toolName: "bash", ruleContent: `cmd${i}:*` })),
    ];
    const { view } = mount(
      requestOf({
        options: [
          optionOf({
            optionId: "allow-always",
            kind: "allow_always",
            name: "Always allow",
            response: {
              decision: "allow",
              permissionUpdates: [{ type: "addRules", behavior: "allow", rules }],
            },
          }),
        ],
      }),
    );
    const scopes = [...view.container.querySelectorAll('[data-permission-rule-scope="prefix"]')];
    expect(scopes).toHaveLength(5);
    expect(scopes[0]?.getAttribute("data-permission-rule-scope-truncated")).toBe("true");
    expect(scopes[0]?.textContent?.length ?? 0).toBeLessThan(200);
    expect(scopes[0]?.textContent).toContain("…");
    expect(scopes[1]?.textContent).toBe("first line …");
    expect(scopes[1]?.getAttribute("data-permission-rule-scope-truncated")).toBe("true");
    expect(view.container.textContent).not.toContain("second line");
    expect(view.container.textContent).not.toContain("cmd4");
  });

  it("命令作用域下项目级始终允许显示为始终允许此命令", () => {
    const commandScoped = mount(
      requestOf({
        options: [
          optionOf({
            optionId: "allow-always",
            kind: "allow_always",
            name: "always allow in this project",
            response: { decision: "allow" },
          }),
        ],
      }),
    );
    expect(commandScoped.view.container.textContent).toContain("始终允许此命令");
    expect(commandScoped.view.container.textContent).toContain("项目范围内，后续相同命令不再询问");

    const fileScoped = mount(
      requestOf({
        requestId: "req-file",
        raw: { input: { file_path: "/ws/src/a.ts", content: "x" } },
        options: [
          optionOf({
            optionId: "allow-always",
            kind: "allow_always",
            name: "always allow in this project",
            response: { decision: "allow" },
          }),
        ],
      }),
    );
    expect(fileScoped.view.container.textContent).toContain("始终允许本项目");
  });

  it("自定义命名的选项原样展示服务商文案", () => {
    const { view } = mount(
      requestOf({
        options: [
          optionOf({
            optionId: "custom-1",
            kind: "custom_kind",
            name: "允许读取这个目录",
            response: { decision: "allow" },
          }),
        ],
      }),
    );
    expect(optionByKind(view.container, "custom").textContent).toContain("允许读取这个目录");
  });
});

describe("PermissionDialog 模式切换行", () => {
  const FULL_ACCESS = optionOf({
    optionId: "fullAccess",
    kind: "allow_always",
    name: "Full access",
    response: { decision: "allow" },
  });

  function switchRequest(): ZCodePermissionRequest {
    return requestOf({ options: [ALLOW, FULL_ACCESS, DENY] });
  }

  it("已提交为 guarded 时点切换行以 guarded 选项应答且不弹 YOLO 确认", async () => {
    const calls: RespondCall[] = [];
    render(
      <ZCodeIntlProvider>
        <PermissionDialog
          request={switchRequest()}
          workspacePath="/ws"
          committedMode="guarded"
          modeSwitch="fullAccessOnly"
          onRespond={(requestId, option, feedback, content) => {
            calls.push({ requestId, option, feedback, content });
          }}
        />
        <ConfirmDialogHost />
      </ZCodeIntlProvider>,
    );
    const switchRow = document.body.querySelector<HTMLButtonElement>(
      '[data-testid="permission-allow-switch"]',
    );
    expect(switchRow).not.toBeNull();
    expect(switchRow?.getAttribute("aria-label")).toContain("自主模式");
    click(switchRow);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.option.optionId).toBe("allowAndSwitchGuarded");
    expect(document.body.querySelector('[data-testid="yolo-confirmation-dialog"]')).toBeNull();
  });

  it("切到 yolo 前要先过风险确认框，确认后才以 fullAccess 应答", async () => {
    const calls: RespondCall[] = [];
    render(
      <ZCodeIntlProvider>
        <PermissionDialog
          request={switchRequest()}
          workspacePath="/ws"
          modeSwitch="fullAccessOnly"
          permissionMode="guarded"
          onRespond={(requestId, option, feedback, content) => {
            calls.push({ requestId, option, feedback, content });
          }}
        />
        <ConfirmDialogHost />
      </ZCodeIntlProvider>,
    );
    click(document.body.querySelector('[data-testid="permission-allow-switch"]'));
    await Promise.resolve();
    await Promise.resolve();
    expect(calls).toEqual([]);
    const checkbox = document.body.querySelector<HTMLButtonElement>(
      '[data-testid="yolo-confirmation-risk"]',
    );
    expect(checkbox).not.toBeNull();
    click(checkbox);
    click(document.body.querySelector('[data-testid="yolo-confirmation-confirm"]'));
    await Promise.resolve();
    await Promise.resolve();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.option.optionId).toBe("fullAccess");
  });

  it("切 yolo 的确认框被取消后不发出任何应答", async () => {
    const calls: RespondCall[] = [];
    render(
      <ZCodeIntlProvider>
        <PermissionDialog
          request={switchRequest()}
          workspacePath="/ws"
          modeSwitch="fullAccessOnly"
          permissionMode="guarded"
          onRespond={(requestId, option, feedback, content) => {
            calls.push({ requestId, option, feedback, content });
          }}
        />
        <ConfirmDialogHost />
      </ZCodeIntlProvider>,
    );
    click(document.body.querySelector('[data-testid="permission-allow-switch"]'));
    await Promise.resolve();
    await Promise.resolve();
    click(document.body.querySelector('[data-testid="yolo-confirmation-cancel"]'));
    await Promise.resolve();
    await Promise.resolve();
    expect(calls).toEqual([]);
    expect(useConfirmDialogStore.getState().pendingRequest).toBeUndefined();
  });

  it("可挑选模式时默认 guarded，模式选择按钮带当前模式标记", () => {
    const { view } = mount(switchRequest(), { modeSwitch: "choose" });
    const picker = view.container.querySelector<HTMLButtonElement>(
      '[data-testid="permission-target-picker"]',
    );
    expect(picker).not.toBeNull();
    expect(picker?.getAttribute("data-mode")).toBe("guarded");
    expect(picker?.textContent).toContain("自主模式");
  });
});

describe("PermissionDialog 工作流与保存确认窗", () => {
  const REFINE = optionOf({
    optionId: "workflowRefine",
    kind: "reject_once",
    name: "Refine",
    response: { decision: "deny" },
  });

  function workflowRequest(): ZCodePermissionRequest {
    return {
      type: "permission_request",
      taskId: "task-1",
      traceId: "trace-1",
      requestId: "wf-1",
      description: "createWorkflow.runConfirmation: internal",
      kind: "CreateWorkflow",
      title: "CreateWorkflow",
      options: [ALLOW, REFINE, DENY],
      raw: {
        name: "每日简报",
        script: "workflowToken();",
        max_concurrency: 2,
      },
    };
  }

  it("工作流确认显示运行问句与名称，不显示协议内部理由、不把 Refine 画成按钮", () => {
    const { view } = mount(workflowRequest());
    expect(view.container.textContent).toContain("运行此工作流？");
    expect(view.container.textContent).toContain("每日简报");
    expect(view.container.textContent).not.toContain("createWorkflow.runConfirmation");
    expect(options(view.container)).toHaveLength(2);
    // Refine 行的可见占位是 placeholder，aria-label 是「提出修改」
    const refine = feedbackInput(view.container);
    expect(refine.getAttribute("aria-label")).toBe("提出修改");
    expect(refine.getAttribute("placeholder")).toContain("描述这个工作流应该怎么改");
  });

  it("Refine 行输入回车以拒绝附修改意见应答", () => {
    const { view, calls } = mount(workflowRequest());
    const input = feedbackInput(view.container);
    expect(input.getAttribute("data-permission-feedback-option")).toBe("workflowRefine");
    act(() => input.focus());
    setTextareaValue(input, "  先查一手来源再写  ");
    keydown(input, { key: "Enter" });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.option.optionId).toBe("workflowRefine");
    expect(calls[0]?.feedback).toBe("先查一手来源再写");
  });

  it("工作流窗里点普通拒绝不带上 Refine 行的修改意见", () => {
    const { view, calls } = mount(workflowRequest());
    setTextareaValue(feedbackInput(view.container), "改成只查官网");
    focusOption(view.container, "rejectOnce");
    click(confirmButton(view.container));
    expect(calls).toHaveLength(1);
    expect(calls[0]?.option.optionId).toBe("deny-once");
    expect(calls[0]?.feedback).toBeUndefined();
  });

  it("窗里改过并发后允许的应答带上 settings content，拒绝不带、改回原值也不带", () => {
    const adjustableRequest = {
      ...workflowRequest(),
      requestId: "wf-adj",
      raw: {
        name: "可调工作流",
        script: "workflowToken();",
        max_concurrency: 2,
        adjustable_settings: { subagent_model: false, concurrency_ceiling: 5 },
      },
    };
    const services = {
      modelSelectionService: { getView: async () => ({ revision: 1, providers: [] }) },
    } as unknown as IServiceAccessor;
    function mountAdjustable() {
      const calls: RespondCall[] = [];
      const view = render(
        <ZCodeIntlProvider>
          <ServiceProvider services={services}>
            <PermissionDialog
              request={adjustableRequest}
              workspacePath="/ws"
              onRespond={(requestId, option, feedback, content) => {
                calls.push({ requestId, option, feedback, content });
              }}
            />
          </ServiceProvider>
        </ZCodeIntlProvider>,
      );
      return { view, calls };
    }

    const allowed = mountAdjustable();
    click(
      allowed.view.container.querySelector(
        '[data-testid="workflow-permission-settings-bound-increase"]',
      ),
    );
    click(options(allowed.view.container)[0]);
    expect(allowed.calls).toHaveLength(1);
    expect(allowed.calls[0]?.option.optionId).toBe("allow-once");
    expect(allowed.calls[0]?.content).toEqual({ max_concurrency: 3 });

    const denied = mountAdjustable();
    click(
      denied.view.container.querySelector(
        '[data-testid="workflow-permission-settings-bound-increase"]',
      ),
    );
    focusOption(denied.view.container, "rejectOnce");
    click(confirmButton(denied.view.container));
    expect(denied.calls).toHaveLength(1);
    expect(denied.calls[0]?.option.optionId).toBe("deny-once");
    expect(denied.calls[0]?.content).toBeUndefined();

    const restored = mountAdjustable();
    click(
      restored.view.container.querySelector(
        '[data-testid="workflow-permission-settings-bound-increase"]',
      ),
    );
    click(
      restored.view.container.querySelector(
        '[data-testid="workflow-permission-settings-bound-reset"]',
      ),
    );
    click(options(restored.view.container)[0]);
    expect(restored.calls[0]?.content).toBeUndefined();
  });

  it("工作流窗普通允许不带 settings content", () => {
    const { view, calls } = mount(workflowRequest());
    click(options(view.container)[0]);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.option.optionId).toBe("allow-once");
    expect(calls[0]?.content).toBeUndefined();
  });

  it("保存确认窗使用限高布局并展示保存问句", () => {
    const { view, calls } = mount({
      type: "permission_request",
      taskId: "task-1",
      traceId: "trace-1",
      requestId: "save-1",
      description: "save it",
      kind: "SaveWorkflow",
      title: "SaveWorkflow",
      options: [ALLOW, DENY],
      raw: {
        name: "weekly",
        path: "/ws/workflows/weekly.ts",
        script: "saveToken();",
      },
    });
    expect(view.container.querySelector('[data-permission-dialog-bounded="true"]')).not.toBeNull();
    expect(view.container.textContent).toContain("把这个工作流保存到项目里？");
    click(options(view.container)[0]);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.option.optionId).toBe("allow-once");
  });

  it("切换模式占位窗显示实施计划而不渲染理由", () => {
    const { view } = mount(
      requestOf({ kind: "ExitPlanMode", title: "ExitPlanMode", description: "内部理由" }),
    );
    expect(view.container.textContent).toContain("实施计划");
    expect(view.container.textContent).not.toContain("内部理由");
  });
});
