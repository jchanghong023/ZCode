import { copyFile, mkdir, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Locator, type Page, type TestInfo } from "@playwright/test";
import { FREE_DISCUSSION_PROTOCOL } from "@zcode/services/zcode-agent";
import { signIn } from "./aireq-discussion-browser.ts";
import type { DiscussionSeed } from "./aireq-free-discussion-seed.ts";
import { deferSend, holdAIReqReply } from "./aireq-navigation-transport.ts";
import { closeSessionModelRow, openModelRow, pickModel, sessionModels } from "./chat-browser.ts";
import {
  downloadFile,
  downloadName,
  fileCallCompleted,
  publishPrompt,
} from "./chat-download-browser.ts";
import { readNativeJournals } from "./chat-native-terminal.ts";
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
      await main.getByRole("button", exact("模型")).click();
      const picker = await openModelRow(sessionModels(page), false, "default");
      await pickModel(picker, false, name);
      await closeSessionModelRow(picker, false);
    },
    async send(text: string) {
      await editor.fill(text);
      await editor.press("Enter");
    },
  };
}

async function seedHistory(zone: E2EZone, seeds: DiscussionSeed[]) {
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

test("不选项目即可进入自由讨论，原生历史只取固定目录的最近二十条", async ({ page }, info) => {
  test.setTimeout(60_000);
  const zone = "red";
  const current = Date.UTC(2026, 9, 15, 12);
  const directory = await realpath(freeDiscussionDirectory(zone));
  const elsewhere = join(e2ePaths(zone).workspace, "free-discussion-excluded");
  await mkdir(elsewhere, { recursive: true });
  const titles = Array.from({ length: 25 }, (_, index) => `自由讨论原生历史 ${String(index).padStart(2, "0")}`);
  await seedHistory(zone, [
    ...titles.map((title, index) => ({
      cwd: directory,
      title,
      lastActivityAt:
        index > 5
          ? Date.UTC(2026, 9, index === 24 ? 15 : index === 23 ? 14 : 13, 10, index)
          : Date.UTC(2025, 11, 31, 10, index),
    })),
    { cwd: elsewhere, title: "固定目录以外的更新记录", lastActivityAt: current },
  ]);
  await page.clock.install({ time: current });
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
    await expect(chat.row(titles[24]!).locator("time")).toHaveText("10:24");
    await expect(chat.row(titles[23]!).locator("time")).toHaveText("昨天");
    await expect(chat.row(titles[22]!).locator("time")).toHaveText("10/13");
    await expect(chat.row(titles[5]!).locator("time")).toHaveText("2025/12/31");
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
  const { agentSessions } = e2ePaths(zone);
  const journals = await readNativeJournals(agentSessions, [directory]);
  expect(journals.map(({ userTexts }) => userTexts[0])).toEqual(titles);
  const old = journals.find(({ userTexts }) => userTexts[0] === titles[0])!;
  const appended = "在原生入口续写后回到最近会话";
  await seedHistory(zone, [
    { cwd: directory, file: old.file, text: appended, lastActivityAt: current },
  ]);
  await page.clock.setSystemTime(current + 24 * 60 * 60_000);
  await page.reload();
  await chat.enter();
  await expect(chat.list.getByRole("button").first()).toHaveAccessibleName(titles[0]!);
  await expect(chat.row(titles[5]!)).toHaveCount(0);
  await expect(chat.row("固定目录以外的更新记录")).toHaveCount(0);
  await expect(chat.list.getByRole("button")).toHaveCount(20);
  await expect(chat.row(titles[24]!).locator("time")).toHaveText("昨天");
  await chat.open(titles[0]!);
  await expect(chat.message(appended)).toBeVisible();
});

test("自由讨论跨工号共享，可停止、切换模型和续聊，后台完成保留时间", async ({ page, browser }, info) => {
  test.setTimeout(75_000);
  const directory = await realpath(freeDiscussionDirectory("yellow"));
  const longTitle = "共享自由讨论：很长的设计与验收记录，标题空间不足时仍须为运行状态和最后活动时间保留完整位置";
  const otherTitle = "共享自由讨论：另一条独立原生日志";
  const now = Date.now();
  await seedHistory("yellow", [
    { cwd: directory, title: longTitle, lastActivityAt: now },
    { cwd: directory, title: otherTitle, lastActivityAt: now - 60_000 },
  ]);
  await page.goto("/");
  await signIn(page, firstEmployee);
  const chat = discussion(page);
  await chat.enter();
  await expectNoManagement(chat.main, chat.list, directory);
  await chat.open(longTitle, true);
  await expect(chat.message(longTitle)).toBeVisible();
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
    const journal = (await readNativeJournals(e2ePaths("yellow").agentSessions, [directory]))
      .filter(({ userTexts }) => userTexts[0] === longTitle);
    expect(journal.map(({ userTexts }) => userTexts)).toEqual([[longTitle, slowPrompt, probe, finitePrompt]]);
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
  const logs = (await readNativeJournals(e2ePaths("yellow").agentSessions, [directory]))
    .filter(({ userTexts }) => userTexts[0]?.startsWith(prefix));
  expect(logs.map(({ userTexts }) => userTexts)).toEqual([[`${prefix}\n${secondLine}`, finitePrompt, finitePrompt]]);
});

test("自由讨论下载真实交付文件并保留聊天草稿", async ({ page }, info) => {
  test.setTimeout(60_000);
  const directory = await mkdtemp(join(freeDiscussionDirectory("yellow"), "published-"));
  const name = "自由讨论 交付说明.txt";
  const bytes = Buffer.from("自由讨论下载的是发布时的文件内容。\n");
  await writeFile(join(directory, name), bytes);
  await page.goto("/");
  await signIn(page, secondEmployee);
  const chat = discussion(page);
  await chat.enter();
  await chat.model(model);
  const title = publishPrompt(`${basename(directory)}/${name}`);
  await chat.send(title);
  await expect(chat.message(fileCallCompleted)).toBeVisible({ timeout: 25_000 });
  await expect(chat.stop).toBeHidden();
  await expect(chat.timeline.getByText(name, { exact: true })).toBeVisible();
  const download = chat.timeline.getByRole("button", downloadName);
  await expect(download).toHaveCount(1);
  const draft = "下载附件后继续编辑这条自由讨论草稿。";
  await chat.editor.fill(draft);
  await capture(page, info, "自由讨论下载及草稿");
  const published = await downloadFile(download, false, name, bytes);
  await expect(chat.editor).toHaveText(draft);
  await expect(chat.row(title)).toHaveAttribute("aria-current", "true");

  await page.reload();
  await chat.enter();
  await chat.open(title);
  await expect(download).toHaveCount(1);
  expect((await downloadFile(download, false, name, bytes)).id).toBe(published.id);
});

test("自由讨论的附件首发与历史重开、原生工具和子对话沿用桌面聊天", async ({ page }) => {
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
  await agents.getByRole("button", { name: /^task(?: 1)? · 已执行/ }).click();
  await expect(chat.message("VidaiMock E2E child finished.")).toBeVisible();
  await chat.main.getByRole("textbox", exact("发给：task")).fill("E2E follow up with child.");
  await chat.main.getByRole("button", exact("发送给task")).click();
  await expect(chat.message("VidaiMock E2E child follow-up.")).toBeVisible({ timeout: 20_000 });
  await agents.getByRole("button", exact("主代理")).click();
  await expect(chat.message("VidaiMock E2E agent finished.")).toBeVisible();
  await expect(chat.message("E2E follow up with child.")).toHaveCount(0);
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
