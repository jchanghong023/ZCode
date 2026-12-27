import { expect, test, type Page } from "@playwright/test";
import {
  configureDiscussionWorkspace,
  discussionControls,
  openDiscussion,
  openProject,
  signIn,
} from "./aireq-discussion-browser.ts";
import { holdAIReqReply } from "./aireq-navigation-transport.ts";

const author = "a00000012";
const collaborator = "a00000013";
const completedProject = "协作平台开发";
const completedIR = { id: "IR20990101000003", title: "明确需求延期的通知范围" };
const runningProject = "工作台开发";
const runningIR = { id: "IR20990101000008", title: "导出 DRC 分类摘要" };

async function openRecent(page: Page) {
  await page.getByRole("button", { name: "最近讨论", exact: true }).click();
  const menu = page.getByRole("menu", { name: "最近讨论", exact: true });
  await expect(menu).toBeVisible();
  return menu;
}

test("最近讨论跨项目显示本人和他人的讨论，按运行与参与情况排序", async ({ page, browser }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1100, height: 700 });
  const holdReply = await holdAIReqReply(page);
  await page.goto("/");
  await signIn(page, author);

  for (const project of [completedProject, runningProject]) {
    await configureDiscussionWorkspace(page, "yellow", project);
  }
  await openProject(page, completedProject);
  const completed = await openDiscussion(page, "需求", completedIR);
  await completed.composer.fill("AIReq E2E 再确认一次范围");
  await completed.send.click();
  await expect(
    completed.timeline.getByText("请继续核对需求范围。", { exact: true }).last(),
  ).toBeVisible({ timeout: 30_000 });
  await expect(completed.stop).toBeHidden();
  const completedAt = Date.now();

  // 另一个工号能看到已有讨论，但只有实际参与的工号才有参与标记。
  const other = await browser.newContext({
    locale: "zh-CN",
    viewport: { width: 1440, height: 900 },
  });
  try {
    const peer = await other.newPage();
    await peer.goto(new URL("/", page.url()).href);
    await signIn(peer, collaborator);
    const peerMenu = await openRecent(peer);
    const peerCompleted = peerMenu.getByRole("menuitem", { name: /明确需求延期的通知范围/ });
    await expect(peerCompleted).toBeVisible();
    await expect(peerCompleted.getByText("我参与过", { exact: true })).toHaveCount(0);
    await peer.keyboard.press("Escape");
    await openProject(peer, runningProject);
    const running = await openDiscussion(peer, "需求", runningIR);

    await page.getByRole("button", { name: "项目总览", exact: true }).click();
    const recent = page.getByRole("button", { name: "最近讨论", exact: true });
    const recentMenu = page.getByRole("menu", { name: "最近讨论", exact: true });
    for (const { width, height, key } of [
      { width: 1280, height: 800, key: "Enter" },
      { width: 1100, height: 700, key: "ArrowDown" },
      { width: 1100, height: 700, key: "ArrowUp" },
    ]) {
      await test.step(`最近讨论在 ${width}×${height} 区分键盘和鼠标打开`, async () => {
        await page.setViewportSize({ width, height });
        await recent.press(key);
        const first = recentMenu.getByRole("menuitem").first();
        await expect(first).toBeFocused();
        await expect(first).toContainText(completedIR.title);
        await expect(recentMenu.getByText("跨项目讨论", { exact: true })).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(recentMenu).toBeHidden();
        await expect(recent).toBeFocused();

        await openRecent(page);
        await expect(first).toBeVisible();
        await expect(first).not.toBeFocused();
        await page.keyboard.press("Escape");
        await expect(recentMenu).toBeHidden();
      });
    }
    await page.clock.setFixedTime(completedAt + 10 * 60_000 + 5000);
    await page.getByRole("switch", { name: "动效主题", exact: true }).click();
    const menu = await openRecent(page);
    const finished = menu.getByRole("menuitem", { name: /明确需求延期的通知范围/ });
    await expect(finished.getByText(completedProject, { exact: true })).toBeVisible();
    await expect(finished.getByText(completedIR.id, { exact: true })).toBeVisible();
    await expect(finished.getByText("需求讨论", { exact: true })).toBeVisible();
    await expect(finished.getByText("我参与过", { exact: true })).toBeVisible();
    await expect(finished.getByText("10 分钟前", { exact: true })).toBeVisible();
    await expect(menu).toBeInViewport({ ratio: 1 });
    await page.keyboard.press("ArrowDown");
    await expect(finished).toBeFocused();

    await running.composer.fill("AIReq E2E 停止前的进行中回合");
    await running.send.click();
    await expect(running.stop).toBeEnabled({ timeout: 15_000 });
    const active = menu.getByRole("menuitem", { name: /导出 DRC 分类摘要/ });
    const ranked = menu.getByRole("menuitem", { name: /导出 DRC 分类摘要|明确需求延期的通知范围/ });
    await expect(active).toContainText("正在处理");
    await expect(active.getByText("我参与过", { exact: true })).toHaveCount(0);
    await expect(ranked.first()).toHaveText(/导出 DRC 分类摘要/);
    await expect(finished).toBeFocused();
    await running.stop.click();
    await expect(running.stop).toBeHidden();
    await expect(active.getByText("正在处理", { exact: true })).toHaveCount(0);
    await expect(ranked.first()).toHaveText(/明确需求延期的通知范围/);
    const peerUpdated = await openRecent(peer);
    await expect(
      peerUpdated.getByRole("menuitem", { name: /导出 DRC 分类摘要/ }).getByText("我参与过"),
    ).toBeVisible();

    await active.click();
    await expect(page).toHaveURL((url) => url.searchParams.get("aireqIr") === runningIR.id);
    await expect(discussionControls(page, "需求").composer).toBeEditable();
    const sharedLink = new URL(page.url());
    sharedLink.searchParams.delete("aireqAgent");
    await page.goto(sharedLink.href);
    await expect(discussionControls(page, "需求").composer).toBeEditable();
    const reloaded = await openRecent(page);
    const current = reloaded.getByRole("menuitem", { name: /导出 DRC 分类摘要/ });
    await expect(current).toHaveAttribute("aria-current", "page");
    await expect(current.getByText("当前讨论", { exact: true })).toBeVisible();
    const previous = reloaded.getByRole("menuitem", { name: /明确需求延期的通知范围/ });
    await expect(previous).toBeVisible();
    await previous.focus();

    const refresh = await holdReply("listRecentAIReqDiscussions");
    refresh.fail();
    const status = reloaded.getByRole("status");
    await expect(status).toContainText("刷新失败。上次更新");
    await expect(status.locator("time")).toBeVisible();
    await expect(previous).toBeFocused();
    await expect(current).toBeVisible();
    const next = holdReply("listRecentAIReqDiscussions");
    // 用键盘重试，不把鼠标留在即将卸载的菜单项上。
    await reloaded.getByRole("menuitem", { name: "重试刷新", exact: true }).press("Enter");
    const retry = await next;
    await expect(status).toContainText("正在重试");
    await expect(current).toBeVisible();
    await expect(previous).toBeVisible();
    retry.release();
    await expect(status).toBeHidden();
    await expect(current.getByText("当前讨论", { exact: true })).toBeVisible();

    // 不点击重试，失败后保留成功列表、焦点和原更新时间，直到自动重读恢复。
    await previous.focus();
    await expect(previous).toBeFocused();
    const failedAgain = await holdReply("listRecentAIReqDiscussions");
    // 先 arm 自动重读但不要等待命中，否则失败未注入时永远不会发出自动重试；命中前再注入失败可避免竞态。
    const automaticRequest = holdReply("listRecentAIReqDiscussions");
    failedAgain.fail();
    await expect(status).toContainText("刷新失败。上次更新");
    await expect(previous).toBeFocused();
    const lastRead = await status.locator("time").getAttribute("datetime");
    const automatic = await automaticRequest;
    await expect(status).toContainText("正在重试");
    await expect(status.locator("time")).toHaveAttribute("datetime", lastRead!);
    await expect(previous).toBeFocused();
    await expect(current).toBeVisible();
    automatic.release();
    await expect(status).toBeHidden();
    await expect(previous).toBeFocused();

    await page.keyboard.press("Escape");
    const free = page.getByRole("button", { name: "自由讨论", exact: true });
    await free.click();
    await expect(free).toHaveAttribute("aria-current", "page");
    const composer = page.getByRole("textbox", { name: "消息内容", exact: true });
    const prompt = "自由讨论记录不进入最近讨论";
    await composer.fill(prompt);
    await composer.press("Enter");
    await expect(
      page.getByRole("navigation", { name: "最近会话", exact: true })
        .getByRole("button", { name: prompt, exact: true }),
    ).toBeVisible({ timeout: 30_000 });
    const irOnly = await openRecent(page);
    await expect(irOnly.getByRole("menuitem", { name: /导出 DRC 分类摘要/ })).toBeVisible();
    await expect(irOnly.getByRole("menuitem", { name: /明确需求延期的通知范围/ })).toBeVisible();
    await expect(irOnly.getByRole("menuitem", { name: new RegExp(prompt) })).toHaveCount(0);
  } finally {
    await other.close();
  }
});
