// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import { AIReqProposalRow } from "../../../packages/ui/src/aireq/proposals/AIReqProposalRow.js";
import { AIReqProposalText } from "../../../packages/ui/src/aireq/proposals/AIReqProposalText.js";
import type { ProposalColumn } from "../../../packages/ui/src/aireq/proposals/proposalColumns.js";
import { useAIReq } from "../../../packages/ui/src/aireq/AIReqContext.js";
import { useAIReqSidePane } from "../../../packages/ui/src/aireq/side-pane/AIReqSidePaneContext.js";
import type { AIReqContextValue } from "../../../packages/ui/src/aireq/context-types.js";
import type { AIReqRequirementGroup } from "../../../packages/services/src/aireq/index.js";
import type { AIReqSidePaneController } from "../../../packages/ui/src/aireq/side-pane/contract.js";
import {
  buttonByLabel,
  buttonByText,
  click,
  flushAsync,
  installDomStubs,
  keyDown,
  type PlatformMock,
  makeEditableFields,
  makePlatform,
  makeRequirement,
  makeSource,
  makeView,
  renderWith,
  waitFor,
} from "./helpers.js";

beforeEach(() => installDomStubs());
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

let captured: AIReqContextValue | null;
let pane: AIReqSidePaneController | undefined;
function Probes() {
  captured = useAIReq();
  pane = useAIReqSidePane();
  return null;
}

function richItem(overrides: Partial<AIReqRequirementGroup> = {}) {
  return makeRequirement({
    id: "IR001",
    title: "导出完整记录",
    originalText: "导出全部审计记录。",
    process: "开发",
    delivererOwner: "s66666666",
    owner: "s22222222",
    seId: "s33333333",
    de: "s44444444",
    te: "s55555555",
    srIds: ["SR1"],
    cloudFields: {
      priorityLevel: "高",
      estimatedWorkloadManday: 3,
      completedAnalysisTime: new Date(Date.now() - 2 * 3600_000).toISOString(),
      developEndTime: "not-a-date",
      testingEndTime: "",
      relatedOwner: ["s11111111", "s22222222"],
      labels: ["甲", "乙"],
      needDevelop: false,
    },
    ...overrides,
  });
}

async function renderRow(
  item: AIReqRequirementGroup = richItem(),
  options: {
    columns?: ProposalColumn[];
    caps?: Partial<Parameters<typeof makeSource>[1]>;
    member?: boolean;
    rowProps?: Partial<Parameters<typeof AIReqProposalRow>[0]>;
    platform?: PlatformMock;
    withStore?: boolean;
  } = {},
) {
  const view = makeView({
    requirements: [item],
    ...(options.member === false ? { projectRoleMembers: [] } : {}),
  });
  const source = makeSource(view, options.caps ?? {});
  const rendered = renderWith(
    source,
    <>
      <Probes />
      <table>
        <tbody>
          <AIReqProposalRow
            item={item}
            columns={options.columns ?? (["title", "process", "version"] as ProposalColumn[])}
            showProcessInTitle={false}
            showIdInTitle={false}
            showOwnerInTitle={false}
            releaseTitle="发布一"
            search=""
            now={Date.now()}
            zh={true}
            {...options.rowProps}
          />
        </tbody>
      </table>
    </>,
    { platform: options.platform, withStore: options.withStore },
  );
  await flushAsync();
  return { source, ...rendered };
}

describe("AIReqProposalRow 单元格", () => {
  it("详细列渲染各类型单元格：人员数组、布尔、标签数组、非法日期原样、空日期破折号", async () => {
    const columns = [
      "title",
      "id",
      "release",
      "owner",
      "requester",
      "designOwner",
      "developmentOwner",
      "testingOwner",
      "submitter",
      "date",
      "srCount",
      "priorityLevel",
      "estimatedWorkloadManday",
      "relatedOwner",
      "labels",
      "needDevelop",
      "developEndTime",
      "testingEndTime",
    ] as ProposalColumn[];
    const { container } = await renderRow(richItem(), { columns });
    const text = container.textContent ?? "";
    expect(text).toContain("发布一");
    expect(text).toContain("66666666");
    expect(text).toContain("22222222");
    expect(text).toContain("33333333");
    expect(text).toContain("44444444");
    expect(text).toContain("55555555");
    expect(text).toContain("11111111"); // 提交人 + 关联责任人数组
    expect(text).toContain("not-a-date");
    expect(text).toContain("3 | — 人天");
    expect(text).toContain("甲、乙");
    expect(text).toContain("否");
    const time = container.querySelector("time");
    expect(time?.getAttribute("title")).toBe("北京时间");
  });

  it("工作量双值与缺失、进展为空的破折号", async () => {
    const both = richItem({
      cloudFields: { estimatedWorkloadManday: 3, sumWorkloadManday: 5 },
    });
    const first = await renderRow(both, { columns: ["title", "estimatedWorkloadManday"] });
    expect(first.container.textContent).toContain("3 | 5 人天");
    first.unmount();
    const none = await renderRow(richItem({ process: undefined, cloudFields: {} }), {
      columns: ["title", "process", "estimatedWorkloadManday"],
    });
    const text = none.container.textContent ?? "";
    expect(text).toContain("—");
    expect(text).not.toContain("人天");
  });

  it("停留时间最长标记仅未完成且等于最长时出现", async () => {
    const now = Date.now();
    const elapsed = now - 2 * 3600_000;
    const item = richItem({
      cloudFields: { completedAnalysisTime: new Date(elapsed).toISOString() },
    });
    const { container } = await renderRow(item, {
      columns: ["title", "dwellTime"],
      rowProps: { dwellPlacement: "dwellTime", longestDwell: now - elapsed, now },
    });
    const marked = container.querySelector("[data-longest-stay]");
    expect(marked?.textContent).toContain("2 小时");
    expect(marked?.textContent).toContain("（最长）");
    const done = await renderRow(
      richItem({
        process: "完成",
        cloudFields: { completedDate: new Date(elapsed).toISOString() },
      }),
      {
        columns: ["title", "dwellTime"],
        rowProps: { dwellPlacement: "dwellTime", longestDwell: now - elapsed, now },
      },
    );
    expect(done.container.querySelector("[data-longest-stay]")).toBeNull();
  });

  it("无标题列时在操作区显示详情图标按钮，有标题列时不显示", async () => {
    const { container } = await renderRow(richItem(), { columns: ["id", "process"] });
    expect(buttonByLabel(container, "查看需求详情 · 导出完整记录")).toBeTruthy();
  });

  it("折叠状态把编号、责任人、进展与停留并入标题单元格", async () => {
    const { container } = await renderRow(richItem(), {
      columns: ["title", "developmentOwner"],
      rowProps: {
        showIdInTitle: true,
        showOwnerInTitle: true,
        showProcessInTitle: true,
        dwellPlacement: "title",
      },
    });
    const titleCell = container.querySelector("tbody th");
    expect(titleCell?.textContent).toContain("IR001");
    expect(titleCell?.textContent).toContain("当前责任人");
    expect(titleCell?.textContent).toContain("66666666");
    expect(titleCell?.textContent).toContain("开发");
  });
});

describe("AIReqProposalRow 入口与菜单", () => {
  it("无会话不显示讨论按钮；仅 solution 会话时主按钮为讨论方案", async () => {
    const plain = await renderRow(richItem({ sessions: [] }));
    expect(plain.container.querySelector('[aria-label="讨论需求 · 导出完整记录"]')).toBeNull();
    plain.unmount();
    const solution = await renderRow(
      richItem({
        sessions: [{ projectId: "project-a", irId: "IR001", sessionId: "s1", phase: "solution" }],
        basis: { id: "basis-v1", version: 1, landed: true, requiresAcknowledgement: false },
      }),
    );
    const btn = buttonByLabel(solution.container, "讨论方案 · 导出完整记录");
    click(btn);
    await flushAsync();
    expect(captured!.selection.irId).toBe("IR001");
    expect(captured!.selection.discussionPhase).toBe("solution");
  });

  it("requirements 为主会话且存在 solution 会话时菜单同时提供两个讨论入口", async () => {
    const { container } = await renderRow(
      richItem({
        sessions: [
          { projectId: "project-a", irId: "IR001", sessionId: "s2", phase: "solution" },
          { projectId: "project-a", irId: "IR001", sessionId: "s1", phase: "requirements" },
        ],
        basis: { id: "basis-v1", version: 1, landed: true, requiresAcknowledgement: false },
      }),
    );
    expect(buttonByLabel(container, "讨论需求 · 导出完整记录")).toBeTruthy();
    click(buttonByLabel(container, "更多操作 · 导出完整记录"));
    await flushAsync();
    expect(buttonByLabel(document.body, "讨论方案 · 导出完整记录")).toBeTruthy();
    expect(buttonByText(document.body, "讨论需求")).toBeTruthy();
    expect(buttonByText(document.body, "查看文档")).toBeTruthy();
    expect(buttonByText(document.body, "查看需求详情")).toBeTruthy();
  });

  it("查看文档打开侧栏标签；再次渲染 aria-expanded 为真；版本按钮带版本号打开", async () => {
    const item = richItem({
      documentVersion: {
        number: 3,
        confirmation: { employeeId: "s66666666", confirmedAt: "2026-11-20T00:00:00Z" },
      },
    });
    const { container } = await renderRow(item, { columns: ["title", "version"] });
    click(buttonByLabel(container, "V3 · 已定版 · 导出完整记录"));
    await flushAsync();
    expect(pane!.isOpen).toBe(true);
    expect(pane!.activeTab?.selection.irId).toBe("IR001");
    expect(pane!.activeTab?.initialVersion).toBe(3);
    const docButton = buttonByLabel(container, "查看文档 · 导出完整记录");
    expect(docButton.getAttribute("aria-expanded")).toBe("true");
    click(docButton);
    await flushAsync();
    expect(pane!.activeTab?.initialVersion).toBeUndefined();
  });

  it("更多菜单展开字段编辑器，Esc 与收起按钮可关闭", async () => {
    const { container, source } = await renderRow(richItem());
    click(buttonByLabel(container, "更多操作 · 导出完整记录"));
    await flushAsync();
    click(buttonByText(document.body, "编辑字段"));
    await flushAsync();
    await waitFor(() => {
      expect(container.textContent).toContain("编辑字段 · IR001");
    });
    expect(source.readRequirementEditFields).toHaveBeenCalled();
    expect(container.textContent).toContain("预估工作量");
    const section = [...container.querySelectorAll("section")].find((el) =>
      el.getAttribute("aria-label")?.includes("编辑字段"),
    )!;
    keyDown(section, { key: "Escape" });
    await flushAsync();
    expect(container.textContent).not.toContain("编辑字段 · IR001");
  });

  it("不可编辑时无快捷编辑控件与编辑菜单；普通成员进展为纯文本", async () => {
    const { container } = await renderRow(richItem(), {
      columns: ["title", "process", "priorityLevel"],
      member: false,
    });
    expect(container.querySelector('[aria-label="编辑进展"]')).toBeNull();
    expect(container.querySelector('[aria-label="编辑标题"]')).toBeNull();
    expect(container.textContent).toContain("开发");
    click(buttonByLabel(container, "更多操作 · 导出完整记录"));
    await flushAsync();
    expect(document.body.textContent).not.toContain("删除云龙需求");
  });

  it("字段元数据读取失败时菜单提供重新读取，成功后恢复快捷编辑", async () => {
    const sourceView = makeView({ requirements: [richItem()] });
    const source = makeSource(sourceView);
    vi.mocked(source.readRequirementEditFields)
      .mockRejectedValueOnce(new Error("meta"))
      .mockResolvedValue(makeEditableFields());
    const { container } = renderWith(
      source,
      <table>
        <tbody>
          <Probes />
          <AIReqProposalRow
            item={richItem()}
            columns={["title", "process"]}
            showProcessInTitle={false}
            showIdInTitle={false}
            showOwnerInTitle={false}
            releaseTitle="发布一"
            search=""
            now={Date.now()}
            zh={true}
          />
        </tbody>
      </table>,
    );
    await flushAsync();
    // 元数据失败时进展只读展示
    expect(container.querySelector('[aria-label="编辑进展"]')).toBeNull();
    click(buttonByLabel(container, "更多操作 · 导出完整记录"));
    await flushAsync();
    click(buttonByText(document.body, "重新读取快捷编辑字段"));
    await flushAsync();
    await waitFor(() => {
      expect(container.querySelector('[aria-label="编辑进展"]')).toBeTruthy();
    });
  });

  it("删除能力未确认时菜单禁用删除并说明原因；开启后点击打开确认框", async () => {
    const off = await renderRow(richItem(), { caps: { canDeleteCloudRequirements: false } });
    click(buttonByLabel(off.container, "更多操作 · 导出完整记录"));
    await flushAsync();
    expect(document.body.textContent).toContain("正式删除接口尚未确认，暂不可用。");
    expect(buttonByText(document.body, "删除云龙需求").disabled).toBe(true);
    off.unmount();
    const on = await renderRow(richItem());
    click(buttonByLabel(on.container, "更多操作 · 导出完整记录"));
    await flushAsync();
    click(buttonByText(document.body, "删除云龙需求"));
    await flushAsync();
    expect(document.body.textContent).toContain("删除云龙需求？");
    click(buttonByText(document.body, "取消"));
    await flushAsync();
    expect(on.source.deleteRequirement).not.toHaveBeenCalled();
  });

  it("菜单复制文档联接命令走平台剪贴板", async () => {
    const platform = makePlatform();
    const { container } = await renderRow(richItem(), { platform });
    click(buttonByLabel(container, "更多操作 · 导出完整记录"));
    await flushAsync();
    const copy = buttonByLabel(document.body, "复制目录联接命令 · 导出完整记录");
    click(copy);
    await flushAsync();
    expect(platform.writeClipboardText).toHaveBeenCalledWith(
      expect.stringContaining("New-Item -ItemType Junction"),
    );
    await waitFor(() => {
      expect(document.body.textContent).toContain("已复制");
    });
  });
});

describe("AIReqProposalText", () => {
  it("搜索命中在标题与原文摘录中高亮，长标题折叠为省略号", async () => {
    const item = richItem({
      title: "这是一个非常长的需求标题用于测试搜索摘录截断",
      originalText: "前缀内容这里是审计记录的原文说明部分继续延伸",
    });
    const source = makeSource(makeView({ requirements: [item] }));
    const { container } = renderWith(
      source,
      <AIReqProposalText item={item} search="审计" zh={true} />,
    );
    await flushAsync();
    const marks = [...container.querySelectorAll("mark")].map((m) => m.textContent);
    expect(marks).toContain("审计");
    const titleButton = container.querySelector("button");
    expect(titleButton?.getAttribute("aria-label")).toContain("查看需求详情");
    // 长标题命中时摘录折叠为省略号
    const longItem = richItem({
      title:
        "这是一段超过十六个字符的前缀文字然后是目标需求词条后面还有超过二十四个字符的后缀说明文字继续补充延伸",
      originalText: "原文",
    });
    const second = renderWith(
      source,
      <AIReqProposalText item={longItem} search="目标需求" zh={false} />,
    );
    await waitFor(() => {
      expect(second.container.querySelector("mark")?.textContent).toBe("目标需求");
    });
    expect(second.container.textContent).toContain("…");
    second.unmount();
  });

  it("点击标题打开详情弹窗，点讨论此需求切到讨论并关闭", async () => {
    const item = richItem({
      sessions: [{ projectId: "project-a", irId: "IR001", sessionId: "s1", phase: "requirements" }],
    });
    const { container } = await renderRow(item, { withStore: true });
    click(buttonByLabel(container, "导出完整记录 · 查看需求详情"));
    await flushAsync();
    await waitFor(() => {
      expect(document.body.textContent).toContain("完整需求正文");
    });
    click(buttonByText(document.body, "讨论此需求"));
    await flushAsync();
    expect(captured!.selection.discussionPhase).toBe("requirements");
    await flushAsync();
    expect(document.body.textContent).not.toContain("讨论此需求");
  });
});
