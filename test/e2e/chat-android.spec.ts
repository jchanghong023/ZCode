import { mkdtemp, readFile, realpath } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { diagnosticOperationId } from "../../packages/server/src/diagnostic-operation.ts";
import {
  activate,
  chooseWorkspace,
  closeRecent,
  expectTouchTarget,
  newChatContext,
  openRecent,
} from "./chat-browser.ts";
import { e2ePaths } from "./runtime.ts";

const slowPrompt = "Chat E2E controls slow turn";
const layoutSlowPrompt = "Chat E2E Android layout slow turn";
const finiteStreamPrompt = "Chat E2E controls finite stream";
const partial = /^Chat controls(?:\s|$)/;
const terminal = /Chat controls terminal reply\./;
const ordinaryReply = "VidaiMock E2E response.";

function controls(page: Page) {
  const main = page.getByRole("main");
  const timeline = main.getByTestId("v4-timeline");
  return {
    main,
    timeline,
    editor: main.getByRole("textbox", { name: "消息内容", exact: true }),
    send: main.getByRole("button", { name: "发送消息", exact: true }),
    stop: main.getByRole("button", { name: "停止当前任务", exact: true }),
    model: main.getByRole("button", { name: "模型", exact: true }),
    openRecent: main.getByRole("button", { name: "打开会话列表", exact: true }),
    turn: (prompt: string) => timeline.locator("[data-v4-turn-unit]").filter({ hasText: prompt }),
  };
}

async function pressSend(chat: ReturnType<typeof controls>, text: string, mobile: boolean) {
  if (!mobile) await expectTouchTarget(chat.editor);
  await activate(chat.editor, mobile);
  await chat.editor.fill(text);
  await expect(chat.send).toBeEnabled();
  if (!mobile) await expectTouchTarget(chat.send);
  await activate(chat.send, mobile, 48);
}

test("记录 OMP 模型失败与回合标识，不写入输入或原始响应", async ({ page, isMobile }) => {
  const { workspace } = e2ePaths("yellow");
  const directory = await realpath(await mkdtemp(join(workspace, "model-fault-log-")));
  await page.goto("/chat");
  await chooseWorkspace(page, isMobile, directory);
  const chat = controls(page);
  const prompt = "Chat E2E unread failed turn";
  await pressSend(chat, prompt, isMobile);
  const turn = chat.turn(prompt);
  await expect(turn.getByText(/本轮执行未完成/)).toBeVisible();
  const turnId = await turn.getAttribute("data-turn-id");
  expect(turnId).toBeTruthy();
  const logTurnId = diagnosticOperationId(turnId ?? undefined);
  let matching = "";
  await expect.poll(async () => {
    const log = await readFile(new URL("../../logs/warn_aireq.log", import.meta.url), "utf8");
    matching = log.split("\n").find((line) =>
      line.includes(`turnId: '${logTurnId}'`) && line.includes("stage: 'model-response'"),
    ) ?? "";
    return matching;
  }).toContain("stopReason: 'error'");
  expect(matching).not.toContain(prompt);
  expect(matching).not.toContain("Unexpected VidaiMock E2E request.");
});

async function waitForStream(chat: ReturnType<typeof controls>, prompt: string) {
  const turn = chat.turn(prompt).last();
  await expect(turn.getByText(partial)).toBeAttached({ timeout: 30_000 });
  await expect(turn.getByText(terminal)).toHaveCount(0);
  await expect(chat.stop).toBeEnabled();
  return turn;
}

test("真实流式正文增长时输入区与发送控件保持原位", async ({ page, isMobile }) => {
  test.setTimeout(60_000);
  await page.goto("/chat");
  const chat = controls(page);
  await expect(chat.model).toContainText("zcode-chat");
  expect(await page.evaluate(() => window.visualViewport?.scale)).toBe(1);
  if (isMobile) {
    await expectTouchTarget(chat.openRecent, 48);
    await expectTouchTarget(chat.model, 48);
  }
  // Start streaming from an existing conversation rather than comparing the centered
  // draft with the live conversation's dock, which is a different layout.
  const seed = "Chat stream composer baseline";
  await pressSend(chat, seed, isMobile);
  await expect(chat.turn(seed).getByText(ordinaryReply, { exact: true })).toBeVisible();
  await expect(chat.stop).toBeHidden();
  await pressSend(chat, finiteStreamPrompt, isMobile);
  const turn = await waitForStream(chat, finiteStreamPrompt);
  const navigator = chat.main.getByTestId("v4-turn-navigator");
  const reveal = turn.locator("[data-conversation-selectable] [data-zcode-reveal]");
  if (isMobile) {
    await expect(navigator).toHaveCount(0);
  } else {
    await expect(navigator).toBeVisible();
    await expect(reveal.first()).toBeAttached();
    await page.emulateMedia({ reducedMotion: "reduce" });
  }
  await expect(reveal).toHaveCount(0);
  await expect(turn.getByText(partial)).toBeAttached();
  await expectTouchTarget(chat.stop, isMobile ? 48 : 0);
  await chat.editor.fill("Unsent during streaming");
  await expect(chat.send).toBeEnabled();
  await expect(chat.stop).toBeHidden();
  await expectTouchTarget(chat.editor);
  await expectTouchTarget(chat.send, isMobile ? 48 : 0);

  // Observe every rendered frame from a real partial reply until the real terminal
  // text arrives; just comparing two screenshots would miss a transient jump.
  const motion = await chat.editor.evaluate(async (editor, reply) => {
    const main = editor.closest("main")!;
    const send = main.querySelector('[aria-label="发送消息"]')!;
    const read = (element: Element) => {
      const { x, y, width, height } = element.getBoundingClientRect();
      return [x, y, width, height];
    };
    const [editorStart, sendStart] = [read(editor), read(send)];
    const deadline = performance.now() + 25_000;
    let drift = 0;
    let frames = 0;
    const sample = (element: Element, start: number[]) => {
      for (const [index, value] of read(element).entries()) {
        drift = Math.max(drift, Math.abs(value - start[index]!));
      }
    };
    do {
      await new Promise(requestAnimationFrame);
      frames++;
      sample(editor, editorStart);
      sample(send, sendStart);
      const text = main.querySelector("[data-v4-live-tail]")?.textContent;
      if (text?.includes(reply)) return { drift, frames, completed: true };
    } while (performance.now() < deadline);
    return { drift, frames, completed: false };
  }, "Chat controls terminal reply.");
  expect(motion.completed).toBe(true);
  expect(motion.frames).toBeGreaterThan(1);
  expect(motion.drift).toBeLessThanOrEqual(1);
  await expect(turn.getByText(terminal)).toBeVisible();
  await expect(chat.editor).toHaveText("Unsent during streaming");
  await expect(chat.stop).toBeHidden();
  await expectTouchTarget(chat.editor);
  await expectTouchTarget(chat.send, isMobile ? 48 : 0);
});

test("另一客户端的主回合实时更新未选中会话的运行标记", async ({
  page,
  browser,
  isMobile,
}, testInfo) => {
  test.setTimeout(90_000);
  const workspace = await realpath(
    await mkdtemp(join(e2ePaths("yellow").workspace, "recent-running-")),
  );
  const targetPrompt = "Chat E2E shared history original";
  const targetTitle = "最近会话运行标记验收：这是一个需要省略但能读取完整名称的很长标题";
  const idleTitle = "Chat E2E shared history separate conversation";
  const project = (client: Page) =>
    client
      .getByRole("navigation", { name: "最近会话", exact: true })
      .locator("section")
      .filter({ has: client.getByRole("heading", { level: 3, name: workspace, exact: true }) });
  const session = (client: Page, title: string) =>
    project(client).getByRole("button", { name: title, exact: true });
  const target = session(page, targetTitle);
  const idle = session(page, idleTitle);
  const running = (row: Locator) => row.getByText("运行中", { exact: true });
  const unread = target.getByText("未阅读", { exact: true });
  const time = target.locator("time");

  async function expectRows(active: boolean) {
    await expect(target).toBeVisible();
    await expect(target).not.toHaveAttribute("aria-current", "true");
    await expect(idle).toBeVisible();
    await expect(running(idle)).toHaveCount(0);
    if (isMobile) {
      await expect(time).toHaveCount(0);
      await expectTouchTarget(target, 48);
    } else {
      await expect(time).toBeVisible();
      await expect(time).toBeInViewport({ ratio: 1 });
      const title = target.getByText(targetTitle, { exact: true });
      await expect.poll(() => title.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
      const row = (await target.boundingBox())!;
      const timestamp = (await time.boundingBox())!;
      expect(timestamp.x + timestamp.width).toBeLessThan(row.x + row.width);
    }
    if (active) {
      await expect(running(target)).toBeVisible();
      await expect(running(target)).toBeInViewport({ ratio: 1 });
      await expect(target).toHaveAccessibleDescription(
        isMobile ? "运行中" : `运行中 ${await time.textContent()}`,
      );
    } else {
      await expect(running(target)).toHaveCount(0);
      await expect(target).not.toHaveAccessibleDescription(/^运行中/);
    }
  }

  await page.goto("/chat");
  await chooseWorkspace(page, isMobile, workspace);
  const observer = controls(page);
  await expect(observer.model).toContainText("zcode-chat");
  await pressSend(observer, targetPrompt, isMobile);
  await expect(observer.turn(targetPrompt).getByText(ordinaryReply, { exact: true })).toBeVisible();
  await expect(observer.stop).toBeHidden();
  // OMP 可在后续回合更新自动标题；明确命名以在切换运行态时定位同一条目。
  await pressSend(observer, `/rename ${targetTitle}`, isMobile);
  await expect(
    observer.main.getByRole("heading", { name: targetTitle, exact: true }),
  ).toBeVisible();

  await openRecent(page, isMobile);
  await activate(
    project(page).getByRole("button", { name: `新建任务：${workspace}`, exact: true }),
    isMobile,
  );
  await pressSend(observer, idleTitle, isMobile);
  await expect(observer.turn(idleTitle).getByText(ordinaryReply, { exact: true })).toBeVisible();
  await expect(observer.stop).toBeHidden();

  const executionContext = await newChatContext(browser, testInfo);
  try {
    const executionPage = await executionContext.newPage();
    const executor = controls(executionPage);
    await executionPage.goto("/chat");
    await openRecent(executionPage, isMobile);
    await activate(session(executionPage, targetTitle), isMobile);
    await expect(
      executor.turn(targetPrompt).getByText(ordinaryReply, { exact: true }),
    ).toBeVisible();

    await openRecent(page, isMobile);
    await expect(idle).toHaveAttribute("aria-current", "true");
    await expectRows(false);
    await expect(unread).toHaveCount(0);
    await expect(idle).not.toHaveAccessibleDescription(/^未阅读/);

    try {
      // Use the 60s stream for reload and the screenshot, then stop it explicitly.
      await pressSend(executor, layoutSlowPrompt, isMobile);
      const stoppedTurn = await waitForStream(executor, layoutSlowPrompt);
      await expectRows(true);
      await expect(idle).toHaveAttribute("aria-current", "true");

      if (isMobile) {
        await closeRecent(page, isMobile);
        await openRecent(page, isMobile);
        await expectRows(true);
        await testInfo.attach("安卓最近会话运行标记", {
          body: await project(page).screenshot(),
          contentType: "image/png",
        });
      }

      // The fresh connection must read the existing run and already be listening
      // for its stop. Do not interact with or refresh the observer after this read.
      await page.reload();
      await openRecent(page, isMobile);
      await expectRows(true);
      await activate(executor.stop, isMobile, 48);
      await expect(executor.stop).toBeHidden();
      await expect(stoppedTurn.getByText(terminal)).toHaveCount(0);
      await expectRows(false);
      await expect(unread).toHaveCount(0);

      const failedPrompt = "Chat E2E unread failed turn";
      await pressSend(executor, failedPrompt, isMobile);
      await expect(executor.turn(failedPrompt).getByText(/本轮执行未完成/)).toBeVisible();
      await expectRows(false);
      await expect(unread).toHaveCount(0);

      // The same subscribed list must also clear on natural completion.
      await pressSend(executor, slowPrompt, isMobile);
      const completedTurn = await waitForStream(executor, slowPrompt);
      await expectRows(true);
      const activeTime = isMobile ? null : await time.getAttribute("datetime");
      await expect(completedTurn.getByText(terminal)).toBeVisible({ timeout: 30_000 });
      await expect(executor.stop).toBeHidden();
      await expectRows(false);
      if (activeTime) await expect(time).not.toHaveAttribute("datetime", activeTime);
      await expect(target).toHaveAccessibleDescription(
        isMobile ? "未阅读" : `未阅读 ${await time.textContent()}`,
      );
      await expect(unread).toBeInViewport({ ratio: 1 });
      await openRecent(executionPage, isMobile);
      await expect(session(executionPage, targetTitle)).toHaveAttribute("aria-current", "true");
      await expect(session(executionPage, targetTitle)).not.toHaveAccessibleDescription(/^未阅读/);
      await closeRecent(executionPage, isMobile);
      const filter = page.getByRole("button", { name: "近 2 小时", exact: true });
      await activate(filter, isMobile, 48);
      await expect(unread).toBeVisible();
      await testInfo.attach("未阅读", { body: await project(page).screenshot(), contentType: "image/png" });

      // 同一会话再次运行时，运行标记优先，不丢失上一条未读回复。
      await pressSend(executor, layoutSlowPrompt, isMobile);
      await expectRows(true);
      await expect(unread).toHaveCount(0);
      await activate(executor.stop, isMobile, 48);
      await expect(executor.stop).toBeHidden();
      await expect(target).toHaveAccessibleDescription(
        isMobile ? "未阅读" : `未阅读 ${await time.textContent()}`,
      );
      const stoppedTime = isMobile ? null : await time.getAttribute("datetime");
      await activate(target, isMobile, 48);
      await expect(observer.turn(slowPrompt).getByText(terminal)).toBeVisible();
      await openRecent(page, isMobile);
      await expect(unread).toHaveCount(0);
      if (stoppedTime) await expect(time).toHaveAttribute("datetime", stoppedTime);
      await closeRecent(page, isMobile);

      // 本页发出后切换到另一会话，列表关闭期间也能收到完成通知。
      await pressSend(observer, finiteStreamPrompt, isMobile);
      await waitForStream(observer, finiteStreamPrompt);
      await openRecent(page, isMobile);
      await activate(idle, isMobile, 48);
      await expect(observer.turn(idleTitle).getByText(ordinaryReply)).toBeVisible();
      await openRecent(page, isMobile);
      await expect(unread).toBeVisible({ timeout: 20_000 });
      await activate(target, isMobile, 48);
      await expect(observer.turn(finiteStreamPrompt).getByText(terminal)).toBeVisible();
      await openRecent(page, isMobile);
      await activate(idle, isMobile, 48);
      await openRecent(page, isMobile);
      await expect(unread).toHaveCount(0);
      if (!isMobile) {
        // 跨午夜时历史可能已超出两小时；先恢复全部会话再推进时钟。
        await activate(filter, false);
        await expect(filter).toHaveAttribute("aria-pressed", "false");
        const midnight = await time.evaluate((element) =>
          new Date((element as HTMLTimeElement).dateTime).setHours(24, 0, 0, 0),
        );
        // 只推进观察端的本地日历；打开列表后跨午夜，不再导航或读取新活动。
        await page.clock.install({ time: new Date(midnight - 60_000) });
        await page.reload();
        await expect(time).toHaveText(/^\d{2}:\d{2}$/);
        const datetime = (await time.getAttribute("datetime"))!;
        await page.clock.fastForward(60_000);
        await expect(time).toHaveText("昨天");
        await expect(time).toHaveAttribute("datetime", datetime);
      }
    } finally {
      if (await executor.stop.isVisible()) {
        await activate(executor.stop, isMobile);
        await expect(executor.stop).toBeHidden();
      }
    }
  } finally {
    await executionContext.close();
  }
});

async function expectInside(
  page: Page,
  target: Locator,
  bounds: {
    top: number;
    right: number;
    bottom: number;
    left: number;
  },
) {
  await expect(target).toBeInViewport({ ratio: 1 });
  const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  const box = await target.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(bounds.left);
  expect(box!.y).toBeGreaterThanOrEqual(bounds.top);
  expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width - bounds.right);
  expect(box!.y + box!.height).toBeLessThanOrEqual(viewport.height - bounds.bottom);
}

async function simulateVisualKeyboard(page: Page, height: number, offsetTop: number) {
  // Change the browser signal only. The layout viewport, app styles and DOM are untouched.
  await page.evaluate(
    ({ height, offsetTop }) => {
      const viewport = window.visualViewport!;
      Object.defineProperties(viewport, {
        height: { configurable: true, value: height },
        offsetTop: { configurable: true, value: offsetTop },
      });
      viewport.dispatchEvent(new Event("resize"));
    },
    { height, offsetTop },
  );
}

async function restoreVisualViewport(page: Page) {
  await page.evaluate(() => {
    const viewport = window.visualViewport!;
    Reflect.deleteProperty(viewport, "height");
    Reflect.deleteProperty(viewport, "offsetTop");
    viewport.dispatchEvent(new Event("resize"));
  });
}

async function swipeHistory(page: Page, timeline: Locator) {
  const historyScroll = () => timeline.evaluate((element) => element.scrollTop);
  await expect.poll(historyScroll).toBeGreaterThan(40);
  const original = await historyScroll();
  const point = await timeline.evaluate((element) => {
    const { left, right, top, bottom } = element.getBoundingClientRect();
    const x = Math.round(left + (right - left) * 0.35);
    for (let y = Math.ceil(top) + 4; y < bottom - 5; y += 4) {
      const target = document.elementFromPoint(x, y);
      if (element.contains(target) && !target?.closest("[data-v4-composer-dock]")) return { x, y };
    }
    return null;
  });
  if (!point) throw new Error("The history viewport has no exposed scrolling surface.");
  const cdp = await page.context().newCDPSession(page);
  try {
    const { x, y } = point;
    const start = Date.now() / 1000 - 1;
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      timestamp: start,
      touchPoints: [{ x, y }],
    });
    for (const [index, offset] of [16, 32, 48, 64, 65].entries()) {
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        timestamp: start + 0.06 * (index + 1),
        touchPoints: [{ x, y: y + offset }],
      });
    }
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      timestamp: start + 0.5,
      touchPoints: [],
    });
  } finally {
    await cdp.detach();
  }
  await expect.poll(historyScroll).toBeLessThan(original - 10);
}

async function expectDockStableOnSwipe(page: Page, chat: ReturnType<typeof controls>) {
  const backToBottom = chat.main.getByRole("button", { name: "滚动到底部", exact: true });
  if (await backToBottom.isVisible()) await activate(backToBottom, true);
  const targets = [chat.editor, chat.send.or(chat.stop)];
  const positions = () =>
    Promise.all(
      targets.map(async (target) => {
        const box = await target.boundingBox();
        if (!box) throw new Error("A composer control is not visible while history is scrolling.");
        return [box.x, box.y, box.width, box.height];
      }),
    );
  const before = (await positions()).flat();
  await swipeHistory(page, chat.timeline);
  const after = (await positions()).flat();
  expect(
    Math.max(...after.map((value, index) => Math.abs(value - before[index]!))),
  ).toBeLessThanOrEqual(1);
}

test(
  "视觉键盘、旋转与短横屏保持历史可滚动，输入与停止仍能点按",
  { tag: "@android-chat-layout" },
  async ({ page, viewport }) => {
    test.setTimeout(65_000);
    if (!viewport) throw new Error("The Android Chat project must provide its initial viewport.");
    await page.goto("/chat");
    const chat = controls(page);
    await expect(chat.model).toContainText("zcode-chat");
    const seed = "A previous history line must remain scrollable. ".repeat(32).trimEnd();
    await pressSend(chat, seed, true);
    await expect(chat.timeline.getByText(ordinaryReply, { exact: true })).toBeVisible();
    await expect(chat.stop).toBeHidden();

    await pressSend(chat, layoutSlowPrompt, true);
    const keyboardTurn = await waitForStream(chat, layoutSlowPrompt);
    const offsetTop = 20;
    const keyboardHeight = 300;
    await activate(chat.editor, true);
    await expect(chat.editor).toBeFocused();
    await chat.editor.fill("Unsent while the keyboard is open");
    await expect(chat.send).toBeEnabled();
    await simulateVisualKeyboard(page, keyboardHeight, offsetTop);
    expect(await page.evaluate(() => innerHeight)).toBe(viewport.height);
    await expectInside(page, chat.openRecent, { top: offsetTop, left: 0, right: 0, bottom: 0 });
    const keyboardBounds = {
      top: offsetTop,
      left: 0,
      right: 0,
      bottom: viewport.height - offsetTop - keyboardHeight,
    };
    await expectInside(page, chat.editor, keyboardBounds);
    await expectInside(page, chat.send, keyboardBounds);
    await expectDockStableOnSwipe(page, chat);
    await expectTouchTarget(chat.editor);
    await expectTouchTarget(chat.send, 48);
    await chat.editor.fill("");
    await expectInside(page, chat.stop, keyboardBounds);
    await activate(chat.stop, true, 48);
    await expect(chat.stop).toBeHidden();
    await expect(keyboardTurn.getByText(terminal)).toHaveCount(0);
    const underKeyboard = "Chat send before the visual keyboard closes";
    await pressSend(chat, underKeyboard, true);
    await expect(chat.turn(underKeyboard).getByText(ordinaryReply, { exact: true })).toBeVisible();
    await expect(chat.stop).toBeHidden();
    await restoreVisualViewport(page);
    await expect
      .poll(async () => (await chat.send.boundingBox())!.y)
      .toBeGreaterThan(offsetTop + keyboardHeight);

    // Rotate at the native descriptor's dimensions, then independently use a
    // shorter landscape viewport. Both widths remain in the compact breakpoint.
    await page.setViewportSize({ width: viewport.height, height: viewport.width });
    expect(await page.evaluate(() => matchMedia("(orientation: landscape)").matches)).toBe(true);
    await expectTouchTarget(chat.openRecent, 48);
    await expectTouchTarget(chat.editor);
    await expect(chat.send).toBeInViewport({ ratio: 1 });

    await page.setViewportSize({ width: viewport.height, height: 250 });
    expect(await page.evaluate(() => [innerWidth, innerHeight])).toEqual([viewport.height, 250]);
    await expectTouchTarget(chat.openRecent, 48);
    await pressSend(chat, layoutSlowPrompt, true);
    const landscapeTurn = await waitForStream(chat, layoutSlowPrompt);
    await expect(chat.turn(layoutSlowPrompt)).toHaveCount(2);
    await chat.editor.fill("Unsent in short landscape");
    await expect(chat.send).toBeEnabled();
    await expectDockStableOnSwipe(page, chat);
    await expectTouchTarget(chat.editor);
    await expectTouchTarget(chat.send, 48);
    await chat.editor.fill("");
    await expect(chat.editor).toBeEmpty();
    await expect(chat.stop).toBeEnabled();
    await activate(chat.stop, true, 48);
    await expect(chat.stop).toBeHidden();
    await expect(landscapeTurn.getByText(terminal)).toHaveCount(0);
    const after = "Chat send after stopping in a short landscape";
    await pressSend(chat, after, true);
    await expect(chat.turn(after).getByText(ordinaryReply, { exact: true })).toBeVisible();
    await expect(chat.stop).toBeHidden();
    await page.setViewportSize(viewport);
    expect(await page.evaluate(() => matchMedia("(orientation: portrait)").matches)).toBe(true);
    await expectTouchTarget(chat.editor);
    await expect(chat.send).toBeInViewport({ ratio: 1 });
  },
);

test(
  "Chromium 注入非零安全区后控件移入安全区且仍能点按",
  { tag: "@android-chat-layout" },
  async ({ page }) => {
    test.setTimeout(40_000);
    await page.goto("/chat");
    const chat = controls(page);
    await expect(chat.model).toContainText("zcode-chat");
    const insets = { top: 26, right: 18, bottom: 34, left: 22 };
    const baseline = await chat.openRecent.boundingBox();
    expect(baseline).not.toBeNull();
    const cdp = await page.context().newCDPSession(page);
    try {
      await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets });
      // Measure CSS env itself with an offscreen probe, not the product's padding or test padding.
      const measured = await page.evaluate(() => {
        const probe = document.createElement("div");
        probe.style.cssText =
          "position:fixed;visibility:hidden;pointer-events:none;padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)";
        document.body.append(probe);
        try {
          const style = getComputedStyle(probe);
          return {
            top: parseFloat(style.paddingTop),
            right: parseFloat(style.paddingRight),
            bottom: parseFloat(style.paddingBottom),
            left: parseFloat(style.paddingLeft),
          };
        } finally {
          probe.remove();
        }
      });
      expect(measured).toEqual(insets);
      const moved = await chat.openRecent.boundingBox();
      expect(moved!.x - baseline!.x).toBeGreaterThanOrEqual(insets.left);
      expect(moved!.y - baseline!.y).toBeGreaterThanOrEqual(insets.top);
      expect(await page.evaluate(() => window.visualViewport?.scale)).toBe(1);
      for (const control of [chat.openRecent, chat.model, chat.editor, chat.send]) {
        await expectInside(page, control, insets);
      }
      await activate(chat.openRecent, true, 48);
      const back = page.getByRole("button", { name: "返回聊天", exact: true });
      await expectInside(page, back, insets);
      await activate(back, true, 48);
      await pressSend(chat, slowPrompt, true);
      const turn = await waitForStream(chat, slowPrompt);
      for (const control of [chat.editor, chat.stop]) await expectInside(page, control, insets);
      await activate(chat.stop, true, 48);
      await expect(chat.stop).toBeHidden();
      await expect(turn.getByText(terminal)).toHaveCount(0);
    } finally {
      await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: {} });
      await cdp.detach();
    }
  },
);
