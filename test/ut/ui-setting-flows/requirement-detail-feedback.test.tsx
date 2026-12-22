// @vitest-environment jsdom
import { act } from "react";
import { afterEach, expect, it, vi } from "bun:test";
import {
  AIREQ_REQUIREMENT_COMMENT_MAX_LENGTH,
  type AIReqRequirementComment,
  type AIReqRequirementDetails,
} from "../../../packages/services/src/aireq/index.js";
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
  renderWith,
  setInputValue,
  waitFor,
} from "../ui-proposals/helpers.js";

const target = { projectId: "project-a", irId: "IR001" };

function details() {
  return (
    <Dialog open>
      <AIReqRequirementDetailsContent item={makeRequirement()} zh onDiscuss={vi.fn()} />
    </Dialog>
  );
}

function composer(root: ParentNode) {
  const textarea = root.querySelector<HTMLTextAreaElement>('textarea[aria-label="评论内容"]');
  if (!textarea) throw new Error("Missing comment composer");
  return textarea;
}

afterEach(() => vi.unstubAllGlobals());

it("verifies an unconfirmed deletion against the latest comments without deleting twice or dropping a draft", async () => {
  const source = makeSource();
  const removal = Promise.withResolvers<null>();
  const reread = Promise.withResolvers<AIReqRequirementComment[]>();
  const existing = { id: "cloud-comment-1", body: "待核对的历史评论" };
  const remaining = { id: "cloud-comment-2", body: "仍保留的并行评论" };
  vi.mocked(source.readRequirementComments)
    .mockResolvedValueOnce([existing, remaining])
    .mockReturnValueOnce(reread.promise);
  vi.mocked(source.deleteRequirementComment).mockReturnValueOnce(removal.promise);
  const { container } = renderWith(source, details(), { withStore: true });
  await waitFor(() => expect(container.textContent).toContain("2 条"));
  const input = composer(container);
  setInputValue(input, "与删除无关的草稿");
  const remove = buttonByLabel(container, "删除评论 1");
  click(remove);
  const confirmation = document.body.querySelector<HTMLElement>("[role='alertdialog']");
  if (!confirmation) throw new Error("Missing delete confirmation");
  click(buttonByText(confirmation, "确认删除"));
  expect(buttonByText(confirmation, "删除中…").disabled).toBe(true);
  expect(buttonByText(confirmation, "取消").disabled).toBe(true);
  keyDown(confirmation, { key: "Escape" });
  expect(confirmation.isConnected).toBe(true);
  expect(input.readOnly).toBe(true);
  await act(async () => removal.reject(new Error("receipt connection closed")));
  await waitFor(() => expect(document.activeElement).toBe(input));
  expect(container.querySelector('[role="alert"]')?.textContent).toBe(
    "评论删除未确认，请先重新加载评论。",
  );
  expect(container.textContent).toContain(existing.body);
  expect(buttonByText(container, "发表评论").disabled).toBe(true);
  expect(remove.disabled).toBe(true);

  click(buttonByText(container, "重新加载评论"));
  expect(buttonByText(container, "重新加载评论").disabled).toBe(true);
  expect(container.textContent).toContain("正在加载评论…");
  await act(async () => reread.resolve([remaining]));
  expect(container.textContent).toContain("1 条");
  expect(container.textContent).not.toContain(existing.body);
  expect(container.textContent).toContain(remaining.body);
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(buttonByText(container, "发表评论").disabled).toBe(false);
  expect(input.value).toBe("与删除无关的草稿");
  expect(source.deleteRequirementComment).toHaveBeenCalledExactlyOnceWith(target, existing.id);
  expect(source.addRequirementComment).not.toHaveBeenCalled();
});

it("keeps a confirmed post visible when the automatic read fails and preserves the next draft through reload", async () => {
  const source = makeSource();
  const posting = Promise.withResolvers<AIReqRequirementComment>();
  const reread = Promise.withResolvers<AIReqRequirementComment[]>();
  const old = { id: "comment-1", body: "历史验收记录" };
  const accepted = { id: "comment-2", body: "建议补充回滚说明" };
  vi.mocked(source.readRequirementComments)
    .mockResolvedValueOnce([old])
    .mockReturnValueOnce(reread.promise)
    .mockResolvedValueOnce([old, accepted]);
  vi.mocked(source.addRequirementComment).mockReturnValueOnce(posting.promise);
  const { container } = renderWith(source, details(), { withStore: true });
  await waitFor(() => expect(container.textContent).toContain(old.body));
  const input = composer(container);
  expect(input.maxLength).toBe(AIREQ_REQUIREMENT_COMMENT_MAX_LENGTH);
  setInputValue(input, " \n ");
  expect(buttonByText(container, "发表评论").disabled).toBe(true);
  expect(source.addRequirementComment).not.toHaveBeenCalled();

  setInputValue(input, accepted.body);
  click(buttonByText(container, "发表评论"));
  expect(buttonByText(container, "发布中…").disabled).toBe(true);
  expect(input.readOnly).toBe(true);
  await act(async () => posting.resolve(accepted));
  expect(container.textContent).toContain("正在加载评论…");
  expect(container.textContent).toContain(accepted.body);
  expect(input.value).toBe("");
  setInputValue(input, "验收时也检查历史记录");
  await act(async () => reread.reject(new Error("comment read failed")));
  expect(container.textContent).toContain("评论已发布。");
  expect(container.querySelector('[role="alert"]')?.textContent).toBe("评论加载失败。");
  expect(container.textContent).toContain(accepted.body);
  expect(buttonByText(container, "发表评论").disabled).toBe(true);
  click(buttonByText(container, "重新加载评论"));
  await waitFor(() => expect(container.textContent).toContain("2 条"));
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(buttonByText(container, "发表评论").disabled).toBe(false);
  expect(input.value).toBe("验收时也检查历史记录");
  expect(source.addRequirementComment).toHaveBeenCalledExactlyOnceWith(target, accepted.body);
});

it.each([
  {
    label: "a member of another project",
    memberships: [
      { projectId: "project-b", employeeId: "s12345678", role: "development" as const },
    ],
    canEditCloudRequirements: true,
  },
  {
    label: "a local developer without cloud editing capability",
    memberships: [
      { projectId: "project-a", employeeId: "s12345678", role: "development" as const },
    ],
    canEditCloudRequirements: false,
  },
])(
  "shows readable details but no field editor for $label",
  async ({ memberships, canEditCloudRequirements }) => {
    const source = makeSource(makeView({ projectRoleMembers: [...memberships] }), {
      canEditCloudRequirements,
    });
    vi.mocked(source.readRequirementDetails).mockResolvedValue(
      makeDetails({ description: " \n " }),
    );
    const { container } = renderWith(source, details(), { withStore: true });
    await waitFor(() => expect(container.textContent).toContain("暂无评论"));
    expect(container.querySelector('section[aria-label="描述"]')?.textContent).toContain(
      "暂无正文",
    );
    const fields = container.querySelector('aside[aria-label="需求信息"]');
    expect(fields?.textContent).toContain("优先级");
    expect(fields?.textContent).toContain("高");
    expect(fields?.textContent).not.toContain("编辑字段");
    expect(source.readRequirementEditFields).not.toHaveBeenCalled();
    expect(composer(container).readOnly).toBe(false);
  },
);

it("keeps the selected original request when the previous read fails late and explains its empty description", async () => {
  const source = makeSource();
  const original = Promise.withResolvers<AIReqRequirementDetails>();
  vi.mocked(source.readRequirementDetails)
    .mockReturnValueOnce(original.promise)
    .mockResolvedValueOnce(makeDetails({ description: " \n " }));
  const body = (irId: string) => (
    <AIReqRequirementDetailsContent originalOnly projectId={target.projectId} irId={irId} zh />
  );
  const { container, rerender } = renderWith(source, body(target.irId), {
    withAIReq: false,
    withSidePane: false,
    withStore: true,
  });
  rerender(body("IR002"));
  await waitFor(() =>
    expect(container.querySelector("article")?.textContent).toContain("云龙未提供描述。"),
  );
  await act(async () => original.reject(new Error("old scope unavailable")));
  await flushAsync();
  expect(container.querySelector("article h2")?.textContent).toBe("云龙原文 · IR002");
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(source.readRequirementComments).not.toHaveBeenCalled();
});
