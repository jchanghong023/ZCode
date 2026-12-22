// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import { AIReqOperationHistory } from "../../../packages/ui/src/aireq/proposals/AIReqOperationHistory.js";
import { AIReqRequirementFields } from "../../../packages/ui/src/aireq/proposals/AIReqRequirementFields.js";
import { AIReqRequirementDetailsHeader } from "../../../packages/ui/src/aireq/proposals/AIReqRequirementDetailsHeader.js";
import {
  AIReqDocumentSendActions,
  AIReqDocumentSendStatus,
} from "../../../packages/ui/src/aireq/proposals/AIReqDocumentSendControls.js";
import { AIReqCopyDocumentLinkButton } from "../../../packages/ui/src/aireq/proposals/AIReqCopyDocumentLinkButton.js";
import { AIReqMarkdownDocument } from "../../../packages/ui/src/aireq/proposals/AIReqMarkdownDocument.js";
import { Dialog } from "../../../packages/ui/src/components/ui/dialog.js";
import type { AIReqRequirementOperation } from "../../../packages/ui/src/aireq/contract.js";
import {
  buttonByLabel,
  buttonByText,
  click,
  flushAsync,
  installDomStubs,
  makePlatform,
  makeRequirement,
  makeSource,
  renderWith,
  waitFor,
} from "./helpers.js";

beforeEach(() => installDomStubs());
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

type Snapshot = Parameters<typeof AIReqDocumentSendStatus>[0]["document"];
const snap = (overrides: Partial<Snapshot>): Snapshot => ({
  phase: "idle",
  sent: 0,
  total: 0,
  parts: [],
  commentsRevision: 0,
  ...overrides,
});

describe("AIReqOperationHistory", () => {
  const ops: AIReqRequirementOperation[] = [
    {
      id: "o1",
      type: "editFields",
      occurredAt: "2026-11-12T09:30:00+08:00",
      employeeId: "s66666666",
      employeeName: { zh: "王五", en: "Wang Wu" },
      employeeNumber: "66666666",
      changes: [
        { field: "name", label: "标题", before: "旧标题", after: "新标题" },
        { field: "note", label: "备注", before: null, after: null },
      ],
    },
    {
      id: "o2",
      type: "confirmRequirements",
      occurredAt: "2026-11-12T10:00:00+08:00",
      employeeId: "s77777777",
      version: 2,
    },
    {
      id: "o3",
      type: "editFields",
      occurredAt: "2026-11-13T11:00:00+08:00",
      employeeId: "s88888888",
      changes: [
        {
          field: "description",
          label: "描述",
          before: "短",
          after: "很长的描述文本".repeat(10),
        },
      ],
    },
  ];

  it("空历史双语提示", async () => {
    const zh = renderWith(
      makeSource(),
      <AIReqOperationHistory id="h" operations={[]} zh={true} />,
      {
        withAIReq: false,
        withSidePane: false,
      },
    );
    expect(zh.container.textContent).toContain("暂无平台操作记录");
    expect(zh.container.querySelector('section[aria-label="操作历史"]')).toBeTruthy();
    zh.unmount();
    const en = renderWith(
      makeSource(),
      <AIReqOperationHistory id="h" operations={[]} zh={false} />,
      {
        withAIReq: false,
        withSidePane: false,
      },
    );
    expect(en.container.textContent).toContain("No platform actions recorded");
  });

  it("按日分组展示属性编辑与定版，长变更可展开收起", async () => {
    const { container } = renderWith(
      makeSource(),
      <AIReqOperationHistory id="h" operations={ops} zh={true} />,
      {
        withAIReq: false,
        withSidePane: false,
      },
    );
    const headings = [...container.querySelectorAll("h3")].map((h) => h.textContent);
    expect(headings).toHaveLength(2);
    const text = container.textContent ?? "";
    expect(text).toContain("属性编辑");
    expect(text).toContain("需求文档定版 · V2");
    expect(text).toContain("王五 66666666");
    expect(text).toContain("姓名未知 s77777777");
    expect(text).toContain("旧标题 → 新标题");
    expect(text).toContain("空 → 空");
    const expand = buttonByLabel(container, "展开全文（描述）");
    expect(expand.getAttribute("aria-expanded")).toBe("false");
    click(expand);
    await flushAsync();
    expect(buttonByLabel(container, "收起全文（描述）").getAttribute("aria-expanded")).toBe("true");
    expect(container.textContent).toContain("修改前");
    expect(container.textContent).toContain("修改后");
    click(buttonByLabel(container, "收起全文（描述）"));
    await flushAsync();
    expect(buttonByLabel(container, "展开全文（描述）")).toBeTruthy();
  });

  it("英文姓名、空值与展开按钮文案", async () => {
    const { container } = renderWith(
      makeSource(),
      <AIReqOperationHistory id="h" operations={ops} zh={false} />,
      {
        withAIReq: false,
        withSidePane: false,
      },
    );
    const text = container.textContent ?? "";
    expect(text).toContain("Field edit");
    expect(text).toContain("Requirement document finalized · V2");
    expect(text).toContain("Wang Wu 66666666");
    expect(text).toContain("Name unavailable s77777777");
    expect(text).toContain("Empty → Empty");
    expect(buttonByLabel(container, "Expand full text (描述)")).toBeTruthy();
  });
});

describe("AIReqRequirementFields", () => {
  const item = makeRequirement({
    submittedBy: "s11111111",
    cloudFields: { domain: "领域一", labels: ["甲", "乙"] },
  });
  const fields = [
    { name: "piName", value: "发布一" },
    { name: "delivererOwner", value: "s66666666" },
    { name: "createDate", value: "2026-11-12" },
    { name: "priorityLevel", value: "高" },
    { name: "labels", value: "[]" },
    { name: "domain", value: "旧域名" },
    { name: "name", value: "导出完整记录" },
    { name: "needBreak", value: "true" },
    { name: "needDevelop", value: "false" },
    { name: "customXYZ", value: "null" },
    { name: "owner", value: "s22222222" },
    { name: "emptyNote", value: "" },
  ];

  it("概览优先字段、云端字段覆盖与原始字段分层展示", async () => {
    const { container } = renderWith(
      makeSource(),
      <AIReqRequirementFields item={item} panelId="p1" fields={fields} zh={true} />,
      { withAIReq: false, withSidePane: false },
    );
    const text = container.textContent ?? "";
    expect(container.querySelector('aside[aria-label="需求信息"]')).toBeTruthy();
    expect(text).toContain("发布一");
    expect(text).toContain("66666666");
    expect(text).toContain("2026-11-12");
    expect(text).toContain("高");
    expect(text).toContain("甲、乙"); // labels 数组经业务栏合并
    const [business, raw] = container.querySelectorAll("details");
    expect(business?.open).toBe(false);
    click(business?.querySelector("summary"));
    expect(business?.open).toBe(true);
    expect(business?.textContent).toContain("需求空间领域一");
    expect(business?.textContent).not.toContain("旧域名");
    expect(business?.textContent).toContain("提交人11111111");
    expect(business?.textContent).toContain("是否需要分解是");
    click(raw?.querySelector("summary"));
    expect(raw?.open).toBe(true);
    expect(raw?.textContent).toContain("domain旧域名");
    expect(raw?.textContent).toContain('emptyNote""');
    expect(raw?.textContent).toContain("owner22222222");
  });

  it("英文布尔与无标签文案；编辑态切换标题与回调", async () => {
    const onToggle = vi.fn();
    const noLabels = makeRequirement({ cloudFields: { domain: "领域一" } });
    const sparseFields = fields.filter(({ name }) => name !== "createDate");
    const { container, rerender } = renderWith(
      makeSource(),
      <AIReqRequirementFields
        item={noLabels}
        panelId="p1"
        fields={sparseFields}
        zh={false}
        onToggleEdit={onToggle}
      />,
      { withAIReq: false, withSidePane: false },
    );
    expect(container.textContent).toContain("No labels");
    expect(container.textContent).toContain("Requires decompositionYes");
    expect(container.textContent).toContain("Requires developmentNo");
    expect(container.textContent).toContain("Created at—");
    click(buttonByText(container, "Edit fields"));
    expect(onToggle).toHaveBeenCalledTimes(1);
    rerender(
      <AIReqRequirementFields
        item={item}
        panelId="p1"
        fields={fields}
        zh={false}
        onToggleEdit={onToggle}
        editor={<p>编辑器内容</p>}
      />,
    );
    await flushAsync();
    expect(container.textContent).toContain("Edit fields");
    expect(container.textContent).toContain("编辑器内容");
    click(buttonByText(container, "Back to requirement information"));
    expect(onToggle).toHaveBeenCalledTimes(2);
  });
});

describe("AIReqRequirementDetailsHeader", () => {
  it("展示标题、编号、英文进展与停留时间", async () => {
    const item = makeRequirement({
      process: "开发",
      cloudFields: { completedAnalysisTime: new Date(Date.now() - 2 * 3600_000).toISOString() },
    });
    const { container } = renderWith(
      makeSource(),
      <Dialog open>
        <AIReqRequirementDetailsHeader item={item} zh={false}>
          <span>头部子节点</span>
        </AIReqRequirementDetailsHeader>
      </Dialog>,
      { withAIReq: false, withSidePane: false },
    );
    const text = container.textContent ?? "";
    expect(text).toContain("导出完整记录");
    expect(text).toContain("IR001");
    expect(text).toContain("Development");
    expect(text).toContain("Time in status");
    expect(text).toContain("2 h");
    expect(text).toContain("头部子节点");
  });

  it("无进展与无停留时间起点时显示破折号", async () => {
    const { container } = renderWith(
      makeSource(),
      <Dialog open>
        <AIReqRequirementDetailsHeader item={makeRequirement({ process: undefined })} zh={true}>
          <span />
        </AIReqRequirementDetailsHeader>
      </Dialog>,
      { withAIReq: false, withSidePane: false },
    );
    expect(container.textContent).toContain("停留时间");
    expect(container.querySelector("[data-aireq-theme-stage]")).toBeNull();
  });
});

describe("AIReqDocumentSendControls", () => {
  function renderActions(
    snapshot: Snapshot,
    overrides: {
      visible?: boolean;
      canSend?: boolean;
      disabled?: boolean;
      zh?: boolean;
    } = {},
  ) {
    const onPrepare = vi.fn();
    const onSend = vi.fn();
    const rendered = renderWith(
      makeSource(),
      <AIReqDocumentSendActions
        visible={overrides.visible ?? true}
        document={snapshot}
        canSendDocument={overrides.canSend ?? true}
        disabled={overrides.disabled ?? false}
        zh={overrides.zh ?? true}
        onPrepare={onPrepare}
        onSend={onSend}
      />,
      { withAIReq: false, withSidePane: false },
    );
    return { onPrepare, onSend, ...rendered };
  }

  it("不可见时不渲染；无权限显示提示且按钮禁用", async () => {
    const hidden = renderActions(snap({ phase: "idle" }), { visible: false });
    expect(hidden.container.textContent).toBe("");
    hidden.unmount();
    const denied = renderActions(snap({ phase: "idle" }), { canSend: false });
    expect(denied.container.textContent).toContain("只有本项目开发成员可以发送需求正文。");
    const btn = buttonByText(denied.container, "将本需求正文发到云龙评论");
    expect(btn.disabled).toBe(true);
    const describedBy = btn.getAttribute("aria-describedby");
    expect(denied.container.querySelector(`#${describedBy}`)?.textContent).toContain("开发成员");
  });

  it("待补发阶段直接补发剩余条数", async () => {
    const { container, onSend, onPrepare } = renderActions(
      snap({ phase: "remaining", version: 2, sent: 1, total: 3 }),
    );
    click(buttonByText(container, "补发剩余 2 条"));
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onPrepare).not.toHaveBeenCalled();
  });

  it("确认框按阶段说明：加载中不可发、不可用不可发、就绪可确认发送", async () => {
    const loading = renderActions(snap({ phase: "loading" }));
    click(buttonByText(loading.container, "将本需求正文发到云龙评论"));
    await flushAsync();
    expect(loading.onPrepare).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).toContain("正在核对最新已定版版本…");
    expect(buttonByText(document.body, "确认发送").disabled).toBe(true);
    loading.unmount();
    await flushAsync();
    const unavailable = renderActions(snap({ phase: "unavailable" }));
    click(buttonByText(unavailable.container, "将本需求正文发到云龙评论"));
    await flushAsync();
    expect(document.body.textContent).toContain("此 IR 尚无已定版的需求正文，不能发送。");
    expect(buttonByText(document.body, "确认发送").disabled).toBe(true);
    unavailable.unmount();
    await flushAsync();
    const ready = renderActions(snap({ phase: "ready", version: 3, total: 1 }));
    click(buttonByText(ready.container, "将本需求正文发到云龙评论"));
    await flushAsync();
    expect(document.body.textContent).toContain("将本需求已定版 V3 的正文全文发送为云龙评论。");
    click(buttonByText(document.body, "确认发送"));
    await flushAsync();
    expect(ready.onSend).toHaveBeenCalledTimes(1);
  });

  it("未知阶段触发按钮禁用；英文就绪说明", async () => {
    const unknown = renderActions(snap({ phase: "unknown", sent: 0, total: 1 }), { zh: false });
    expect(buttonByText(unknown.container, "Post document to CloudDragon").disabled).toBe(true);
    unknown.unmount();
    await flushAsync();
    const ready = renderActions(snap({ phase: "ready", version: 4, total: 1 }), { zh: false });
    click(buttonByText(ready.container, "Post document to CloudDragon"));
    await flushAsync();
    expect(document.body.textContent).toContain("Posts the confirmed V4 document to CloudDragon.");
  });

  it("状态行覆盖各阶段文案与 alert/status 语义", async () => {
    const cases: Array<[Snapshot, string, string]> = [
      [snap({ phase: "loading" }), "正在核对已定版需求正文…", "status"],
      [snap({ phase: "unavailable" }), "尚无已定版的需求正文", "alert"],
      [snap({ phase: "version-changed" }), "定版版本已变化", "alert"],
      [
        snap({ phase: "sending", version: 2, sent: 1, total: 3 }),
        "正在发送 V2，已发送 1/3 条。",
        "status",
      ],
      [snap({ phase: "unknown", sent: 1, total: 3 }), "第 2 条写入未确认", "alert"],
      [
        snap({ phase: "remaining", version: 2, sent: 1, total: 3 }),
        "已发送 1/3 条，剩余部分等待补发",
        "alert",
      ],
      [snap({ phase: "done", version: 2, sent: 3, total: 3 }), "已发送，共 3 条评论。", "status"],
    ];
    for (const [snapshot, text, role] of cases) {
      const { container, unmount } = renderWith(
        makeSource(),
        <AIReqDocumentSendStatus document={snapshot} zh={true} />,
        { withAIReq: false, withSidePane: false },
      );
      const line = container.querySelector(`[role="${role}"]`);
      expect(line?.textContent).toContain(text);
      unmount();
    }
    const rejected = renderWith(
      makeSource(),
      <AIReqDocumentSendStatus
        document={snap({ phase: "batch-rejected", failure: new Error("整批被拒") })}
        zh={true}
      />,
      { withAIReq: false, withSidePane: false },
    );
    expect(rejected.container.querySelector('[role="alert"]')?.textContent).toBe(
      "本次未发送，请重新核对后再发送。",
    );
    rejected.unmount();
    const readError = renderWith(
      makeSource(),
      <AIReqDocumentSendStatus
        document={snap({ phase: "read-error", failure: new Error("读取失败细节") })}
        zh={false}
      />,
      { withAIReq: false, withSidePane: false },
    );
    expect(readError.container.querySelector('[role="alert"]')?.textContent).toBe(
      "Could not read the requirements document.",
    );
  });
});

describe("AIReqCopyDocumentLinkButton", () => {
  function renderCopy(
    workDirectory: string | undefined,
    overrides: {
      write?: (text: string) => Promise<void>;
      zh?: boolean;
    } = {},
  ) {
    const platform = makePlatform({ writeClipboardText: overrides.write });
    const rendered = renderWith(
      makeSource(),
      <AIReqCopyDocumentLinkButton
        workDirectory={workDirectory}
        title="导出完整记录"
        zh={overrides.zh ?? true}
      />,
      { platform, withAIReq: false, withSidePane: false },
    );
    return { platform, ...rendered };
  }

  it("Windows 工作目录给出联接命令并复制成功", async () => {
    const { container, platform } = renderCopy("F:\\code2026\\repo\\");
    const btn = buttonByLabel(container, "复制目录联接命令 · 导出完整记录");
    expect(btn.getAttribute("aria-disabled")).toBeNull();
    click(btn);
    await flushAsync();
    expect(platform.writeClipboardText).toHaveBeenCalledWith(
      expect.stringContaining("New-Item -ItemType Junction"),
    );
    await waitFor(() => {
      expect(container.querySelector('[role="status"]')?.textContent).toBe("已复制");
    });
  });

  it("剪贴板失败显示失败反馈", async () => {
    const { container, platform } = renderCopy("/repo", {
      write: async () => {
        throw new Error("denied");
      },
    });
    const btn = buttonByLabel(container, "复制软链接命令 · 导出完整记录");
    click(btn);
    await flushAsync();
    await waitFor(() => {
      expect(container.querySelector('[role="status"]')?.textContent).toContain("复制失败");
    });
    expect(platform.writeClipboardText).toHaveBeenCalledWith("ln -s /repo/docs/areq ./docs/areq");
  });

  it("未配置或相对工作目录禁用复制并说明", async () => {
    const unset = renderCopy(undefined, { zh: false });
    const btn = buttonByLabel(unset.container, "Copy symlink command · 导出完整记录");
    expect(btn.getAttribute("aria-disabled")).toBe("true");
    click(btn);
    await flushAsync();
    expect(unset.platform.writeClipboardText).not.toHaveBeenCalled();
    expect(unset.container.textContent).toContain(
      "Set the working directory in Project settings first.",
    );
    unset.unmount();
    const relative = renderCopy("relative/repo");
    expect(
      buttonByLabel(relative.container, "复制软链接命令 · 导出完整记录").getAttribute(
        "aria-disabled",
      ),
    ).toBe("true");
  });
});

describe("AIReqMarkdownDocument", () => {
  it("经真实 Store 渲染 Markdown 标题与强调", async () => {
    const { container } = renderWith(
      makeSource(),
      <AIReqMarkdownDocument allowSanitizedHtml>
        {"# 需求标题\n\n正文 **重点** 与说明。"}
      </AIReqMarkdownDocument>,
      { withAIReq: false, withSidePane: false, withStore: true },
    );
    await flushAsync();
    expect(container.querySelector("h2")?.textContent).toBe("需求标题");
    expect(container.querySelector("strong")?.textContent).toBe("重点");
  });
});
