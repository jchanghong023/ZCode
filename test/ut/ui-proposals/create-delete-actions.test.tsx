// @vitest-environment jsdom
import { useRef } from "react";
import { afterEach, describe, expect, it, vi } from "bun:test";
import { AIReqCreateRequirementDialog } from "../../../packages/ui/src/aireq/proposals/AIReqCreateRequirementDialog.js";
import {
  AIReqProposalDeleteControl,
  type AIReqProposalDeleteControlHandle,
} from "../../../packages/ui/src/aireq/proposals/AIReqProposalDeleteControl.js";
import { AIReqProposalListActions } from "../../../packages/ui/src/aireq/proposals/AIReqProposalListActions.js";
import {
  buttonByLabel,
  buttonByText,
  click,
  flushAsync,
  makeRequirement,
  makeSource,
  makeView,
  openSelect,
  pickItem,
  renderWith,
  selectOption,
  setInputValue,
  settle,
  waitFor,
} from "./helpers.js";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function titleInput() {
  const found = document.body.querySelector<HTMLInputElement>('input[placeholder="填写非空标题"]');
  if (!found) throw new Error("missing title input");
  return found;
}

async function pickDomain() {
  const trigger = document.body.querySelector('[data-slot="select-trigger"]');
  if (!trigger) throw new Error("missing domain select");
  await selectOption(trigger, "领域一");
}

describe("AIReqCreateRequirementDialog", () => {
  function setup(
    options: {
      member?: boolean;
      domains?: { id: string; name?: string }[];
      disabled?: boolean;
      caps?: Partial<Parameters<typeof makeSource>[1]>;
      zh?: boolean;
    } = {},
  ) {
    const view = makeView(options.member === false ? { projectRoleMembers: [] } : {});
    const source = makeSource(view, options.caps ?? {});
    const rendered = renderWith(
      source,
      <AIReqCreateRequirementDialog
        zh={options.zh ?? true}
        projectId="project-a"
        projectName="项目A"
        domains={options.domains ?? [{ id: "domain-1", name: "领域一" }]}
        disabled={options.disabled ?? false}
      />,
    );
    return { source, ...rendered };
  }

  it("无本项目开发/测试身份时禁用新建并给出原因", async () => {
    const { container } = setup({ member: false });
    const trigger = buttonByText(container, "新建需求");
    expect(trigger.disabled).toBe(true);
    expect(container.textContent).toContain("仅本项目开发、测试或管理员可创建需求。");
  });

  it("无可用需求空间与项目更新中时禁用并说明", async () => {
    const noDomain = setup({ domains: [] });
    await flushAsync();
    expect(buttonByText(noDomain.container, "新建需求").disabled).toBe(true);
    expect(noDomain.container.textContent).toContain("当前项目没有可用需求域，请刷新项目。");
    noDomain.unmount();
    const busy = setup({ disabled: true });
    await flushAsync();
    expect(buttonByText(busy.container, "新建需求").disabled).toBe(true);
    expect(busy.container.textContent).toContain("项目正在更新，请稍候。");
  });

  it("拒绝空白标题，取消重开会清空输入，提交有效标题后创建并刷新", async () => {
    const { container, source } = setup();
    await flushAsync();
    click(buttonByText(container, "新建需求"));
    await flushAsync();
    expect(document.body.textContent).toContain("新建云龙需求");
    expect(document.body.textContent).toContain("在「项目A」的需求空间创建");
    const submit = buttonByText(document.body, "确认创建");
    expect(submit.disabled).toBe(true);
    await pickDomain();
    expect(submit.disabled).toBe(true); // 标题仍为空
    setInputValue(titleInput(), "   ");
    await flushAsync();
    expect(submit.disabled).toBe(true);
    setInputValue(titleInput(), "未提交标题");
    click(buttonByText(document.body, "取消"));
    await flushAsync();
    expect(source.createRequirement).not.toHaveBeenCalled();

    click(buttonByText(container, "新建需求"));
    await flushAsync();
    expect(titleInput().value).toBe("");
    await pickDomain();
    setInputValue(titleInput(), "  新标题需求  ");
    await flushAsync();
    expect(buttonByText(document.body, "确认创建").disabled).toBe(false);
    click(buttonByText(document.body, "确认创建"));
    await flushAsync();
    expect(source.createRequirement).toHaveBeenCalledWith({
      projectId: "project-a",
      domainId: "domain-1",
      title: "新标题需求",
      operationId: expect.any(String),
    });
    expect(source.refreshProjects).toHaveBeenCalled();
    await waitFor(() => {
      expect(document.body.querySelector('input[placeholder="填写非空标题"]')).toBeNull();
    });
    await waitFor(() => {
      expect(document.body.textContent).toContain("已创建云龙需求并更新本页。");
    });
  });

  it("创建失败保留草稿与锁定，放弃核对需二次确认且不重发", async () => {
    const { container, source } = setup();
    vi.mocked(source.createRequirement).mockRejectedValue(new Error("网络中断"));
    await flushAsync();
    click(buttonByText(container, "新建需求"));
    await flushAsync();
    await pickDomain();
    setInputValue(titleInput(), "会失败的标题");
    click(buttonByText(document.body, "确认创建"));
    await flushAsync();
    await waitFor(() => {
      expect(document.body.textContent).toContain("未收到创建回执");
    });
    expect(titleInput().readOnly).toBe(true);
    expect(buttonByText(document.body, "放弃核对")).toBeTruthy();
    expect(buttonByText(document.body, "刷新项目")).toBeTruthy();
    click(buttonByText(document.body, "放弃核对"));
    await flushAsync();
    expect(document.body.textContent).toContain("再次提交可能重复");
    click(buttonByText(document.body, "继续核对"));
    await flushAsync();
    expect(buttonByText(document.body, "放弃核对")).toBeTruthy();
    click(buttonByText(document.body, "放弃核对"));
    click(buttonByText(document.body, "确认放弃核对"));
    await flushAsync();
    expect(titleInput().value).toBe("会失败的标题");
    expect(titleInput().readOnly).toBe(false);
    expect(document.body.textContent).not.toContain("放弃核对");
    expect(source.createRequirement).toHaveBeenCalledTimes(1);
  });

  it("待核对回执显示业务号且只能刷新项目、不能重复创建", async () => {
    const { container, source } = setup();
    vi.mocked(source.createRequirement).mockResolvedValue({
      status: "pending",
      irId: "IR777",
    });
    await flushAsync();
    click(buttonByText(container, "新建需求"));
    await flushAsync();
    await pickDomain();
    setInputValue(titleInput(), "待核对标题");
    click(buttonByText(document.body, "确认创建"));
    await flushAsync();
    await waitFor(() => {
      expect(document.body.textContent).toContain("云龙创建结果待核对");
    });
    expect(document.body.textContent).toContain("业务号: IR777");
    vi.mocked(source.refreshProjects).mockClear();
    click(buttonByText(document.body, "刷新项目"));
    await flushAsync();
    expect(source.createRequirement).toHaveBeenCalledTimes(1);
    expect(source.refreshProjects).toHaveBeenCalled();
  });

  it("创建成功但刷新失败时提示不重复创建，刷新成功可关窗", async () => {
    const { container, source } = setup();
    vi.mocked(source.refreshProjects).mockRejectedValueOnce(new Error("目录故障"));
    await flushAsync();
    click(buttonByText(container, "新建需求"));
    await flushAsync();
    await pickDomain();
    setInputValue(titleInput(), "刷新失败标题");
    click(buttonByText(document.body, "确认创建"));
    await flushAsync();
    await waitFor(() => {
      expect(document.body.textContent).toContain(
        "已创建云龙需求，但列表未更新。请刷新项目核对，不要重新创建。",
      );
    });
    expect(
      [...document.body.querySelectorAll("button")].map((b) => b.textContent?.trim()),
    ).not.toContain("放弃核对");
    // 已有回执时“刷新项目”即提交按钮：只刷新目录并关窗，不重复创建
    click(buttonByText(document.body, "刷新项目"));
    await flushAsync();
    expect(source.createRequirement).toHaveBeenCalledTimes(1);
    await waitFor(() => {
      expect(document.body.querySelector('input[placeholder="填写非空标题"]')).toBeNull();
    });
  });

  it("英文界面关键文案", async () => {
    const { container } = setup({ zh: false });
    await flushAsync();
    click(buttonByText(container, "New IR"));
    await flushAsync();
    expect(document.body.textContent).toContain("Create an IR in CloudDragon");
    expect(document.body.textContent).toContain("Confirm create");
  });
});

describe("AIReqProposalDeleteControl", () => {
  function setup(zh = true) {
    const source = makeSource(makeView({ requirements: [makeRequirement()] }));
    const rendered = renderWith(source, <DeleteMount zh={zh} />);
    return { source, ...rendered };
  }

  function DeleteMount({ zh }: { zh: boolean }) {
    const triggerRef = useRef<HTMLButtonElement>(null);
    const handleRef = useRef<AIReqProposalDeleteControlHandle>(null);
    return (
      <>
        <button type="button" ref={triggerRef}>
          行操作按钮
        </button>
        <button type="button" onClick={() => handleRef.current?.open()}>
          打开删除
        </button>
        <AIReqProposalDeleteControl
          ref={handleRef}
          item={makeRequirement()}
          zh={zh}
          actionTrigger={triggerRef}
        />
      </>
    );
  }

  async function openDelete(container: HTMLElement) {
    click(buttonByText(container, "打开删除"));
    await flushAsync();
  }

  it("删除弹窗展示目标，取消恢复焦点，再打开确认后删除并刷新", async () => {
    const { container, source } = setup();
    await flushAsync();
    await openDelete(container);
    expect(document.body.textContent).toContain("删除云龙需求？");
    expect(document.body.textContent).toContain("项目: 项目A");
    expect(document.body.textContent).toContain("编号: IR001");
    expect(document.body.textContent).toContain("标题: 导出完整记录");
    click(buttonByText(document.body, "取消"));
    await flushAsync();
    expect(document.body.textContent).not.toContain("删除云龙需求？");
    expect(source.deleteRequirement).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(document.activeElement?.textContent).toBe("行操作按钮");
    });

    await openDelete(container);
    click(buttonByText(document.body, "确认删除"));
    await flushAsync();
    expect(source.deleteRequirement).toHaveBeenCalledWith({
      projectId: "project-a",
      irId: "IR001",
      operationId: expect.any(String),
    });
    expect(source.refreshProjects).toHaveBeenCalled();
    await waitFor(() => {
      expect(document.body.textContent).not.toContain("删除云龙需求？");
    });
  });

  it("删除失败显示未确认提示；放弃核对后重开以新操作号重新确认", async () => {
    const { container, source } = setup();
    vi.mocked(source.deleteRequirement).mockRejectedValueOnce(new Error("超时"));
    await flushAsync();
    await openDelete(container);
    click(buttonByText(document.body, "确认删除"));
    await flushAsync();
    await waitFor(() => {
      expect(document.body.textContent).toContain("未收到删除回执");
    });
    click(buttonByText(document.body, "刷新项目"));
    await flushAsync();
    expect(source.deleteRequirement).toHaveBeenCalledTimes(1);
    click(buttonByText(document.body, "放弃核对"));
    await flushAsync();
    expect(document.body.textContent).toContain("只结束本次核对，不撤销也不重发删除请求");
    click(buttonByText(document.body, "确认放弃核对"));
    await flushAsync();
    expect(document.body.textContent).not.toContain("删除云龙需求？");
    await openDelete(container);
    expect(document.body.textContent).not.toContain("未收到删除回执");
    click(buttonByText(document.body, "确认删除"));
    await flushAsync();
    const ids = vi.mocked(source.deleteRequirement).mock.calls.map((call) => call[0].operationId);
    expect(ids).toHaveLength(2);
    expect(ids[0]).not.toBe(ids[1]);
  });

  it("待核对回执保留确认框且刷新项目不再删除", async () => {
    const { container, source } = setup();
    vi.mocked(source.deleteRequirement).mockResolvedValue({ status: "pending", irId: "IR001" });
    await flushAsync();
    await openDelete(container);
    click(buttonByText(document.body, "确认删除"));
    await flushAsync();
    await waitFor(() => {
      expect(document.body.textContent).toContain("云龙删除结果待核对");
    });
    expect(document.body.textContent).toContain("刷新项目不会再次删除");
    click(buttonByText(document.body, "刷新项目"));
    await flushAsync();
    expect(source.deleteRequirement).toHaveBeenCalledTimes(1);
  });

  it("已删但刷新失败时不提供放弃核对，只可刷新", async () => {
    const { container, source } = setup();
    vi.mocked(source.refreshProjects).mockRejectedValueOnce(new Error("目录故障"));
    await flushAsync();
    await openDelete(container);
    click(buttonByText(document.body, "确认删除"));
    await flushAsync();
    await waitFor(() => {
      expect(document.body.textContent).toContain("已删除云龙需求，但列表未更新。");
    });
    expect([...document.body.querySelectorAll("button")].map((b) => b.textContent)).not.toContain(
      "放弃核对",
    );
  });

  it("英文确认框文案", async () => {
    const { container } = setup(false);
    await flushAsync();
    await openDelete(container);
    expect(document.body.textContent).toContain("Delete the IR in CloudDragon?");
    expect(document.body.textContent).toContain("Confirm delete");
  });
});

describe("AIReqProposalListActions", () => {
  function setup(options: { member?: boolean; canSend?: boolean } = {}) {
    const view = makeView(options.member === false ? { projectRoleMembers: [] } : {});
    const source = makeSource(view, { canSendToRedZone: options.canSend ?? true });
    const rendered = renderWith(source, <AIReqProposalListActions zh={true} />);
    return { source, ...rendered };
  }

  it("刷新失败提示错误，重试成功后显示已更新状态", async () => {
    const { container, source } = setup();
    vi.mocked(source.refreshProjects).mockRejectedValueOnce(new Error("目录不可达"));
    await flushAsync();
    click(buttonByText(container, "刷新项目"));
    await waitFor(() => {
      expect(container.querySelector('[role="alert"]')?.textContent).toContain("刷新项目失败");
    });

    click(buttonByText(container, "刷新项目"));
    await waitFor(() => {
      expect(container.textContent).toContain("已更新项目和需求。");
    });
    expect(source.refreshProjects).toHaveBeenCalledTimes(2);
  });

  it("红区能力关闭时不渲染项目交接菜单", async () => {
    const { container } = setup({ canSend: false });
    await flushAsync();
    expect(container.textContent).not.toContain("项目交接");
  });

  it("非开发成员交接项禁用并说明只有开发成员可同步", async () => {
    const { container } = setup({ member: false });
    await flushAsync();
    openSelect(buttonByText(container, "项目交接"));
    await flushAsync();
    await settle();
    const item = [...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) =>
      el.textContent?.includes("同步全部项目到红区"),
    );
    expect(item).toBeTruthy();
    expect(item!.getAttribute("data-disabled")).not.toBeNull();
    expect(document.body.textContent).toContain("只有开发成员可以手动同步。");
    expect(document.body.textContent).toContain("每 5 分钟检查一次，内容变化或上次发送未确认时才自动同步");
  });

  it("开发成员经确认框同步并展示交接统计", async () => {
    const { container, source } = setup();
    await flushAsync();
    openSelect(buttonByText(container, "项目交接"));
    await flushAsync();
    const item = [...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) =>
      el.textContent?.includes("同步全部项目到红区"),
    )!;
    pickItem(item);
    await flushAsync();
    await waitFor(() => {
      expect(document.body.textContent).toContain("同步全部项目到红区？");
    });
    click(buttonByText(document.body, "确认同步"));
    await flushAsync();
    expect(source.syncRequirementList).toHaveBeenCalledTimes(1);
    await waitFor(() => {
      expect(container.textContent).toContain("已提交交接：2 个项目，7 条需求，3 份文档。");
      expect(container.querySelector("[aria-label='本次手动交接']")?.textContent).toContain("#7 · 发送已确认");
    });
  });

  it("红区交接进展默认不占版面，打开入口后显示接纳水位及待落地项目", async () => {
    const { container, source } = setup({ canSend: false });
    vi.mocked(source.readHandoffStatus).mockResolvedValue({
      zone: "red", status: "accepted", sequence: 42, documentCount: 1,
      updatedAt: Date.UTC(2026, 10, 12, 8), pendingProjects: ["project-a"],
      reason: "项目目录未配置",
    });
    await flushAsync();
    click(buttonByText(container, "刷新项目"));
    await waitFor(() => {
      expect(source.readHandoffStatus).toHaveBeenCalled();
    });
    expect(buttonByLabel(container, "本区交接进度")).toBeTruthy();
    expect(container.textContent).not.toContain("红区接收");
    expect(document.body.querySelector("[role='status'][aria-label='本区交接进度']")).toBeNull();

    click(buttonByLabel(container, "本区交接进度"));
    await waitFor(() => {
      const opened = document.body.querySelector("[role='status'][aria-label='本区交接进度']");
      expect(opened?.textContent).toContain("红区接收 #42 · 已接纳，正文待落地");
    });
    const status = document.body.querySelector("[role='status'][aria-label='本区交接进度']");
    expect(status?.textContent).toContain("待落地项目：项目A");
    expect(status?.textContent).toContain("项目目录未配置");
    expect(status?.querySelector("time")?.dateTime).toBe("2026-11-12T08:00:00.000Z");
    expect(status?.textContent).not.toContain("发送已确认");
  });

  it("同步失败显示红区同步失败提示", async () => {
    const { container, source } = setup();
    vi.mocked(source.syncRequirementList).mockRejectedValue(new Error("交接中断"));
    await flushAsync();
    openSelect(buttonByText(container, "项目交接"));
    await flushAsync();
    const item = [...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) =>
      el.textContent?.includes("同步全部项目到红区"),
    )!;
    pickItem(item);
    await flushAsync();
    click(buttonByText(document.body, "确认同步"));
    await flushAsync();
    await waitFor(() => {
      expect(container.querySelector('[role="alert"]')?.textContent).toContain("红区同步失败");
    });
  });
});
