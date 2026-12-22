// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import type { ToolCallCreateWorkflowCausalityGraph } from "../../../packages/shared/src/zcode-protocol-v4/index.js";
import type { ZCodePermissionRequest } from "../../../packages/shared/src/zcode-task-types-core.js";
import type { IServiceAccessor } from "../../../packages/services/src/index.js";
import { ServiceProvider } from "../../../packages/ui/src/hooks/useServices.js";
import { ZCodeIntlProvider } from "../../../packages/ui/src/i18n/IntlProvider.js";
import { SaveWorkflowPermissionBlock } from "../../../packages/ui/src/SaveWorkflowPermissionBlock.js";
import { WorkflowPermissionBlock } from "../../../packages/ui/src/WorkflowPermissionBlock.js";
import { WorkflowPermissionHoles } from "../../../packages/ui/src/WorkflowPermissionHoles.js";
import { render } from "../support/render.js";

function requestOf(
  raw: unknown,
  patch: Partial<ZCodePermissionRequest> = {},
): ZCodePermissionRequest {
  return {
    type: "permission_request",
    taskId: "task-1",
    traceId: "trace-1",
    requestId: "req-1",
    description: "run workflow",
    kind: "CreateWorkflow",
    title: "CreateWorkflow",
    options: [],
    raw,
    ...patch,
  };
}

function graphOf(
  patch: Partial<ToolCallCreateWorkflowCausalityGraph> = {},
): ToolCallCreateWorkflowCausalityGraph {
  return {
    steps: [
      { id: "s1", kind: "ask", label: "调研资料", lane: "main" },
      { id: "s2", kind: "ask", label: "撰写报告", lane: "main" },
    ],
    lanes: [{ id: "main" }],
    participants: [{ id: "p1", phase: "unphased", lane: "main", steps: ["s1", "s2"] }],
    handoffs: [{ from: "s1", to: "s2" }],
    ...patch,
  };
}

function displayOf(
  graph: ToolCallCreateWorkflowCausalityGraph,
): NonNullable<ZCodePermissionRequest["display"]> {
  return {
    kind: "create_workflow",
    ok: true,
    errorCount: 0,
    diagnostics: [],
    causalityGraph: graph,
  } as unknown as NonNullable<ZCodePermissionRequest["display"]>;
}

function wrap(node: React.ReactNode) {
  return <ZCodeIntlProvider>{node}</ZCodeIntlProvider>;
}

/** 可调设置路径会读模型清单：给一份只返回空目录的假服务隔离外部依赖。 */
function wrapWithServices(node: React.ReactNode) {
  const services = {
    modelSelectionService: {
      getView: async () => ({ revision: 1, providers: [] }),
    },
  } as unknown as IServiceAccessor;
  return (
    <ZCodeIntlProvider>
      <ServiceProvider services={services}>{node}</ServiceProvider>
    </ZCodeIntlProvider>
  );
}

function click(el: Element | null | undefined): void {
  if (!el) throw new Error("点击目标不存在");
  act(() => {
    (el as HTMLElement).click();
  });
}

function buttonByText(root: ParentNode, text: string): HTMLButtonElement {
  const found = [...root.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
    b.textContent?.includes(text),
  );
  if (!found) throw new Error(`按钮不存在: ${text}`);
  return found;
}

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("WorkflowPermissionHoles", () => {
  it("没有留白时不渲染任何行", () => {
    const a = render(wrap(<WorkflowPermissionHoles holes={undefined} />));
    expect(a.container.textContent).toBe("");
    const b = render(wrap(<WorkflowPermissionHoles holes={[]} />));
    expect(b.container.textContent).toBe("");
  });

  it("逐个列出留白名字与暂停说明，但不显示留白类型", () => {
    const { container } = render(
      wrap(
        <WorkflowPermissionHoles
          holes={[
            { siteId: "hole-1", name: "目标受众", type: "string" },
            { siteId: "hole-2", name: "语气风格", type: "enum" },
          ]}
        />,
      ),
    );
    expect(container.textContent).toContain("留白");
    expect(container.textContent).toContain("目标受众");
    expect(container.textContent).toContain("语气风格");
    expect(container.textContent).toContain("运行到留白处会暂停，等主代理补全后继续。");
    expect(container.textContent).not.toContain("string");
    expect(container.textContent).not.toContain("enum");
    const chips = [...container.querySelectorAll('[data-testid="workflow-permission-hole"]')];
    expect(chips.map((c) => c.getAttribute("data-hole-id"))).toEqual(["hole-1", "hole-2"]);
    expect(chips[0]?.getAttribute("title")).toBe("目标受众");
  });
});

describe("WorkflowPermissionBlock 基础渲染", () => {
  it("创建工作流显示问句、名称、并发与子代理模型纯文本设置", () => {
    const { container } = render(
      wrap(
        <WorkflowPermissionBlock
          request={requestOf({
            name: "周报助手",
            script: "uniqueScriptSegment();",
            max_concurrency: 3,
            subagent_model: "glm/glm-5.2",
          })}
          workspacePath="/ws"
        />,
      ),
    );
    expect(container.textContent).toContain("运行此工作流？");
    expect(container.textContent).toContain("周报助手");
    expect(container.textContent).toContain("最多 3 个子代理同时运行");
    expect(container.textContent).toContain("子代理运行在");
    expect(container.textContent).toContain("glm-5.2");
    // 只有脚本这一份内容，没有图时脚本默认展开（代码高亮由 CodeBlock 自己的异步路径负责，这里只断言折叠区在场）
    expect(container.textContent).toContain("收起完整脚本");
    expect(container.querySelector('[data-testid="workflow-script-scroll"]')).not.toBeNull();
  });

  it("缺少名称时显示兜底名称，缺少脚本与设置时只剩问句与名称", () => {
    const { container } = render(wrap(<WorkflowPermissionBlock request={requestOf({})} />));
    expect(container.textContent).toContain("运行此工作流？");
    expect(container.textContent).toContain("工作流脚本");
    expect(container.textContent).not.toContain("显示完整脚本");
    expect(container.textContent).not.toContain("最多");
  });

  it("脚本可折叠：默认展开时点开关收起，再点展开", () => {
    const { container } = render(
      wrap(
        <WorkflowPermissionBlock
          request={requestOf({ name: "n", script: "uniqueFoldToken();" })}
        />,
      ),
    );
    click(buttonByText(container, "收起完整脚本"));
    expect(container.textContent).toContain("显示完整脚本");
    click(buttonByText(container, "显示完整脚本"));
    expect(container.textContent).toContain("收起完整脚本");
    expect(container.querySelector('[data-testid="workflow-script-scroll"]')).not.toBeNull();
  });

  it("脚本点名了模型时子代理模型那句改口为默认运行", () => {
    const { container } = render(
      wrap(
        <WorkflowPermissionBlock
          request={requestOf({
            name: "n",
            subagent_model: "glm/glm-5.2",
            model_bindings: { researcher: "glm/glm-5.2" },
          })}
          workspacePath="/ws"
        />,
      ),
    );
    expect(container.textContent).toContain("子代理默认运行在");
  });

  it("无效的并发上限不显示那一行", () => {
    for (const bad of [0, -1, 1.5, "3", null]) {
      const { container } = render(
        wrap(<WorkflowPermissionBlock request={requestOf({ name: "n", max_concurrency: bad })} />),
      );
      expect(container.textContent).not.toContain("个子代理同时运行");
    }
  });
});

describe("WorkflowPermissionBlock 图与留白", () => {
  it("有图时画时间线并显示留白行，脚本默认收起", () => {
    const request = requestOf(
      { name: "带图工作流", script: "graphScriptToken();" },
      {
        display: displayOf(
          graphOf({
            holes: [{ siteId: "hole-x", name: "确认口径", type: "string" }],
          }),
        ),
      },
    );
    const { container } = render(
      wrap(<WorkflowPermissionBlock request={request} workspacePath="/ws" />),
    );
    expect(container.textContent).toContain("带图工作流");
    expect(container.textContent).toContain("1 个阶段");
    expect(container.querySelector('[data-testid="workflow-permission-holes"]')).not.toBeNull();
    expect(container.textContent).toContain("确认口径");
    expect(container.textContent).toContain("显示完整脚本");
    click(buttonByText(container, "显示完整脚本"));
    expect(container.querySelector('[data-testid="workflow-script-scroll"]')).not.toBeNull();
    expect(container.textContent).toContain("收起完整脚本");
  });

  it("没有留白时不显示留白行", () => {
    const request = requestOf(
      { name: "无留白", script: "x();" },
      { display: displayOf(graphOf()) },
    );
    const { container } = render(wrap(<WorkflowPermissionBlock request={request} />));
    expect(container.querySelector('[data-testid="workflow-permission-holes"]')).toBeNull();
  });

  it("换请求后脚本折叠状态回到默认，不泄漏上一个请求的展开", () => {
    const first = requestOf(
      { name: "一", script: "firstToken();" },
      { display: displayOf(graphOf()) },
    );
    const view = render(wrap(<WorkflowPermissionBlock request={first} />));
    click(buttonByText(view.container, "显示完整脚本"));
    expect(view.container.textContent).toContain("收起完整脚本");
    const second = requestOf(
      { name: "二", script: "secondToken();" },
      { requestId: "req-2", display: displayOf(graphOf()) },
    );
    view.rerender(wrap(<WorkflowPermissionBlock request={second} />));
    expect(view.container.textContent).toContain("显示完整脚本");
    expect(view.container.textContent).not.toContain("收起完整脚本");
  });
});

describe("WorkflowPermissionBlock 修订与留白补全", () => {
  it("修订显示调整问句、lineage、前驱运行中与脚本不变", () => {
    const { container } = render(
      wrap(
        <WorkflowPermissionBlock
          request={requestOf(
            {
              name: "修订版",
              script: "amendToken();",
              run_id: "run-42",
              predecessor: { status: "running", script_inherited: true },
            },
            { kind: "AmendWorkflow", title: "AmendWorkflow" },
          )}
        />,
      ),
    );
    expect(container.textContent).toContain("调整此工作流？");
    expect(container.textContent).toContain("run-42");
    expect(container.textContent).toContain("仍在运行，将被停止");
    expect(container.textContent).toContain("脚本不变");
  });

  it("前驱已结束且脚本有改动时没有运行中与脚本不变提示", () => {
    const { container } = render(
      wrap(
        <WorkflowPermissionBlock
          request={requestOf(
            {
              name: "修订版",
              script: "amendToken();",
              run_id: "run-42",
              predecessor: { status: "completed", script_inherited: false },
            },
            { kind: "AmendWorkflow", title: "AmendWorkflow" },
          )}
        />,
      ),
    );
    expect(container.textContent).toContain("run-42");
    expect(container.textContent).not.toContain("仍在运行，将被停止");
    expect(container.textContent).not.toContain("脚本不变");
  });

  it("前驱 pending 状态同样提示将被停止", () => {
    const { container } = render(
      wrap(
        <WorkflowPermissionBlock
          request={requestOf(
            {
              script: "x();",
              run_id: "run-7",
              predecessor: { status: "pending" },
            },
            { kind: "AmendWorkflow", title: "AmendWorkflow" },
          )}
        />,
      ),
    );
    expect(container.textContent).toContain("仍在运行，将被停止");
  });

  it("留白补全显示补全问句与留白名称", () => {
    const { container } = render(
      wrap(
        <WorkflowPermissionBlock
          request={requestOf(
            {
              script: "fillToken();",
              hole: { hole_id: "hole-9", name: "目标受众" },
            },
            { kind: "FillWorkflowHole", title: "FillWorkflowHole" },
          )}
        />,
      ),
    );
    expect(container.textContent).toContain("补全此留白？");
    expect(container.textContent).toContain("目标受众");
  });
});

describe("WorkflowPermissionBlock saved 徽标", () => {
  it("项目来源显示作用域、落点与格式化后的实参", () => {
    const { container } = render(
      wrap(
        <WorkflowPermissionBlock
          request={requestOf({
            name: "inline-name",
            script: "x();",
            saved: {
              name: "周报生成器",
              path: "workflows/weekly.ts",
              scope: "project",
              args: { topic: "AI 行业", count: 2, detailed: true, opts: { a: 1 } },
            },
          })}
        />,
      ),
    );
    expect(container.textContent).toContain("已保存的工作流");
    expect(container.textContent).toContain("项目");
    expect(container.textContent).toContain("周报生成器");
    expect(container.textContent).toContain("workflows/weekly.ts");
    expect(container.textContent).toContain("AI 行业");
    expect(container.textContent).toContain("2");
    expect(container.textContent).toContain("true");
    expect(container.textContent).toContain('{"a":1}');
  });

  it("全局来源显示全局作用域，未知作用域原样保留", () => {
    const globalView = render(
      wrap(
        <WorkflowPermissionBlock
          request={requestOf({
            script: "x();",
            saved: { name: "g", scope: "global", args: {} },
          })}
        />,
      ),
    );
    expect(globalView.container.textContent).toContain("全局");
    expect(globalView.container.textContent).not.toContain("workflows/");

    const unknownView = render(
      wrap(
        <WorkflowPermissionBlock
          request={requestOf({
            script: "x();",
            saved: { name: "u", scope: "team-space", args: {} },
          })}
        />,
      ),
    );
    expect(unknownView.container.textContent).toContain("team-space");
    expect(unknownView.container.querySelector("[data-workflow-saved-path]")).toBeNull();
    expect(unknownView.container.querySelector("[data-workflow-saved-args]")).toBeNull();
  });

  it("saved 没有名字时不显示徽标", () => {
    const { container } = render(
      wrap(
        <WorkflowPermissionBlock
          request={requestOf({ script: "x();", saved: { name: "  ", scope: "project" } })}
        />,
      ),
    );
    expect(container.querySelector('[data-workflow-saved-source="true"]')).toBeNull();
  });
});

describe("WorkflowPermissionBlock 可调设置", () => {
  it("步进器改并发后通过 onSettingsChange 报出改动，恢复原值后又变回未改", () => {
    const changes: Array<unknown> = [];
    const { container } = render(
      wrapWithServices(
        <WorkflowPermissionBlock
          request={requestOf({
            name: "可调",
            script: "x();",
            max_concurrency: 3,
            adjustable_settings: { subagent_model: false, concurrency_ceiling: 5 },
          })}
          workspacePath="/ws"
          onSettingsChange={(content) => {
            changes.push(content);
          }}
        />,
      ),
    );
    const increase = container.querySelector(
      '[data-testid="workflow-permission-settings-bound-increase"]',
    );
    const value = container.querySelector<HTMLInputElement>(
      '[data-testid="workflow-permission-settings-bound-value"]',
    );
    expect(value?.value).toBe("3");
    click(increase);
    expect(value?.value).toBe("4");
    expect(changes.at(-1)).toEqual({ max_concurrency: 4 });
    expect(container.textContent).toContain("原为 3");
    click(container.querySelector('[data-testid="workflow-permission-settings-bound-reset"]'));
    expect(value?.value).toBe("3");
    expect(changes.at(-1)).toBeUndefined();
  });

  it("设置被禁用时步进器不可点", () => {
    const changes: Array<unknown> = [];
    const { container } = render(
      wrapWithServices(
        <WorkflowPermissionBlock
          request={requestOf({
            name: "可调",
            script: "x();",
            max_concurrency: 3,
            adjustable_settings: { subagent_model: false, concurrency_ceiling: 5 },
          })}
          workspacePath="/ws"
          settingsDisabled
          onSettingsChange={(content) => {
            changes.push(content);
          }}
        />,
      ),
    );
    const value = container.querySelector<HTMLInputElement>(
      '[data-testid="workflow-permission-settings-bound-value"]',
    );
    expect(value?.disabled).toBe(true);
    expect(
      container.querySelector<HTMLButtonElement>(
        '[data-testid="workflow-permission-settings-bound-increase"]',
      )?.disabled,
    ).toBe(true);
    expect(changes).toEqual([]);
  });
});

describe("SaveWorkflowPermissionBlock", () => {
  function saveRequest(
    raw: unknown,
    patch: Partial<ZCodePermissionRequest> = {},
  ): ZCodePermissionRequest {
    return requestOf(raw, { kind: "SaveWorkflow", title: "SaveWorkflow", ...patch });
  }

  it("新建保存显示问句、名字、落点与元数据，脚本默认收起", () => {
    const { container } = render(
      wrap(
        <SaveWorkflowPermissionBlock
          request={saveRequest({
            name: "weekly-report",
            path: "/ws/workflows/weekly-report.ts",
            description: "每周生成报告",
            whenToUse: "需要周报时调用",
            script: "saveScriptToken();",
            args: {
              topic: { type: "string", required: true, description: "报告主题" },
              count: { type: "number", required: false, default: 2 },
            },
          })}
        />,
      ),
    );
    expect(container.textContent).toContain("把这个工作流保存到项目里？");
    expect(container.textContent).toContain("weekly-report");
    expect(container.textContent).toContain("落点");
    expect(container.textContent).toContain("/ws/workflows/weekly-report.ts");
    expect(container.textContent).toContain("每周生成报告");
    expect(container.textContent).toContain("需要周报时调用");
    expect(container.textContent).toContain("报告主题");
    expect(container.textContent).toContain("显示完整脚本");
    click(buttonByText(container, "显示完整脚本"));
    expect(container.querySelector('[data-state="open"]')).not.toBeNull();
    expect(container.textContent).toContain("收起完整脚本");
  });

  it("覆盖保存问句、徽标与警告行齐全，新建时三者皆无", () => {
    const overwrite = render(
      wrap(
        <SaveWorkflowPermissionBlock
          request={saveRequest({ name: "w", overwrite: true, script: "x();" })}
        />,
      ),
    );
    expect(overwrite.container.textContent).toContain("覆盖已保存的同名工作流？");
    expect(
      overwrite.container.querySelector('[data-workflow-overwrite-badge="true"]'),
    ).not.toBeNull();
    expect(
      overwrite.container.querySelector('[data-workflow-overwrite-hint="true"]'),
    ).not.toBeNull();

    const fresh = render(
      wrap(<SaveWorkflowPermissionBlock request={saveRequest({ name: "w", script: "x();" })} />),
    );
    expect(fresh.container.textContent).toContain("把这个工作流保存到项目里？");
    expect(fresh.container.querySelector('[data-workflow-overwrite-badge="true"]')).toBeNull();
    expect(fresh.container.querySelector('[data-workflow-overwrite-hint="true"]')).toBeNull();
  });

  it("缺名字时显示兜底名，缺脚本时没有折叠开关，缺元数据时没有对应行", () => {
    const { container } = render(wrap(<SaveWorkflowPermissionBlock request={saveRequest({})} />));
    expect(container.textContent).toContain("工作流脚本");
    expect(container.textContent).not.toContain("显示完整脚本");
    expect(container.textContent).not.toContain("落点");
    expect(container.textContent).not.toContain("说明");
    expect(container.textContent).not.toContain("参数名");
  });

  it("参数表区分必填可选、缺类型与缺默认值用占位符，假声明被跳过", () => {
    const { container } = render(
      wrap(
        <SaveWorkflowPermissionBlock
          request={saveRequest({
            name: "w",
            args: {
              req: { type: "string", required: true },
              opt: { required: false },
              flag: { type: "boolean", required: false, default: false },
              zero: { type: "number", required: false, default: 0 },
              bogus: "not-a-record",
              empty: {},
            },
          })}
        />,
      ),
    );
    const rows = [...container.querySelectorAll("[data-workflow-save-arg]")];
    expect(rows.map((r) => r.getAttribute("data-workflow-save-arg"))).toEqual([
      "req",
      "opt",
      "flag",
      "zero",
      "empty",
    ]);
    const rowText = (name: string) =>
      container.querySelector(`[data-workflow-save-arg="${name}"]`)?.textContent ?? "";
    expect(rowText("req")).toContain("必填");
    expect(rowText("opt")).toContain("可选");
    expect(rowText("opt")).toContain("—");
    // false / 0 是有默认值的，不能和没有默认值混为一谈
    expect(rowText("flag")).toContain("false");
    expect(rowText("zero")).toContain("0");
    expect(rowText("empty")).toContain("—");
  });

  it("超过 8 个参数时先显示 8 行并可展开全部", () => {
    const args: Record<string, unknown> = {};
    for (let i = 0; i < 11; i += 1) {
      args[`arg${i}`] = { type: "string", required: i % 2 === 0 };
    }
    const { container } = render(
      wrap(<SaveWorkflowPermissionBlock request={saveRequest({ name: "w", args })} />),
    );
    expect(container.querySelectorAll("[data-workflow-save-arg]")).toHaveLength(8);
    click(buttonByText(container, "显示全部 11 个参数"));
    expect(container.querySelectorAll("[data-workflow-save-arg]")).toHaveLength(11);
    click(buttonByText(container, "收起参数"));
    expect(container.querySelectorAll("[data-workflow-save-arg]")).toHaveLength(8);
  });

  it("恰好 8 个参数时没有展开开关", () => {
    const args: Record<string, unknown> = {};
    for (let i = 0; i < 8; i += 1) {
      args[`a${i}`] = { type: "string" };
    }
    const { container } = render(
      wrap(<SaveWorkflowPermissionBlock request={saveRequest({ name: "w", args })} />),
    );
    expect(container.querySelectorAll("[data-workflow-save-arg]")).toHaveLength(8);
    expect(container.textContent).not.toContain("显示全部");
  });

  it("换请求后脚本与参数折叠状态都回到默认", () => {
    const args: Record<string, unknown> = {};
    for (let i = 0; i < 10; i += 1) {
      args[`a${i}`] = { type: "string" };
    }
    const view = render(
      wrap(
        <SaveWorkflowPermissionBlock
          request={saveRequest({ name: "one", script: "tok1();", args })}
        />,
      ),
    );
    click(buttonByText(view.container, "显示完整脚本"));
    click(buttonByText(view.container, "显示全部 10 个参数"));
    view.rerender(
      wrap(
        <SaveWorkflowPermissionBlock
          request={saveRequest({ name: "two", script: "tok2();", args }, { requestId: "req-2" })}
        />,
      ),
    );
    expect(view.container.textContent).toContain("显示完整脚本");
    expect(view.container.querySelectorAll("[data-workflow-save-arg]")).toHaveLength(8);
  });

  it("长说明确实被截断时才出现展开开关，展开后可收起", () => {
    // jsdom 没有真实布局：用可控的滚动高度模拟“文本被夹住”的测量结果。
    const scrollDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollHeight");
    const clientDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight");
    Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
      configurable: true,
      get() {
        return 100;
      },
    });
    Object.defineProperty(HTMLElement.prototype, "clientHeight", {
      configurable: true,
      get() {
        return 40;
      },
    });
    try {
      const { container } = render(
        wrap(
          <SaveWorkflowPermissionBlock
            request={saveRequest({
              name: "w",
              description: "第一行\n第二行\n第三行\n第四行\n第五行",
            })}
          />,
        ),
      );
      const toggle = container.querySelector('[data-workflow-save-clamp-toggle="true"]');
      expect(toggle).not.toBeNull();
      click(toggle);
      expect(toggle?.textContent).toContain("收起");
      click(toggle);
      expect(toggle?.textContent).toContain("展开");
    } finally {
      if (scrollDesc) Object.defineProperty(HTMLElement.prototype, "scrollHeight", scrollDesc);
      else delete (HTMLElement.prototype as { scrollHeight?: unknown }).scrollHeight;
      if (clientDesc) Object.defineProperty(HTMLElement.prototype, "clientHeight", clientDesc);
      else delete (HTMLElement.prototype as { clientHeight?: unknown }).clientHeight;
    }
  });
});
