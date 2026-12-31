import { copyFile, readFile, realpath } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Locator, type Page, type TestInfo } from "@playwright/test";
import { connectFreeDiscussion, type WebChatAgent } from "@zcode/client/aireq";
import { FREE_DISCUSSION_PROTOCOL } from "@zcode/services/zcode-agent";
import { webCommandAckSchema } from "@zcode/shared/zcode-protocol-v4";
import { signIn } from "./aireq-discussion-browser.ts";
import type { DiscussionSeed } from "./aireq-free-discussion-seed.ts";
import { deferSend, holdAIReqReply } from "./aireq-navigation-transport.ts";
import { selectSessionModel } from "./aireq-session-model-browser.ts";
import { readNativeJournals } from "./native-journal.ts";
import { e2ePaths, e2eWebOrigin, freeDiscussionDirectory, type E2EZone } from "./runtime.ts";

const exact = (name: string) => ({ name, exact: true });
const firstEmployee = "a00000021";
const secondEmployee = "a00000022";
const model = "zcode-chat";
const running = "运行中";
const unread = "未阅读";
const slowPrompt = "Chat E2E controls slow turn";
const finitePrompt = "Chat E2E controls finite stream";
const terminalReply = "Chat controls terminal reply.";
const defaultReply = "VidaiMock E2E response.";
const viewports = [
  { width: 1280, height: 800 },
  { width: 1100, height: 700 },
] as const;

test.use({ timezoneId: "UTC" });

function discussion(page: Page) {
  const top = page.getByRole("navigation", exact("AIReq 工作台导航"));
  const entry = top.getByRole("button", exact("自由讨论"));
  const main = page.locator("#aireq-main");
  const sidebar = main.getByRole("complementary", exact("会话列表"));
  const list = sidebar.getByRole("navigation", exact("最近会话"));
  const timeline = main.getByTestId("v4-timeline");
  const editor = main.getByRole("textbox", exact("消息内容"));
  const fresh = main.getByRole("heading", exact("新会话"));
  const create = sidebar.getByRole("button", exact("新建会话"));
  const stop = main.getByRole("button", exact("停止当前任务"));
  const sendButton = main.getByRole("button", exact("发送消息"));
  const row = (title: string | RegExp) => list.getByRole("button", { name: title, exact: true });
  const message = (text: string) => timeline.getByText(text, { exact: true });
  return {
    top,
    entry,
    main,
    sidebar,
    list,
    timeline,
    editor,
    fresh,
    create,
    stop,
    sendButton,
    row,
    message,
    async enter(keyboard = false) {
      if (keyboard) await entry.press("Enter");
      else await entry.click();
      await expect(entry).toHaveAttribute("aria-current", "page");
      await expect(fresh).toBeVisible();
      await expect(editor).toBeEditable();
      await expect(list.locator('[aria-current]')).toHaveCount(0);
    },
    async open(title: string, keyboard = false) {
      const button = row(title);
      if (keyboard) await button.press("Enter");
      else await button.click();
      await expect(button).toHaveAttribute("aria-current", "true");
    },
    async model(name: string) {
      await selectSessionModel(main, name);
    },
    async send(text: string) {
      await editor.fill(text);
      await editor.press("Enter");
    },
  };
}

async function seedPersonalHistory(zone: E2EZone, seeds: DiscussionSeed[]) {
  const { home, configRoot } = e2ePaths(zone);
  const script = fileURLToPath(new URL("./aireq-free-discussion-seed.ts", import.meta.url));
  const child = Bun.spawn([process.execPath, "--no-env-file", script, zone], {
    env: {
      ...process.env,
      HOME: home,
      USERPROFILE: home,
      APPDATA: join(home, "AppData", "Roaming"),
      LOCALAPPDATA: join(home, "AppData", "Local"),
      OMP_CONFIG_ROOT: configRoot,
    },
    stdin: new Blob([JSON.stringify(seeds)]),
    stdout: "ignore",
    stderr: "inherit",
  });
  expect(await child.exited, "隔离的真实 SDK 历史写入").toBe(0);
}

async function withTeamSessionHost<T>(
  zone: E2EZone,
  run: (agent: WebChatAgent, clientId: string) => Promise<T>,
) {
  const lifetime = new AbortController();
  const url = new URL("/ws", e2eWebOrigin(zone));
  url.protocol = "ws:";
  const clientId = crypto.randomUUID();
  url.searchParams.set("clientId", clientId);
  url.searchParams.set("employeeId", firstEmployee);
  try {
    const { agent } = await connectFreeDiscussion(url.href, {
      signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(90_000)]),
    });
    const hello = await agent.helloConversationV4();
    await agent.initializeConversationV4({
      kind: "clientHello", protocolVersion: hello.protocolVersion, clientId,
    });
    return await run(agent, clientId);
  } finally {
    lifetime.abort();
  }
}

async function seedTeamHistory(zone: E2EZone, titles: string[]) {
  return withTeamSessionHost(zone, async (agent, clientId) => {
    const targets = [];
    for (const title of titles) {
      const commandId = crypto.randomUUID();
      const ack = webCommandAckSchema.parse(await agent.sendConversationCommandV4({
        workspacePath: ".",
        envelope: {
          type: "createSession", sessionId: null, commandId, clientId, issuedAt: Date.now(),
          payload: { firstInput: { text: title } },
        },
      }));
      expect(ack.status).toBe("accepted");
      if (ack.result?.type !== "createSession" || !ack.result.workspace)
        throw new Error(`自由讨论未返回会话回执：${title}`);
      const target = { ...ack.result.workspace, sessionId: ack.result.sessionId };
      // 等每条真实回合结算，再首发下一条，确保比较的是稳定的最近活动顺序。
      await expect.poll(async () =>
        (await agent.conversationRowsRangeV4({ ...target, limit: 10 })).rows,
      ).toContainEqual(expect.objectContaining({ kind: "turnHeader", state: "completedSuccess" }));
      targets.push(target);
    }
    return targets;
  });
}

async function capture(page: Page, info: TestInfo, state: string) {
  const { width, height } = page.viewportSize()!;
  const name = `${state}-${width}x${height}`;
  const path = info.outputPath(`${name}.png`);
  await page.screenshot({ path, animations: "disabled" });
  await info.attach(name, { path, contentType: "image/png" });
}

async function expectStatusWithTime(row: Locator, state: string) {
  const status = row.getByText(state, { exact: true });
  const time = row.locator("time");
  await expect(status).toBeVisible({ timeout: 15_000 });
  await expect(row).toHaveAccessibleDescription(
    new RegExp(`${state}.*\\d{2}:\\d{2}|\\d{2}:\\d{2}.*${state}`),
  );
  await expect(status).toBeInViewport({ ratio: 1 });
  await expect(time).toBeInViewport({ ratio: 1 });
  const [rowBox, stateBox, timeBox] = await Promise.all([
    row.boundingBox(), status.boundingBox(), time.boundingBox(),
  ]);
  expect(rowBox).toBeTruthy();
  expect(stateBox).toBeTruthy();
  expect(timeBox).toBeTruthy();
  expect(Math.min(stateBox!.x, timeBox!.x)).toBeGreaterThan(rowBox!.x);
  expect(Math.max(stateBox!.x + stateBox!.width, timeBox!.x + timeBox!.width)).toBeLessThanOrEqual(
    rowBox!.x + rowBox!.width,
  );
  expect(Math.min(stateBox!.x + stateBox!.width, timeBox!.x + timeBox!.width)).toBeLessThanOrEqual(
    Math.max(stateBox!.x, timeBox!.x),
  );
}

async function expectNoManagement(main: Locator, list: Locator, directory: string) {
  await expect(
    main.getByRole("button", { name: /选择项目|查看工作目录|新建任务|删除会话|全局模型/ }),
  ).toHaveCount(0);
  await expect(main.getByRole("textbox", exact("工作目录路径"))).toHaveCount(0);
  await expect(list.getByRole("heading")).toHaveCount(0);
  await expect(main.getByText(directory, { exact: true })).toHaveCount(0);
}

test("不选项目即可进入自由讨论，团队历史只显示最近二十条且不混入同目录 TUI 日志", async ({ page }, info) => {
  test.setTimeout(120_000);
  const zone = "red";
  const directory = await realpath(freeDiscussionDirectory(zone));
  const titles = Array.from({ length: 25 }, (_, index) => `自由讨论原生历史 ${String(index).padStart(2, "0")}`);
  const privateTitle = "同目录的私人 TUI 记录";
  // 即使同一 OMP 配置及同一个工作目录已有 TUI 日志，团队列表也不得枚举它。
  await seedPersonalHistory(zone, [{ cwd: directory, title: privateTitle, lastActivityAt: Date.now() }]);
  const [oldest] = await seedTeamHistory(zone, titles);
  await withTeamSessionHost("yellow", async (agent) => {
    const yellow = (await agent.listRecentChatSessions()).flatMap(({ sessions }) => sessions);
    expect(yellow.map(({ title }) => title)).not.toContain(titles.at(-1));
    await expect(agent.conversationRowsRangeV4({ ...oldest!, limit: 10 })).rejects.toThrow();
  });
  await page.goto(e2eWebOrigin(zone));
  await signIn(page, "g00000000");
  const chat = discussion(page);
  const recent = chat.top.getByRole("button", exact("最近讨论"));
  const expected = titles.slice(5).reverse();
  for (const viewport of viewports) {
    await page.setViewportSize(viewport);
    await expect(recent).toBeEnabled();
    await recent.focus();
    await page.keyboard.press("Tab");
    await expect(chat.entry).toBeFocused();
    await chat.enter(true);
    await expect(chat.list.getByRole("button")).toHaveCount(20);
    await expect(chat.list.getByRole("button")).toHaveText(expected.map((title) => new RegExp(title)));
    await expectNoManagement(chat.main, chat.list, directory);
    await expect(chat.row(privateTitle)).toHaveCount(0);
    await expect(chat.editor).toBeInViewport({ ratio: 1 });
    await expect(chat.sendButton).toBeInViewport({ ratio: 1 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(viewport.width);
    const skip = page.getByRole("link", exact("跳到主内容"));
    await skip.focus();
    await expect(skip).toBeInViewport();
    await skip.press("Enter");
    await expect(chat.main).toBeFocused();
    await capture(page, info, "free-discussion-blank");
    await chat.open(titles[24]!, true);
    await expect(chat.message(titles[24]!)).toBeVisible();
    await chat.create.press("Enter");
    await expect(chat.fresh).toBeVisible();
    await expect(chat.list.locator('[aria-current]')).toHaveCount(0);
    await expect(chat.list.getByRole("button")).toHaveCount(20);
  }
  const time = chat.row(titles[24]!).locator("time");
  const recorded = new Date((await time.getAttribute("datetime"))!);
  const iso = recorded.toISOString();
  const cases = [
    [0, iso.slice(11, 16)],
    [1, "昨天"],
    [2, iso.slice(0, 4) === new Date(+recorded + 172_800_000).toISOString().slice(0, 4)
      ? iso.slice(5, 10).replace("-", "/")
      : iso.slice(0, 10).replaceAll("-", "/")],
    [370, iso.slice(0, 10).replaceAll("-", "/")],
  ] as const;
  for (const [days, label] of cases) {
    await page.clock.setFixedTime(new Date(+recorded + days * 86_400_000));
    await page.reload();
    await chat.enter();
    await expect(time).toHaveText(label);
  }
  await page.clock.setFixedTime(new Date());

  const appended = "在团队入口续写后回到最近会话";
  await withTeamSessionHost(zone, async (agent, clientId) => {
    const { sessionId, ...workspace } = oldest!;
    const ack = webCommandAckSchema.parse(await agent.sendConversationCommandV4({
      ...workspace,
      envelope: {
        type: "sendText", sessionId, clientId, commandId: crypto.randomUUID(),
        issuedAt: Date.now(), payload: { text: appended },
      },
    }));
    expect(ack.status).toBe("accepted");
  });
  await page.reload();
  await chat.enter();
  await expect(chat.list.getByRole("button").first()).toHaveAccessibleName(titles[0]!);
  await expect(chat.row(titles[5]!)).toHaveCount(0);
  await expect(chat.row(privateTitle)).toHaveCount(0);
  await expect(chat.list.getByRole("button")).toHaveCount(20);
  await chat.open(titles[0]!);
  await expect(chat.message(appended)).toBeVisible();
});

test("自由讨论跨工号共享，可停止、切换模型和续聊，后台完成保留时间", async ({ page, browser }, info) => {
  test.setTimeout(75_000);
  const directory = await realpath(freeDiscussionDirectory("yellow"));
  const longMessage = "共享自由讨论：很长的设计与验收记录，标题空间不足时仍须为运行状态和最后活动时间保留完整位置";
  const otherTitle = "共享自由讨论：另一条独立原生日志";
  const [otherTarget, longTarget] = await seedTeamHistory("yellow", [otherTitle, longMessage]);
  // 工作台首发自动生成标题，不再使用 TUI 夹具设置的全文标题。按真实首发 ID 定位服务端标题；
  // 浏览器仍须以该精确名称打开正确会话，并在正文中保留完整输入。
  const longTitle = await withTeamSessionHost("yellow", async (agent) => {
    const sessions = (await agent.listRecentChatSessions()).flatMap(({ sessions }) => sessions);
    expect(sessions.find(({ sessionId }) => sessionId === otherTarget!.sessionId)?.title).toBe(otherTitle);
    const title = sessions.find(({ sessionId }) => sessionId === longTarget!.sessionId)?.title;
    expect(title).toBeTruthy();
    return title!;
  });
  await page.goto("/");
  await signIn(page, firstEmployee);
  const chat = discussion(page);
  await chat.enter();
  await expectNoManagement(chat.main, chat.list, directory);
  await chat.open(longTitle, true);
  await expect(chat.message(longMessage)).toBeVisible();
  await chat.model(model);

  const other = await browser.newContext({ locale: "zh-CN", timezoneId: "UTC", viewport: viewports[0] });
  try {
    const peer = await other.newPage();
    await peer.goto(e2eWebOrigin("yellow"));
    await signIn(peer, secondEmployee);
    const shared = discussion(peer);
    await shared.enter();
    await shared.open(otherTitle);
    // 列表选中先于历史加载；等第二个用户看到目标会话正文后再验证并发发送。
    await expect(shared.message(otherTitle)).toBeVisible();
    await chat.send(slowPrompt);
    await expect(chat.stop).toBeEnabled({ timeout: 15_000 });
    await shared.editor.fill("同目录另一条空闲会话可独立运行");
    await expect(shared.sendButton).toBeEnabled();
    await shared.editor.press("Enter");
    await expect(shared.message(defaultReply)).toBeVisible();
    const row = shared.row(longTitle);
    const title = row.getByText(longTitle, { exact: true });
    for (const viewport of viewports) {
      await peer.setViewportSize(viewport);
      await expectStatusWithTime(row, running);
      await expect(title).toHaveCSS("text-overflow", "ellipsis");
      await expect.poll(
        () => title.evaluate((element) => element.scrollWidth > element.clientWidth),
      ).toBe(true);
      await expect(shared.editor).toBeInViewport({ ratio: 1 });
      await capture(peer, info, "free-discussion-running");
    }
    await chat.editor.fill("甲未提交的草稿");
    await shared.open(longTitle);
    await expect(shared.message(slowPrompt)).toBeVisible();
    await expect(shared.editor).toBeEmpty();
    await expect(shared.message("甲未提交的草稿")).toHaveCount(0);
    const first = "乙用发送按钮补充";
    const second = "乙用回车继续补充";
    const pending = shared.timeline.locator("[data-v4-pending-guide-list]");
    await shared.editor.fill(first);
    await expect(shared.sendButton).toBeEnabled();
    await expect(shared.stop).toBeHidden();
    await capture(peer, info, "free-discussion-steer");
    await shared.sendButton.click();
    await expect(pending.getByText(first, { exact: true })).toBeVisible();
    await expect(shared.editor).toBeEmpty();
    await shared.send(second);
    await expect(pending.getByText(second, { exact: true })).toBeVisible();
    await expect(shared.editor).toBeEmpty();
    await expect(shared.stop).toBeEnabled();
    await expect(shared.sendButton).toBeHidden();
    await shared.stop.click();
    await expect(pending).toHaveCount(0);
    await expect(shared.editor.locator("p")).toHaveText([first, second]);
    await shared.editor.fill("");
    await expect(row.getByText(running, { exact: true })).toHaveCount(0);
    await expect(row.getByText(unread, { exact: true })).toHaveCount(0);
    await expect(chat.editor).toHaveText("甲未提交的草稿");

    await shared.model("zcode-tools");
    const probe = "Chat E2E controls selected model";
    await shared.send(probe);
    await expect(shared.message("Chat controls selected model: zcode-tools.")).toBeVisible({ timeout: 15_000 });
    await expect(chat.message(probe)).toBeVisible();
    await expect(row.getByText(unread, { exact: true })).toHaveCount(0);
    await expect(chat.editor).toHaveText("甲未提交的草稿");
    await expect(shared.stop).toBeHidden();
    await shared.model(model);
    await chat.open(otherTitle);
    await shared.send(finitePrompt);
    await expectStatusWithTime(chat.row(longTitle), running);
    const observerTime = chat.row(longTitle).locator("time");
    const startedAt = Date.parse((await observerTime.getAttribute("datetime")) ?? "");
    await shared.open(otherTitle);
    await expectStatusWithTime(chat.row(longTitle), unread);
    await expectStatusWithTime(row, unread);
    await expect.poll(async () =>
      Date.parse((await observerTime.getAttribute("datetime")) ?? ""),
    ).toBeGreaterThan(startedAt);
    const finishedAt = await observerTime.getAttribute("datetime");
    await expect(row.locator("time")).toHaveAttribute("datetime", finishedAt!);
    for (const viewport of viewports) {
      await peer.setViewportSize(viewport);
      await expectStatusWithTime(row, unread);
      await capture(peer, info, "free-discussion-unread");
    }
    await shared.open(longTitle);
    await expect(shared.message(terminalReply)).toBeVisible();
    await expect(row.getByText(unread, { exact: true })).toHaveCount(0);
    await expect(row.locator("time")).toHaveAttribute("datetime", finishedAt!);
    await expectStatusWithTime(chat.row(longTitle), unread);
    await page.reload();
    await chat.enter();
    await expect(chat.row(longTitle).locator("time")).toBeVisible();
    await expect(chat.row(longTitle).getByText(unread, { exact: true })).toHaveCount(0);
    const journal = (await readNativeJournals(e2ePaths("yellow").teamDiscussionSessions, [directory]))
      .filter(({ userTexts }) => userTexts[0] === longMessage);
    expect(journal.map(({ userTexts }) => userTexts)).toEqual([[longMessage, slowPrompt, probe, finitePrompt]]);
  } finally {
    await other.close();
  }
});

test("自由讨论两工号从空闲状态同时发送，后到消息只在当前回合完成后交付一次", async ({ page, browser }) => {
  test.setTimeout(60_000);
  const title = "自由讨论：两个工号同时发送";
  const queued = "Chat E2E controls queue";
  const reply = "Chat controls queued reply.";
  await page.goto("/");
  await signIn(page, firstEmployee);
  const chat = discussion(page);
  await chat.enter();
  await chat.model(model);
  await chat.send(title);
  await expect(chat.message(defaultReply)).toBeVisible();
  await expect(chat.stop).toBeHidden();

  const other = await browser.newContext({ viewport: viewports[0] });
  try {
    const peer = await other.newPage();
    const deferred = await deferSend(peer, queued, FREE_DISCUSSION_PROTOCOL);
    await peer.goto(e2eWebOrigin("yellow"));
    await signIn(peer, secondEmployee);
    const shared = discussion(peer);
    await shared.enter();
    await shared.open(title);
    await expect(shared.message(defaultReply)).toBeVisible();
    await shared.send(queued);
    const release = await deferred.promise;
    await chat.send(finitePrompt);
    await expect(chat.stop).toBeEnabled();
    release();
    await expect(shared.editor).toBeEmpty();
    await expect(shared.stop).toBeEnabled();
    await expect(shared.message(queued)).toHaveCount(0);
    for (const pane of [chat, shared]) {
      await expect(pane.message(reply)).toBeVisible({ timeout: 15_000 });
      await expect(pane.message(terminalReply).or(pane.message(queued)).or(pane.message(reply)))
        .toHaveText([terminalReply, queued, reply]);
    }
  } finally {
    await other.close();
  }
});

test("自由讨论首发丢失回执和离线重连不重放，离开后仍完成已接纳回合", async ({ page }) => {
  test.setTimeout(60_000);
  const holdReply = await holdAIReqReply(page, FREE_DISCUSSION_PROTOCOL);
  await page.goto("/");
  await signIn(page, firstEmployee);
  const chat = discussion(page);
  await chat.enter();
  await chat.model(model);
  const prefix = "自由讨论：断线只核对原命令";
  const secondLine = "按 Shift + Enter 只换行";
  const row = chat.row(new RegExp(`^${prefix}`));
  await chat.editor.fill(prefix);
  await chat.editor.press("Shift+Enter");
  await page.keyboard.insertText(secondLine);
  await expect(chat.editor).toHaveJSProperty("innerText", `${prefix}\n${secondLine}`);
  await expect(row).toHaveCount(0);
  const ack = holdReply("sendConversationCommandV4");
  await chat.editor.press("Enter");
  const restore = await (await ack).disconnect();
  try {
    await expect(chat.fresh).toBeVisible();
    await expect(chat.editor).toContainText(prefix);
    await expect(chat.main.getByRole("button", exact("核对发送回执"))).toBeVisible();
    await expect(chat.list.getByText(running, { exact: true })).toHaveCount(0);
  } finally {
    restore();
  }
  await expect(row).toHaveAttribute("aria-current", "true", { timeout: 15_000 });
  await expect(chat.editor).toBeEmpty();
  await expect(chat.message(defaultReply)).toBeVisible({ timeout: 15_000 });
  await expect(chat.stop).toBeHidden();

  await chat.send(finitePrompt);
  await expect(chat.stop).toBeEnabled();
  await expect(row.getByText(running, { exact: true })).toBeVisible();
  const draft = "断线期间保留这条草稿，不自动提交";
  await chat.editor.fill(draft);
  await expect(chat.sendButton).toBeEnabled();
  await expect(chat.stop).toBeHidden();
  const resume = await holdReply.disconnect();
  try {
    await expect(chat.list.getByText(running, { exact: true })).toHaveCount(0);
    await expect(chat.editor).toHaveText(draft);
    await expect(chat.sendButton).toBeDisabled();
  } finally {
    resume();
  }
  await expect(chat.message(terminalReply)).toBeVisible({ timeout: 15_000 });
  await expect(row).toHaveAttribute("aria-current", "true");
  await expect(row.getByText(unread, { exact: true })).toHaveCount(0);
  await expect(chat.stop).toBeHidden();
  await expect(chat.editor).toHaveText(draft);
  await expect(chat.sendButton).toBeEnabled();

  await chat.send(finitePrompt);
  await expect(chat.stop).toBeEnabled();
  await chat.top.getByRole("button", exact("项目总览")).click();
  await expect(chat.sidebar).toBeHidden();
  await chat.enter();
  await row.click();
  await expect(chat.message(terminalReply)).toHaveCount(2, { timeout: 15_000 });
  await expect(chat.stop).toBeHidden();
  const directory = await realpath(freeDiscussionDirectory("yellow"));
  const logs = (await readNativeJournals(e2ePaths("yellow").teamDiscussionSessions, [directory]))
    .filter(({ userTexts }) => userTexts[0]?.startsWith(prefix));
  expect(logs.map(({ userTexts }) => userTexts)).toEqual([[`${prefix}\n${secondLine}`, finitePrompt, finitePrompt]]);
});

test("自由讨论有草稿时 Esc 停止，退回附件超限仍可逐个移除", async ({ page }) => {
  test.setTimeout(60_000);
  await page.goto("/");
  await signIn(page, firstEmployee);
  const chat = discussion(page);
  await chat.enter();
  await chat.model(model);
  await chat.send("退回附件合并本地草稿");
  await expect(chat.message(defaultReply)).toBeVisible();
  await chat.send(slowPrompt);
  await expect(chat.stop).toBeEnabled();
  const picker = chat.main.locator(".chat-composer-frame input[type=file]");
  const attachments = chat.main.getByRole("button", { name: /^移除附件：/ });
  for (let index = 0; index < 10; index++) {
    if (index === 8) {
      await chat.send("八个附件的引导消息");
      await expect(chat.timeline.locator("[data-v4-pending-guide-list]")).toContainText("八个附件的引导消息");
      await expect(attachments).toHaveCount(0);
    }
    await picker.setInputFiles({
      name: `example-${index}.txt`, mimeType: "text/plain", buffer: Buffer.from(String(index)),
    });
    await expect(attachments).toHaveCount(index % 8 + 1);
  }
  await chat.editor.fill("停止前未发的正文");
  await expect(chat.stop).toBeHidden();
  await chat.main.getByRole("button", exact("添加")).click();
  await expect(page.getByRole("button", exact("上传文件"))).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", exact("上传文件"))).toBeHidden();
  await expect(attachments).toHaveCount(2);
  await expect(chat.timeline.locator("[data-v4-pending-guide-list]")).toContainText("八个附件的引导消息");
  // 菜单关闭后焦点回到添加按钮，Radix 会打开提示并在退出动画中继续捕获 Esc。
  // 先实际回到编辑区，确认提示层卸载，再检验会话内的停止快捷键。
  await chat.editor.click();
  await expect(chat.editor).toBeFocused();
  await expect(page.locator('[data-slot="tooltip-content"]')).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(chat.editor.locator("p")).toHaveText(["八个附件的引导消息", "停止前未发的正文"]);
  await expect(attachments).toHaveCount(10);
  await attachments.first().click();
  await expect(attachments).toHaveCount(9);
  await expect(chat.sendButton).toBeDisabled();
  await attachments.first().click();
  await expect(attachments).toHaveCount(8);
  await expect(chat.sendButton).toBeEnabled();
});

test("首发上传中切走，断线失败的附件草稿可恢复，不覆盖新编辑", async ({ page }) => {
  const holdReply = await holdAIReqReply(page, FREE_DISCUSSION_PROTOCOL);
  await page.goto("/");
  await signIn(page, firstEmployee);
  const chat = discussion(page);
  await chat.enter();
  await chat.model(model);
  await chat.main.locator(".chat-composer-frame input[type=file]").setInputFiles({
    name: "draft.txt", mimeType: "text/plain", buffer: Buffer.from("首发附件"),
  });
  const begin = holdReply("attachmentBeginV4");
  await chat.send("恢复原始附件草稿");
  const held = await begin;
  await chat.create.click();
  await expect(chat.editor).toBeEmpty();
  await chat.editor.fill("新会话另一份内容");
  const restore = await held.disconnect();
  try {
    await expect(chat.editor).toHaveText("新会话另一份内容");
    await chat.main.getByRole("button", { name: /恢复草稿.*恢复原始附件草稿/ }).click();
    await expect(chat.editor).toHaveText("恢复原始附件草稿");
    await expect(chat.main.getByRole("button", exact("移除附件：draft.txt"))).toBeVisible();
    await expect(chat.main.getByRole("alert")).toBeVisible();
  } finally {
    restore();
  }
  await expect(chat.sendButton).toBeEnabled({ timeout: 15_000 });
  await chat.main.getByRole("button", { name: /恢复草稿.*新会话另一份内容/ }).click();
  await expect(chat.editor).toHaveText("新会话另一份内容");
  await expect(chat.main.getByRole("button", exact("移除附件：draft.txt"))).toHaveCount(0);
});

test("自由讨论附件首发拒绝团队命令，保留附件和主草稿，子对话只读", async ({ page }) => {
  test.setTimeout(75_000);
  await page.setViewportSize(viewports[1]);
  const directory = freeDiscussionDirectory("yellow");
  const { workspace } = e2ePaths("yellow");
  const inputs = ["parent-tool.txt", "child-tool.txt", "child-second-tool.txt"];
  await Promise.all(inputs.map((name) => copyFile(join(workspace, name), join(directory, name))));
  await page.goto("/");
  await signIn(page, secondEmployee);
  const chat = discussion(page);
  await chat.enter();
  await chat.model(model);
  const title = "自由讨论附件验收：保留这份发布说明";
  const source = "# 发布说明\n\n这是首发采用的 Markdown 原文。\n";
  await chat.main.getByRole("button", exact("添加")).click();
  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    page.getByRole("button", exact("上传文件")).click(),
  ]);
  await chooser.setFiles({ name: "release-notes.md", mimeType: "text/markdown", buffer: Buffer.from(source) });
  await chat.send("/team");
  await expect(page.getByText(/斜杠命令仅支持/)).toBeVisible();
  await expect(chat.fresh).toBeVisible();
  await expect(chat.editor).toHaveText("/team");
  await expect(chat.row(title)).toHaveCount(0);
  await chat.send(title);
  await expect(chat.message(defaultReply)).toBeVisible({ timeout: 15_000 });
  await expect(chat.row(title)).toHaveAttribute("aria-current", "true");
  await page.reload();
  await chat.enter();
  await chat.open(title, true);
  await expect(chat.message(title)).toBeVisible();
  await chat.timeline.getByRole("button", exact("打开文本附件")).click();
  const preview = page.getByRole("dialog", exact("release-notes.md"));
  await expect(preview.locator("pre")).toHaveJSProperty("textContent", source);
  await preview.getByRole("button", exact("关闭")).click();

  await chat.create.click();
  await expect(chat.fresh).toBeVisible();
  await chat.model("zcode-agent");
  await chat.send("E2E delegate to child.");
  await expect(chat.message("VidaiMock E2E agent finished.")).toBeVisible({ timeout: 30_000 });
  expect(await readFile(join(directory, "parent-agent-output.txt"), "utf8")).toBe("E2E_PARENT_AGENT_WROTE\n");
  expect(await readFile(join(directory, "child-agent-output.txt"), "utf8")).toBe("E2E_FIRST_CHILD_WROTE\n");
  const agents = chat.main.getByRole("group", exact("代理对话"));
  await chat.editor.fill("仅属于主对话的草稿");
  await agents.getByRole("button", { name: /^task(?: 1)? · 已执行/ }).click();
  await expect(chat.message("VidaiMock E2E child finished.")).toBeVisible();
  await expect(chat.main.getByRole("textbox")).toHaveCount(0);
  await expect(chat.main.getByRole("button", { name: /^发送/ })).toHaveCount(0);
  await agents.getByRole("button", exact("主代理")).click();
  await expect(chat.message("VidaiMock E2E agent finished.")).toBeVisible();
  await expect(chat.editor).toHaveText("仅属于主对话的草稿");
});

test("浏览器历史进入自由讨论仍经未保存门禁", async ({ page }) => {
  await page.goto("/");
  await signIn(page, "g00000000");
  const chat = discussion(page);
  await chat.enter();
  await chat.top.getByRole("button", exact("设置")).click();
  const settings = page.getByTestId("aireq-settings");
  await settings.getByRole("button", exact("项目配置")).click();
  const card = settings.getByRole("article").filter({
    has: page.getByRole("heading", exact("模型库开发")),
  });
  await card.getByRole("button", exact("编辑配置")).click();
  const form = page.getByRole("dialog", exact("编辑项目配置"));
  const input = form.getByRole("textbox", exact("工作目录"));
  const draft = join(e2ePaths("yellow").workspace, "uncommitted-free-discussion-gate");
  await input.fill(draft);
  await page.goBack();
  const gate = page.getByRole("dialog", exact("保存更改？"));
  await expect(gate).toBeVisible();
  await gate.getByRole("button", exact("取消")).click();
  await expect(input).toHaveValue(draft);
  await expect(chat.sidebar).toBeHidden();
  await page.goBack();
  await gate.getByRole("button", exact("丢弃")).click();
  await expect(chat.entry).toHaveAttribute("aria-current", "page");
  await expect(chat.fresh).toBeVisible();
  await expect(chat.editor).toBeEditable();
  await expect(settings).toBeHidden();
});
