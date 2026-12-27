// @vitest-environment jsdom
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "bun:test";
import type {
  AIReqRequirementComment,
  AIReqRequirementDetails,
  AIReqRequirementGroup,
} from "../../../packages/services/src/aireq/index.js";
import { useAIReq } from "../../../packages/ui/src/aireq/AIReqContext.js";
import { AIReqRequirementDetailsContent } from "../../../packages/ui/src/aireq/proposals/AIReqRequirementDetailsContent.js";
import { Dialog } from "../../../packages/ui/src/components/ui/dialog.js";
import {
  buttonByLabel,
  buttonByText,
  click,
  flushAsync,
  keyDown,
  makeDetails,
  makeRequirement,
  makeSource,
  makeView,
  pickItem,
  renderWith,
  setInputValue,
  waitFor,
} from "./helpers.js";

const target = { projectId: "project-a", irId: "IR001" };

function Details({
  item = makeRequirement(),
  zh = true,
}: {
  item?: AIReqRequirementGroup;
  zh?: boolean;
}) {
  return (
    <Dialog open>
      <AIReqRequirementDetailsContent item={item} zh={zh} onDiscuss={vi.fn()} />
    </Dialog>
  );
}

function composer(container: HTMLElement) {
  const input = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="评论内容"]');
  if (!input) throw new Error("评论编辑器尚未加载");
  return input;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("需求详情与历史", () => {
  it("读失败后重试；查看历史再跳回评论，并把焦点交给目标区块", async () => {
    const source = makeSource();
    vi.mocked(source.readRequirementDetails)
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue(
        makeDetails({
          operationHistory: [
            {
              id: "confirm-1",
              type: "confirmRequirements",
              version: 4,
              occurredAt: "2026-11-12T00:00:00Z",
              employeeId: "s12345678",
            },
          ],
        }),
      );
    const { container } = renderWith(source, <Details />, { withStore: true });
    expect(container.textContent).toContain("正在加载需求详情");
    await waitFor(() =>
      expect(container.querySelector('[role="alert"]')?.textContent).toBe("需求详情加载失败。"),
    );
    click(buttonByText(container, "重试"));
    await waitFor(() => expect(container.textContent).toContain("完整需求正文"));
    expect(vi.mocked(source.readRequirementDetails).mock.calls).toEqual([[target], [target]]);

    click(buttonByText(container, "操作历史"));
    const history = container.querySelector('section[aria-label="操作历史"]');
    expect(history?.textContent).toContain("需求文档定版 · V4");
    expect(container.querySelector("[inert]")?.textContent).toContain("完整需求正文");
    click(buttonByText(container, "跳至评论"));
    expect(container.querySelector('section[aria-label="操作历史"]')).toBeNull();
    expect(document.activeElement).toBe(container.querySelector('section[aria-label="评论"]'));
    click(buttonByText(container, "跳至描述"));
    expect(document.activeElement).toBe(container.querySelector('section[aria-label="描述"]'));
  });

  it("未激活不读原文，切换 IR 时迟到正文不覆盖当前目标", async () => {
    const source = makeSource();
    const old = Promise.withResolvers<AIReqRequirementDetails>();
    vi.mocked(source.readRequirementDetails)
      .mockImplementationOnce(() => old.promise)
      .mockResolvedValue(makeDetails({ description: "新目标的正文" }));
    const body = (irId: string, active = true) => (
      <AIReqRequirementDetailsContent
        originalOnly
        projectId={target.projectId}
        irId={irId}
        zh={false}
        active={active}
      />
    );
    const { container, rerender } = renderWith(source, body("IR001", false), {
      withAIReq: false,
      withSidePane: false,
      withStore: true,
    });
    await flushAsync();
    expect(source.readRequirementDetails).not.toHaveBeenCalled();
    rerender(body("IR001"));
    expect(source.readRequirementDetails).toHaveBeenCalledWith(target);
    rerender(body("IR002"));
    await waitFor(() => expect(container.textContent).toContain("新目标的正文"));
    await act(async () => old.resolve(makeDetails({ description: "过时的旧正文" })));
    expect(container.querySelector("article")?.textContent).toContain("IR002");
    expect(container.textContent).not.toContain("过时的旧正文");
    expect(source.readRequirementComments).not.toHaveBeenCalled();
    vi.mocked(source.readRequirementDetails).mockResolvedValue(makeDetails({ description: "  " }));
    rerender(body("IR003"));
    await waitFor(() =>
      expect(container.querySelector("article")?.textContent).toContain(
        "No description in CloudDragon.",
      ),
    );
  });

  it("有权限可编辑字段且回执更新详情；关闭评论能力时不读取评论", async () => {
    const source = makeSource(makeView(), { canAccessCloudComments: false });
    vi.mocked(source.editRequirementField).mockResolvedValue({
      target,
      status: "confirmed",
      detail: makeDetails({
        description: "回执中的新正文。",
        fields: [{ name: "piName", value: "发布二" }],
      }),
    });
    const { container } = renderWith(source, <Details />, { withStore: true });
    await waitFor(() => expect(container.textContent).toContain("完整需求正文"));
    expect(source.readRequirementComments).not.toHaveBeenCalled();
    expect(container.querySelector('nav[aria-label="详情导航"]')).toBeNull();
    click(buttonByText(container, "编辑字段"));
    await waitFor(() =>
      expect(container.querySelector('aside[aria-label="编辑字段"]')?.textContent).toContain(
        "标题与描述",
      ),
    );
    click(buttonByLabel(container, "编辑标题"));
    const title = container.querySelector<HTMLInputElement>("form input");
    if (!title) throw new Error("标题表单未打开");
    setInputValue(title, "修订需求");
    click(buttonByText(container, "保存"));
    await waitFor(() => expect(container.textContent).toContain("回执中的新正文。"));
    click(buttonByText(container, "返回需求信息"));
    expect(container.querySelector('aside[aria-label="需求信息"]')?.textContent).toContain(
      "发布二",
    );
  });

  it("刷新成功推进工作流版本后，已打开的原文重读为新正文", async () => {
    const source = makeSource();
    vi.mocked(source.readWorkflow).mockResolvedValue(makeView({ revision: 1 }));
    vi.mocked(source.refreshProjects).mockResolvedValue(makeView({ revision: 2 }));
    vi.mocked(source.readRequirementDetails)
      .mockResolvedValueOnce(makeDetails({ description: "刷新前的原文" }))
      .mockResolvedValue(makeDetails({ description: "刷新后的原文" }));
    function OriginalWithRefresh() {
      const ai = useAIReq()!;
      return (
        <>
          <button type="button" onClick={() => void ai.refreshProjects()}>
            refresh-project
          </button>
          <AIReqRequirementDetailsContent
            originalOnly
            projectId={target.projectId}
            irId={target.irId}
            zh
          />
        </>
      );
    }
    const { container } = renderWith(source, <OriginalWithRefresh />, { withStore: true });
    await waitFor(() => expect(container.textContent).toContain("刷新前的原文"));
    expect(source.readRequirementDetails).toHaveBeenCalledTimes(1);
    click(buttonByText(container, "refresh-project"));
    await waitFor(() => expect(container.textContent).toContain("刷新后的原文"));
    expect(container.textContent).not.toContain("刷新前的原文");
    expect(source.readRequirementDetails).toHaveBeenCalledTimes(2);
  });
});

describe("需求详情评论", () => {
  it("读取失败时禁止写入；重读后保留草稿直到发布，并更新评论与计数", async () => {
    const source = makeSource();
    const comments: AIReqRequirementComment[] = [
      { id: "old", body: "已记录历史评论", author: "s87654321" },
    ];
    vi.mocked(source.readRequirementComments)
      .mockRejectedValueOnce(new Error("offline"))
      .mockImplementation(async () => [...comments]);
    vi.mocked(source.addRequirementComment).mockImplementation(async (_ref, body) => {
      const comment = { id: "new", body };
      comments.push(comment);
      return comment;
    });
    const { container } = renderWith(source, <Details />, { withStore: true });
    await waitFor(() => expect(container.textContent).toContain("评论加载失败。"));
    const input = composer(container);
    setInputValue(input, "建议补充审计记录");
    expect(buttonByText(container, "发表评论").disabled).toBe(true);
    click(buttonByText(container, "重新加载评论"));
    await waitFor(() => expect(buttonByText(container, "发表评论").disabled).toBe(false));
    click(buttonByText(container, "发表评论"));
    await waitFor(() => expect(container.textContent).toContain("评论已发布。"));
    expect(source.addRequirementComment).toHaveBeenCalledExactlyOnceWith(
      target,
      "建议补充审计记录",
    );
    expect(container.querySelector('section[aria-label="评论 2"]')?.textContent).toContain(
      "建议补充审计记录",
    );
    expect(input.value).toBe("");
    expect(document.activeElement).toBe(input);
  });

  it("切换同编号的需求到另一项目后，旧发布回执不清空新项目草稿或重读新项目评论", async () => {
    const nextTarget = { projectId: "project-b", irId: target.irId };
    const source = makeSource();
    const posting = Promise.withResolvers<AIReqRequirementComment>();
    const posted = { id: "posted-a", body: "仅提交到项目 A 的评论" };
    const existing = { id: "existing-b", body: "仅属于项目 B 的历史评论" };
    vi.mocked(source.readRequirementComments).mockImplementation(async ({ projectId }) =>
      projectId === nextTarget.projectId ? [existing] : [],
    );
    vi.mocked(source.addRequirementComment).mockReturnValueOnce(posting.promise);
    const { container, rerender } = renderWith(source, <Details />, { withStore: true });
    await waitFor(() => expect(container.textContent).toContain("暂无评论"));
    setInputValue(composer(container), posted.body);
    click(buttonByText(container, "发表评论"));
    expect(source.addRequirementComment).toHaveBeenCalledExactlyOnceWith(target, posted.body);

    rerender(<Details item={makeRequirement({ projectId: nextTarget.projectId, id: nextTarget.irId })} />);
    await waitFor(() => expect(container.textContent).toContain(existing.body));
    const input = composer(container);
    const draft = "项目 B 尚未提交的评论";
    expect(input.readOnly).toBe(false);
    setInputValue(input, draft);

    await act(async () => posting.resolve(posted));
    expect(composer(container).value).toBe(draft);
    expect(container.textContent).toContain(existing.body);
    expect(container.textContent).not.toContain(posted.body);
    expect(container.textContent).not.toContain("评论已发布。");
    expect(buttonByText(container, "发表评论").disabled).toBe(false);
    expect(
      vi.mocked(source.readRequirementComments).mock.calls.filter(
        ([request]) => request.projectId === nextTarget.projectId,
      ),
    ).toEqual([[nextTarget]]);
    expect(source.addRequirementComment).toHaveBeenCalledTimes(1);
  });

  it("发布未确认时保留原评论草稿且阻止重发，成功回读后才恢复发布", async () => {
    const source = makeSource();
    vi.mocked(source.addRequirementComment).mockRejectedValueOnce(new Error("lost receipt"));
    const { container } = renderWith(source, <Details />, { withStore: true });
    await waitFor(() => expect(container.textContent).toContain("暂无评论"));
    const input = composer(container);
    setInputValue(input, "待核对的内容");
    click(buttonByText(container, "发表评论"));
    await waitFor(() =>
      expect(container.textContent).toContain("评论提交未确认，请先重新加载评论。"),
    );
    expect(input.value).toBe("待核对的内容");
    expect(buttonByText(container, "发表评论").disabled).toBe(true);
    expect(source.addRequirementComment).toHaveBeenCalledTimes(1);
    click(buttonByText(container, "重新加载评论"));
    await waitFor(() => expect(buttonByText(container, "发表评论").disabled).toBe(false));
    expect(input.value).toBe("待核对的内容");
  });

  it("保存换域回执后按新域重读评论，旧域条目不再保留", async () => {
    const source = makeSource();
    const oldComment = { id: "old-domain", body: "旧域专属评论" };
    const newComment = { id: "new-domain", body: "新域专属评论" };
    const baseFields = makeDetails().fields.filter(({ name }) => name !== "domain");
    vi.mocked(source.readRequirementDetails).mockResolvedValue(
      makeDetails({ fields: [...baseFields, { name: "domain", value: "domain-1" }] }),
    );
    vi.mocked(source.editRequirementField).mockResolvedValue({
      status: "confirmed",
      target,
      detail: makeDetails({ fields: [...baseFields, { name: "domain", value: "domain-2" }] }),
    });
    vi.mocked(source.readRequirementComments)
      .mockResolvedValueOnce([oldComment])
      .mockResolvedValue([newComment]);
    const { container } = renderWith(source, <Details />, { withStore: true });
    await waitFor(() => expect(container.textContent).toContain(oldComment.body));
    setInputValue(composer(container), "仍属于这条需求的评论草稿");
    click(buttonByText(container, "编辑字段"));
    await waitFor(() =>
      expect(container.querySelector('aside[aria-label="编辑字段"]')?.textContent).toContain(
        "标题与描述",
      ),
    );
    click(buttonByLabel(container, "编辑需求空间"));
    await waitFor(() =>
      expect(container.querySelector('aside[aria-label="编辑字段"] form')).not.toBeNull(),
    );
    const trigger = container.querySelector<HTMLButtonElement>(
      'aside[aria-label="编辑字段"] form button[role="combobox"]',
    );
    if (!trigger) throw new Error("需求空间下拉尚未渲染");
    click(trigger);
    await flushAsync();
    const option = [...document.body.querySelectorAll<HTMLElement>('[role="option"]')].find((el) =>
      el.textContent?.includes("领域二"),
    );
    if (!option) throw new Error("需求空间选项尚未渲染");
    pickItem(option);
    await flushAsync();
    click(buttonByText(container, "保存"));
    await waitFor(() => expect(container.textContent).toContain(newComment.body));
    expect(container.textContent).not.toContain(oldComment.body);
    expect(composer(container).value).toBe("仍属于这条需求的评论草稿");
    expect(source.editRequirementField).toHaveBeenCalledWith(target, {
      field: "domain",
      value: "domain-2",
      format: "text",
      expected: "domain-1",
    });
    expect(source.readRequirementComments).toHaveBeenCalledTimes(2);
  });

  it("评论可全屏阅读；仅有业务 ID 的评论可删除，取消不写入，成功后聚焦评论输入", async () => {
    const source = makeSource();
    const comments = [
      { id: "cloud-1", body: "**待删除评论**", author: "s87654321", createdAt: "2026-12-01" },
      { id: null, body: "无法定位的旧评论" },
    ];
    vi.mocked(source.readRequirementComments).mockImplementation(async () => [...comments]);
    vi.mocked(source.deleteRequirementComment).mockImplementation(async (_ref, id) => {
      const index = comments.findIndex((comment) => comment.id === id);
      if (index >= 0) comments.splice(index, 1);
      return null;
    });
    const { container } = renderWith(source, <Details />, { withStore: true });
    await waitFor(() => expect(container.textContent).toContain("待删除评论"));
    expect(container.querySelector('[aria-label="删除评论 2"]')).toBeNull();
    click(buttonByLabel(container, "全屏阅读 · 评论 1"));
    const fullscreen = document.body.querySelector('[role="dialog"]');
    expect(fullscreen?.querySelector("strong")?.textContent).toBe("待删除评论");
    expect(fullscreen?.textContent).toContain("87654321 · 2026-12-01");
    keyDown(fullscreen!, { key: "Escape" });
    await flushAsync();
    const deleteButton = buttonByLabel(container, "删除评论 1");
    click(deleteButton);
    expect(document.body.querySelector('[role="alertdialog"]')?.textContent).toContain(
      "删除后无法恢复",
    );
    click(buttonByText(document.body, "取消"));
    expect(source.deleteRequirementComment).not.toHaveBeenCalled();
    await waitFor(() => expect(document.activeElement).toBe(deleteButton));
    click(deleteButton);
    click(buttonByText(document.body, "确认删除"));
    await waitFor(() => expect(container.textContent).toContain("评论已删除。"));
    expect(source.deleteRequirementComment).toHaveBeenCalledExactlyOnceWith(target, "cloud-1");
    expect(container.textContent).not.toContain("待删除评论");
    expect(container.textContent).toContain("无法定位的旧评论");
    await waitFor(() => expect(document.activeElement).toBe(composer(container)));
  });

  it("仅在重新核对定版并确认后才发送正文，发送挂起时禁用手工评论", async () => {
    const item = makeRequirement({
      documentVersion: {
        number: 3,
        confirmation: { employeeId: "s12345678", confirmedAt: "2026-12-01T00:00:00Z" },
      },
    });
    const content = "已确认的需求正文";
    const source = makeSource(
      makeView({
        requirements: [item],
        materials: [
          {
            ...target,
            kind: "ir",
            path: item.documentPath,
            content,
            valid: true,
            sha256: "v3",
            size: content.length,
          },
        ],
      }),
    );
    const gate = Promise.withResolvers<AIReqRequirementComment>();
    vi.mocked(source.addRequirementDocumentComment).mockImplementation(() => gate.promise);
    const { container } = renderWith(source, <Details item={item} />, { withStore: true });
    await waitFor(() =>
      expect(buttonByText(container, "将本需求正文发到云龙评论").disabled).toBe(false),
    );
    click(buttonByText(container, "将本需求正文发到云龙评论"));
    await waitFor(() =>
      expect(document.body.querySelector('[role="alertdialog"]')?.textContent).toContain(
        "已定版 V3",
      ),
    );
    expect(source.addRequirementDocumentComment).not.toHaveBeenCalled();
    click(buttonByText(document.body, "确认发送"));
    await waitFor(() => expect(container.textContent).toContain("正在发送 V3，已发送 0/1 条。"));
    setInputValue(composer(container), "先写草稿");
    expect(buttonByText(container, "发表评论").disabled).toBe(true);
    expect(source.addRequirementDocumentComment).toHaveBeenCalledExactlyOnceWith(target, {
      version: 3,
      part: 1,
      batchId: expect.any(String),
    });
    await act(async () => gate.resolve({ id: "posted", body: content }));
    await waitFor(() =>
      expect(container.textContent).toContain("需求文档 V3 已发送，共 1 条评论。"),
    );
  });
});
