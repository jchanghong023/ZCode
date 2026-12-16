import { expect, test, type Page } from "@playwright/test";
import { BufferReader, deserialize, ProtocolMessageType, VSBuffer } from "@zcode/rpc";
import { activate, closeRecent, expectTouchTarget, openRecent, revealByTouch } from "./chat-browser.ts";
import { quotaResetAt, startQuotaChat } from "./chat-provider-usage-fixture.ts";

function observeQuotaCalls(page: Page) {
  let calls = 0;
  page.on("websocket", (socket) => {
    if (new URL(socket.url()).pathname !== "/ws/chat") return;
    socket.on("framesent", ({ payload }) => {
      const headerLength = 13;
      if (
        typeof payload === "string" ||
        payload.length < headerLength ||
        payload[0] !== ProtocolMessageType.Regular ||
        payload.readUInt32BE(9) !== payload.length - headerLength
      ) return;
      const header = deserialize(new BufferReader(VSBuffer.wrap(payload.subarray(headerLength))));
      if (header?.[3] === "getProviderUsage") calls++;
    });
  });
  return () => calls;
}

const exact = true;
const usageName = "提供商额度";

test("项目列表滚动不移走额度入口；按账号查周期、手动刷新及返回草稿", async ({ page, isMobile }) => {
  test.setTimeout(60_000);
  const quota = await startQuotaChat({
    browser: true,
    seedProjects: true,
    accounts: [
      { tokens: 75, requests: 0, creditPercentage: 40 },
      { tokens: 32, requests: 4 },
    ],
  });
  try {
    const calls = observeQuotaCalls(page);
    if (!isMobile) await page.setViewportSize({ width: 1100, height: 700 });
    await page.clock.install();
    await page.goto(`${quota.origin}/chat`);
    const composer = page.getByRole("textbox", { name: "消息内容", exact });
    const draft = "查看额度不会丢失未发送的草稿";
    await composer.fill(draft);
    await openRecent(page, isMobile);
    const sidebar = page.getByRole("complementary", { name: "会话列表", exact });
    const trigger = sidebar.getByRole("button", { name: usageName, exact });
    await expect(sidebar.getByText("已连接", { exact })).toBeVisible();
    const recent = sidebar.getByRole("navigation", { name: "最近会话", exact });
    const sessions = recent.getByRole("button", { name: /^额度验收项目 \d+$/ });
    await expect(sessions).toHaveCount(10);
    const before = await expectTouchTarget(trigger, isMobile ? 48 : 0);
    const filter = sidebar.getByRole("button", { name: "近 2 小时", exact });
    const position = await expectTouchTarget(filter, isMobile ? 48 : 0);
    expect(position.y).toBe(before.y);
    expect(position.x).toBeGreaterThan(before.x);
    await test.info().attach("项目列表底部操作", {
      body: await sidebar.screenshot(),
      contentType: "image/png",
    });
    const latest = sessions.last();
    const oldest = sessions.first();
    await expect(latest).toHaveAccessibleName("额度验收项目 10");
    await expect(latest).toBeInViewport({ ratio: 1 });
    await expect(oldest).not.toBeInViewport();
    if (isMobile) await revealByTouch(recent, oldest);
    else await oldest.scrollIntoViewIfNeeded();
    await expect(oldest).toBeInViewport({ ratio: 1 });
    await expect(latest).not.toBeInViewport();
    expect(await expectTouchTarget(trigger, isMobile ? 48 : 0)).toEqual(before);
    expect(await expectTouchTarget(filter, isMobile ? 48 : 0)).toEqual(position);
    expect(calls()).toBe(0);

    await activate(trigger, isMobile, 48);
    const panel = page.getByRole("dialog", { name: usageName, exact });
    const accounts = panel.getByRole("list", { name: "提供商账号" }).locator(":scope > li");
    const zai = accounts.filter({ has: page.getByRole("heading", { name: /^zai\b/i }) });
    await expect(zai).toHaveCount(2);
    const labels = await zai.getByRole("heading").allTextContents();
    expect(new Set(labels).size).toBe(2);
    expect(labels.join(" ")).not.toContain("test-only-quota");
    const first = zai.filter({ hasText: "剩余 75 tokens" });
    const second = zai.filter({ hasText: "剩余 32 tokens" });
    await expect(first).toContainText("剩余 0 requests");
    await expect(first).toContainText("已耗尽");
    await expect(first).toContainText("共享额度");
    await expect(second).toContainText("剩余 4 requests");
    const tokens = first.getByRole("progressbar", { name: "5h", exact });
    await expect(tokens).toHaveJSProperty("value", 0.75);
    const credits = first.getByRole("listitem").filter({
      has: page.getByRole("progressbar", { name: "1mo", exact }),
    });
    await expect(credits).toContainText("剩余 60%");
    await expect(credits).not.toContainText(/总额度|60\s+(?:credits|percent)/);
    await expect(first.getByText(/^查询时间：/)).toBeVisible();
    await expect(
      first.locator(`time[datetime="${new Date(quotaResetAt).toISOString()}"]`),
    ).toHaveCount(3);
    await expect(panel.getByText("不支持查询额度", { exact }).first()).toBeVisible();
    expect(quota.requests).toHaveLength(2);

    await activate(panel.getByRole("button", { name: "刷新额度", exact }), isMobile, 48);
    await expect.poll(calls).toBe(2);
    await expect(tokens).toHaveJSProperty("value", 0.75);
    await page.clock.fastForward(10 * 60_000);
    await expect(panel.getByRole("button", { name: "刷新额度", exact })).toBeEnabled();
    expect(calls()).toBe(2);
    await activate(panel.getByRole("button", { name: "关闭提供商额度", exact }), isMobile, 48);
    await expect(panel).toBeHidden();
    await closeRecent(page, isMobile);
    await expect(composer).toHaveText(draft);
    await expect(page.getByRole("heading", { name: "新会话", exact })).toBeVisible();
  } finally {
    await quota.stop();
  }
});

test("没有已配置账号时显示空状态，不把未知额度写成零", async ({ page, isMobile }) => {
  test.setTimeout(45_000);
  const quota = await startQuotaChat({ browser: true, accounts: [] });
  try {
    await page.goto(`${quota.origin}/chat`);
    await openRecent(page, isMobile);
    await expect(page.getByRole("complementary").getByText("已连接", { exact })).toBeVisible();
    await activate(page.getByRole("button", { name: usageName, exact }), isMobile, 48);
    const panel = page.getByRole("dialog", { name: usageName, exact });
    await expect(panel.getByRole("status")).toHaveText("当前服务器未配置提供商账号。");
    await expect(panel.getByRole("progressbar")).toHaveCount(0);
  } finally {
    await quota.stop();
  }
});
