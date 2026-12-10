import { confirmRedZoneSync } from "./aireq-discussion-browser.ts";
import { expect, test, type Locator } from "@playwright/test";
import {
  configureDiscussionWorkspace,
  openDiscussion,
  openProject,
  redAdministrator,
  signIn,
  startDiscussionProject,
  yellowEmployee,
} from "./aireq-discussion-browser.ts";
import { e2eWebOrigin } from "./runtime.ts";

const collaborationProject = "协作平台开发";
const discussion = { id: "IR20990101000003", title: "明确需求延期的通知范围" };
const otherDiscussion = { id: "IR20990101000006", title: "比较不同工艺角的时序报告" };
const sharedDiscussion = { id: "IR20990101000008", title: "导出 DRC 分类摘要" };
const repeatedMessage = "AIReq E2E 再确认一次范围";
const repeatedReply = "请继续核对需求范围。";

function bubbles(container: Locator, text: string) {
  return container.locator("[data-v4-user-input-bubble]").filter({ hasText: text });
}

async function expectAlignedTurns(timeline: Locator) {
  const turns = timeline.locator("[data-v4-turn-unit]").filter({ hasText: repeatedMessage });
  await expect(turns).toHaveCount(2);
  const positions = [];
  for (const turn of await turns.all()) {
    const user = bubbles(turn, repeatedMessage);
    const assistant = turn.getByText(repeatedReply, { exact: true });
    await expect(user).toHaveCount(1);
    await expect(assistant).toHaveCount(1);
    const [prompt, reply] = await Promise.all([user.boundingBox(), assistant.boundingBox()]);
    if (!prompt || !reply) throw new Error("同一轮的用户消息与回复必须都有布局位置。");
    expect(prompt.y).toBeLessThan(reply.y);
    positions.push({ userRight: prompt.x + prompt.width, replyLeft: reply.x });
  }
  const [first, second] = positions;
  expect(Math.abs(first!.userRight - second!.userRight)).toBeLessThanOrEqual(1);
  expect(Math.abs(first!.replyLeft - second!.replyLeft)).toBeLessThanOrEqual(1);
}

for (const { agent, zone, introduction } of [
  {
    agent: "需求",
    zone: "yellow",
    introduction: "请举一次实际操作，说明输入是什么、预期得到什么结果。",
  },
  {
    agent: "方案",
    zone: "red",
    introduction: "可让方案 Agent 基于当前需求和项目代码，起草或修改技术方案。",
  },
] as const) {
  test(`${zone} ${agent}讨论：相同输入各成一轮，分栏对齐，切换 IR 后各自保留历史与草稿`, async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width: 1100, height: 700 });
    await startDiscussionProject(page, zone, collaborationProject);
    const chat = await openDiscussion(page, agent, discussion);
    await expect(chat.workspace.getByText(introduction, { exact: true })).toBeVisible();
    await expect(chat.workspace.getByRole("group", { name: "代理对话", exact: true })).toHaveCount(
      0,
    );
    await expect(
      chat.workspace.getByRole("button", { name: /^切换到(?:需求|方案) Agent$/ }),
    ).toBeHidden();
    await expect(
      chat.workspace.getByText("协作平台开发 / 未分配版本", { exact: true }),
    ).toBeVisible();

    const replies = chat.timeline.getByText(repeatedReply, { exact: true });
    for (const count of [1, 2]) {
      await chat.composer.fill(repeatedMessage);
      await chat.send.click();
      await expect(replies).toHaveCount(count, { timeout: 30_000 });
      await expect(chat.stop).toBeHidden();
      const dock = chat.workspace.locator("[data-v4-composer-dock]");
      await expect
        .poll(
          async () => {
            const [outer, composer] = await Promise.all([
              dock.boundingBox(),
              chat.composerGroup.boundingBox(),
            ]);
            return outer && composer ? Math.abs(composer.y - outer.y) : Infinity;
          },
          { timeout: 10_000 },
        )
        .toBeLessThanOrEqual(2);
    }
    await expectAlignedTurns(chat.timeline);
    await chat.workspace.getByRole("button", { name: "查看云龙原文", exact: true }).press("Enter");
    const side = page.getByRole("complementary", { name: "右侧工作区", exact: true });
    await expect(
      side.getByRole("tab", { name: `${discussion.title} · 云龙原文`, exact: true }),
    ).toBeFocused();
    await expectAlignedTurns(chat.timeline);
    await side.getByRole("button", { name: "收起文档", exact: true }).press("Enter");
    await expect(side).toBeHidden();
    await expectAlignedTurns(chat.timeline);

    const firstDraft = "先列出通知范围，不发送。";
    const otherDraft = "先比较时序工艺角，不发送。";
    await chat.composer.fill(firstDraft);
    await chat.back.click();
    await openDiscussion(page, agent, otherDiscussion);
    await expect(
      chat.workspace.getByText("协作平台开发 / 时序签核", { exact: true }),
    ).toBeVisible();
    await expect(chat.composer).toHaveText("");
    await expect(replies).toHaveCount(0);
    await chat.composer.fill(otherDraft);
    await chat.back.click();
    await openDiscussion(page, agent, discussion);
    await expect(chat.composer).toHaveText(firstDraft);
    await expectAlignedTurns(chat.timeline);
    await chat.back.click();
    await openDiscussion(page, agent, otherDiscussion);
    await expect(chat.composer).toHaveText(otherDraft);
    await expect(replies).toHaveCount(0);
  });
}

for (const [zone, agent, employee, reader] of [
  ["yellow", "需求", yellowEmployee, "a00000002"],
  ["red", "方案", redAdministrator, redAdministrator],
] as const) {
  test(`${zone} ${agent}讨论：跨客户端停止只退回原发送者的未交付正文和附件，重连后可显式重发`, async ({
    browser,
    page,
  }) => {
    test.setTimeout(90_000);
    const project = "工作台开发";
    const activePrompt = "AIReq E2E 停止前的进行中回合";
    const guide = "AIReq E2E 需要保留的引导输入";
    const nextDraft = "停止前继续编辑的草稿";
    const observerDraft = "另一位参与者的独立草稿";
    const fileBody = `DRC 分类摘要：${"保留原始记录 DRC-01。".repeat(1_200)}摘要结束。`;

    await page.goto("/");
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"], {
      origin: new URL(page.url()).origin,
    });
    await signIn(page, zone === "red" ? redAdministrator : yellowEmployee);
    if (zone === "red") {
      await openProject(page, project);
      await page.getByRole("button", { name: "项目交接", exact: true }).click();
      await page.getByRole("menuitem", { name: "同步全部项目到红区", exact: true }).click();
      await confirmRedZoneSync(page);
      await expect(page.getByText(/^已提交交接：/)).toBeVisible();
      await page.goto(e2eWebOrigin(zone));
      await page.context().grantPermissions(["clipboard-read", "clipboard-write"], {
        origin: e2eWebOrigin(zone),
      });
      await signIn(page, employee);
    }
    // 两区分别配置项目工作目录；红区交接不能代替当前区的首发准备。
    await configureDiscussionWorkspace(page, zone, project);
    await openProject(page, project);
    const author = await openDiscussion(page, agent, sharedDiscussion);
    await author.composer.fill(repeatedMessage);
    await author.send.click();
    await expect(author.timeline.getByText(repeatedReply, { exact: true })).toBeVisible({
      timeout: 30_000,
    });
    await expect(author.stop).toBeHidden();

    const observerContext = await browser.newContext({ locale: "zh-CN" });
    try {
      const observerPage = await observerContext.newPage();
      await observerPage.goto(new URL("/", page.url()).href);
      await signIn(observerPage, reader);
      await openProject(observerPage, project);
      const observer = await openDiscussion(observerPage, agent, sharedDiscussion);
      await expect(observer.timeline.getByText(repeatedReply, { exact: true })).toBeVisible();
      await observer.composer.fill(observerDraft);

      await page.bringToFront();
      await page.evaluate((text) => navigator.clipboard.writeText(text), fileBody);
      await author.composer.fill(activePrompt);
      await author.send.click();
      await expect(author.timeline.getByText("正在核对需求边界。", { exact: true })).toBeVisible({
        timeout: 30_000,
      });
      await expect(author.stop).toBeEnabled();
      await expect(author.send).toBeHidden();
      await expect(observer.send).toBeEnabled();
      await expect(observer.stop).toBeHidden();
      await author.composer.fill(guide);
      await author.composer.press("ControlOrMeta+v");
      const draftAttachment = author.composerGroup.getByText(/^粘贴文本 · \d+ 行$/);
      await expect(draftAttachment).toBeVisible();
      await expect(author.composer).toHaveText(guide);
      await expect(author.stop).toBeHidden();
      await author.send.click();
      const pending = author.workspace.locator("[data-v4-pending-guide-list]");
      await expect(bubbles(pending, guide)).toHaveCount(1);
      const pendingFile = pending.getByText(/^pasted-text-\d{8}-\d{6}\.txt$/);
      await expect(pendingFile).toBeVisible();
      const filename = await pendingFile.innerText();
      await expect(author.composer).toHaveText("");
      await author.composer.fill(nextDraft);

      await observer.composer.press("Escape");
      await expect(author.stop).toBeHidden();
      await expect(observer.stop).toBeHidden();
      await expect(bubbles(author.timeline, activePrompt)).toHaveCount(1);
      await expect(bubbles(observer.timeline, activePrompt)).toHaveCount(1);
      await expect(bubbles(author.workspace, guide)).toHaveCount(0);
      await expect(bubbles(observer.workspace, guide)).toHaveCount(0);
      await expect(author.composer.getByRole("paragraph")).toHaveText([guide, nextDraft]);
      await expect(draftAttachment).toBeVisible();
      await expect(observer.composer).toHaveText(observerDraft);
      await expect(observer.workspace.getByText(filename, { exact: true })).toBeHidden();

      // 旁观者刷新只重读会话；发送者未刷新，仍保留内存里的退回草稿和附件。
      await observerPage.reload();
      await expect(bubbles(observer.timeline, activePrompt)).toHaveCount(1);
      await expect(observer.composer).toBeEditable();
      await expect(observer.composer).toBeEmpty();
      await expect(bubbles(observer.workspace, guide)).toHaveCount(0);
      await expect(observer.timeline.getByText("需求边界核对完毕。")).toBeHidden();
      // 刷新后重新输入私有草稿，验证对端续发不会清除本页草稿。
      await observer.composer.fill(observerDraft);
      await author.send.click();
      await expect(
        observer.timeline.getByText("已收到保留的引导输入。", { exact: true }),
      ).toBeVisible({ timeout: 30_000 });
      await expect(bubbles(author.timeline, guide)).toHaveCount(1);
      await expect(bubbles(observer.timeline, guide)).toHaveCount(1);
      await expect(author.composer).toBeEmpty();
      await expect(draftAttachment).toHaveCount(0);
      await expect(observer.composer).toHaveText(observerDraft);
      await observer.timeline
        .getByRole("button", { name: "打开文本附件", exact: true })
        .filter({ hasText: filename })
        .click();
      const preview = observerPage
        .getByRole("dialog", { name: filename, exact: true })
        .locator("[data-text-attachment-preview]");
      await expect(preview).toBeVisible();
      expect(await preview.textContent()).toBe(fileBody);
    } finally {
      await observerContext.close();
    }
  });
}
