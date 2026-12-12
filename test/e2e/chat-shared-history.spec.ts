import { randomUUID } from "node:crypto";
import {
  link,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join, relative, toNamespacedPath } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { connectWebChatAgent } from "@zcode/client/agent";
import {
  activate,
  chooseWorkspace,
  closeRecent,
  newChatContext,
  openRecent,
  projectPicker,
} from "./chat-browser.ts";
import {
  loadNativeTerminal,
  readNativeJournals,
  type NativeJournal,
} from "./chat-native-terminal.ts";
import { e2ePaths, e2eWebOrigin, type E2EZone } from "./runtime.ts";

const original = "Chat E2E shared history original";
const firstLive = "Chat E2E shared history from first browser";
const secondLive = "Chat E2E shared history from second browser";
const separate = "Chat E2E shared history separate conversation";
const reply = "VidaiMock E2E response.";

function chatPage(page: Page, isMobile: boolean, workspace: string) {
  const main = page.getByRole("main");
  const messages = main
    .getByTestId("v4-timeline")
    .locator('[data-v4-timeline-message-layer="true"]');
  const recent = page.getByRole("navigation", { name: "最近会话", exact: true });
  const composer = main.getByRole("textbox", { name: "消息内容", exact: true });
  const message = (text: string) => messages.getByText(text, { exact: true });
  const workspaceLabel = main.locator(":scope > header").getByText(workspace, { exact: true });
  const group = recent.locator("section").filter({
    has: page.getByRole("heading", { level: 3, name: workspace, exact: true }),
  });
  const conversation = (title: string) => group.getByRole("button", { name: title, exact: true });
  return {
    composer,
    message,
    async newConversation() {
      await openRecent(page, isMobile);
      await activate(page.getByRole("button", { name: "新建会话", exact: true }), isMobile);
      await expect(main.getByRole("heading", { name: "新会话", exact: true })).toBeVisible();
      if (isMobile) await expect(recent).toBeHidden();
    },
    async open(firstPrompt: string) {
      await openRecent(page, isMobile);
      const item = conversation(firstPrompt);
      await activate(item, isMobile);
      if (isMobile) await expect(recent).toBeHidden();
      else await expect(item).toHaveAttribute("aria-current", "true");
      // The restored pane can show a generated title rather than the recent item's full prompt.
      await expect(message(firstPrompt)).toBeVisible();
      await expect(workspaceLabel).toBeVisible();
    },
    async send(text: string) {
      await composer.fill(text);
      await activate(main.getByRole("button", { name: "发送消息", exact: true }), isMobile);
    },
    async expectTurn(text: string, replyCount: number) {
      await expect(workspaceLabel).toBeVisible();
      await expect(message(text)).toBeVisible();
      await expect(message(reply)).toHaveCount(replyCount, { timeout: 30_000 });
      await expect(message(reply).last()).toBeVisible();
      await expect(main.getByRole("button", { name: "停止当前任务", exact: true })).toBeHidden();
    },
  };
}

test("删除会话可取消，确认后删除 OMP 日志并返回新会话", async ({ page, isMobile }) => {
  const { workspace, agentSessions } = e2ePaths("yellow");
  const directory = await realpath(await mkdtemp(join(workspace, "delete-chat-")));
  const chat = chatPage(page, isMobile, directory);
  await page.goto("/chat");
  await chooseWorkspace(page, isMobile, directory);
  const remove = page.getByRole("button", { name: "删除会话", exact: true });
  await expect(remove).toHaveCount(0);
  await chat.send(original);
  await chat.expectTurn(original, 1);
  const journals = await readNativeJournals(agentSessions, [directory]);
  expect(journals).toHaveLength(1);
  await activate(remove, isMobile);
  await activate(page.getByRole("button", { name: "取消", exact: true }), isMobile);
  await expect(chat.message(original)).toBeVisible();
  await activate(remove, isMobile);
  await activate(page.getByRole("button", { name: "确认删除" }), isMobile);
  await expect(page.getByRole("heading", { name: "新会话", exact: true })).toBeVisible();
  await expect(remove).toHaveCount(0);
  await expect(stat(toNamespacedPath(journals[0]!.file))).rejects.toMatchObject({ code: "ENOENT" });
  await page.reload();
  await openRecent(page, isMobile);
  await expect(
    page
      .getByRole("navigation", { name: "最近会话" })
      .getByRole("heading", { name: directory, exact: true }),
  ).toHaveCount(0);
});

test("两个独立浏览器共享会话历史和实时消息，不串入另一会话", async ({
  page,
  browser,
  isMobile,
}, testInfo) => {
  test.setTimeout(90_000);
  // The provider expects exact prompts; the real workspace separates these sessions across projects.
  const workspace = await realpath(
    await mkdtemp(join(e2ePaths("yellow").workspace, "shared-history-")),
  );
  const first = chatPage(page, isMobile, workspace);
  const independent = await newChatContext(browser, testInfo);
  try {
    const [secondPage] = await Promise.all([independent.newPage(), page.goto("/chat")]);
    await chooseWorkspace(page, isMobile, workspace);
    await first.send(original);
    await first.expectTurn(original, 1);
    await first.newConversation();
    await first.send(separate);
    await first.expectTurn(separate, 1);
    await first.open(original);
    await first.expectTurn(original, 1);
    await first.composer.fill(firstLive);

    const second = chatPage(secondPage, isMobile, workspace);
    await secondPage.goto("/chat");
    await second.open(original);
    await second.expectTurn(original, 1);
    await expect(second.message(separate)).toBeHidden();
    await expect(second.message(firstLive)).toBeHidden();
    await expect(second.composer).toHaveText("");

    // Both pages stay on the open conversation while the real service broadcasts the new turns.
    await first.send(firstLive);
    await second.expectTurn(firstLive, 2);
    await second.send(secondLive);
    await Promise.all([first.expectTurn(secondLive, 3), second.expectTurn(secondLive, 3)]);

    await second.open(separate);
    await second.expectTurn(separate, 1);
    for (const text of [original, firstLive, secondLive]) {
      await expect(second.message(text)).toBeHidden();
      await expect(first.message(text)).toBeVisible();
    }
    await expect(first.message(separate)).toBeHidden();
    await second.open(original);
    await second.expectTurn(secondLive, 3);
    await expect(second.message(original)).toBeVisible();
    await expect(second.message(firstLive)).toBeVisible();
    await expect(second.message(separate)).toBeHidden();
  } finally {
    await independent.close();
  }
});

test("根外 TUI 历史项目可在原目录新建并首发，手动输入同一路径仍被拒绝", async ({
  page,
  isMobile,
}) => {
  test.setTimeout(60_000);
  const { home, workspace, configRoot, agentSessions } = e2ePaths("yellow");
  const { start: startTui } = await loadNativeTerminal();
  const outside = await realpath(await mkdtemp(join(dirname(workspace), "tui-outside-")));
  const reference = "tui-history-reference.txt";
  await writeFile(join(outside, reference), "OMP history workspace file");
  const skillName = "outside-history-proof";
  const skillDirectory = join(outside, ".omp", "skills", skillName);
  await mkdir(skillDirectory, { recursive: true });
  await writeFile(
    join(skillDirectory, "SKILL.md"),
    `---\nname: ${skillName}\ndescription: Verify the native history project catalog.\n---\nOutside history Skill.\n`,
  );
  const tuiPrompt = "Chat E2E controls selected model";
  const tuiReply = "Chat controls selected model: zcode-chat.";
  const terminal = startTui({ cwd: outside, home, configRoot, prompt: tuiPrompt });
  try {
    await terminal.expectOutput(tuiReply);
    await terminal.quit();
  } finally {
    await terminal.dispose();
  }

  await page.goto("/chat");
  const historical = chatPage(page, isMobile, outside);
  const skill = page.getByRole("option", { name: /^\/skill:outside-history-proof(?:\s|$)/ });
  const anySkill = page.getByRole("option", { name: /^\/skill:/ }).first();
  const rename = page.getByRole("option", { name: /^\/rename(?:\s|$)/ });
  const session = page.getByRole("option", { name: /^\/session(?:\s|$)/ });
  const openMenu = async () => {
    await historical.composer.fill("");
    await historical.composer.pressSequentially("/");
  };
  const filePanel = page.locator('[data-trigger="@"]');
  const fileOption = filePanel.getByRole("option").filter({ hasText: reference });
  const openFileMenu = async () => {
    await historical.composer.fill("");
    await page.keyboard.insertText("@tui-history-ref");
  };
  await historical.open(tuiPrompt);
  await expect(historical.message(tuiReply)).toBeVisible();
  await historical.composer.fill("");
  await page.keyboard.insertText(`#${tuiPrompt.split(" ")[0]}`);
  const historyOption = page.locator('[data-trigger="#"]').getByRole("option", {
    name: `${tuiPrompt} ${basename(outside)}`,
    exact: true,
  });
  await expect(historyOption).toBeVisible();
  await openFileMenu();
  await expect(fileOption).toBeVisible();
  await openMenu();
  await expect(rename).toBeVisible();
  await expect(session).toBeVisible();
  await expect(anySkill).toBeVisible();
  const main = page.getByRole("main");
  await historical.newConversation();
  await chooseWorkspace(page, isMobile, outside);
  await openFileMenu();
  await expect(filePanel.getByText(/^工作目录不可用/)).toBeVisible();
  await expect(fileOption).toHaveCount(0);
  await openMenu();
  await expect(skill).toHaveCount(0);
  await expect(anySkill).toHaveCount(0);
  await historical.send(separate);
  await expect(main.getByRole("alert")).toHaveText(
    "工作目录不可用，请输入服务端工作目录根下已有的目录。",
  );
  await expect(historical.composer).toHaveText(separate);
  await expect(historical.message(separate)).toHaveCount(0);

  await openRecent(page, isMobile);
  await activate(page.getByRole("button", { name: `新建任务：${outside}`, exact: true }), isMobile);
  await expect(main.getByRole("heading", { name: "新会话", exact: true })).toBeVisible();
  await expect(historical.composer).toHaveText(separate);
  await openRecent(page, isMobile);
  await expect(projectPicker(page, isMobile)).toHaveAccessibleName(`选择项目：${outside}`);
  await closeRecent(page, isMobile);
  await openFileMenu();
  await expect(fileOption).toBeVisible();
  await openMenu();
  await expect(anySkill).toBeVisible();
  await historical.composer.pressSequentially("skill:outside-history");
  await expect(skill).toBeVisible();
  await expect(rename).toHaveCount(0);
  await expect(session).toHaveCount(0);
  await historical.send(separate);
  await historical.expectTurn(separate, 1);
  await expect(historical.composer).toBeEmpty();
  await historical.open(tuiPrompt);
  await expect(historical.message(tuiReply)).toBeVisible();
  await expect(historical.message(separate)).toHaveCount(0);
  await historical.open(separate);
  await historical.expectTurn(separate, 1);
  await openMenu();
  await expect(rename).toBeVisible();
  await expect(session).toBeVisible();
  await expect(anySkill).toBeVisible();
  await expect
    .poll(async () => (await readNativeJournals(agentSessions, [outside])).map((entry) => entry.userTexts))
    .toEqual(expect.arrayContaining([[tuiPrompt], [separate]]));
});

test("真实 OMP TUI 与 Web 轮流续写原日志，第二写者被拒绝后可手动重发", async ({
  page,
  isMobile,
}) => {
  test.setTimeout(90_000);
  const { home, workspace, configRoot, agentSessions } = e2ePaths("yellow");
  const [webDirectory, tuiDirectory, { start: startTui, listSessions }] = await Promise.all([
    mkdtemp(join(workspace, "web-first-")).then((path) => realpath(path)),
    mkdtemp(join(workspace, "tui-first-")).then((path) => realpath(path)),
    loadNativeTerminal(),
    page.goto("/chat"),
  ]);
  const web = chatPage(page, isMobile, webDirectory);
  const tui = chatPage(page, isMobile, tuiDirectory);
  const webFirst = "Web creates the original terminal conversation";
  const tuiPrompt = "Chat E2E controls selected model";
  const tuiReply = "Chat controls selected model: zcode-chat.";
  const manualRetry = "Web retry after terminal releases the original";
  const webContinuesTui = "Web continues the conversation created in the terminal";

  async function oneJournal(cwd: string, expected: string[]) {
    let journals: NativeJournal[] = [];
    await expect(async () => {
      journals = await readNativeJournals(agentSessions, [cwd]);
      expect(journals.map(({ userTexts }) => userTexts)).toEqual([expected]);
    }).toPass({ timeout: 10_000 });
    return journals[0]!;
  }

  await chooseWorkspace(page, isMobile, webDirectory);
  await web.send(webFirst);
  await web.expectTurn(webFirst, 1);
  const original = await oneJournal(webDirectory, [webFirst]);

  const resumedTui = startTui({
    cwd: webDirectory,
    home,
    configRoot,
    sessionId: original.id,
    prompt: tuiPrompt,
  });
  try {
    await resumedTui.expectOutput(webFirst);
    await resumedTui.expectOutput(tuiReply);
    const resumed = await oneJournal(webDirectory, [webFirst, tuiPrompt]);
    expect(resumed).toEqual({ ...original, userTexts: [webFirst, tuiPrompt] });

    await page.reload();
    await web.open(webFirst);
    await expect(web.message(tuiPrompt)).toBeVisible();
    await expect(web.message(tuiReply)).toBeVisible();
    const beforeRejection = await readFile(toNamespacedPath(original.file));
    await activate(page.getByRole("button", { name: "删除会话", exact: true }), isMobile);
    await activate(page.getByRole("button", { name: "确认删除" }), isMobile);
    await expect(page.getByRole("main").getByRole("alert")).toContainText("OMP TUI 正占用此会话");
    await expect(web.message(tuiPrompt)).toBeVisible();
    await web.send(manualRetry);
    const main = page.getByRole("main");
    await expect(main.getByRole("alert")).toHaveText(
      "OMP TUI 正占用此会话，请切换或退出该会话后重试。",
    );
    await expect(web.composer).toHaveText(manualRetry);
    await expect(web.message(manualRetry)).toHaveCount(0);
    expect(await readNativeJournals(agentSessions, [webDirectory])).toEqual([resumed]);
    expect(await readFile(toNamespacedPath(original.file))).toEqual(beforeRejection);

    await resumedTui.quit();
    await activate(main.getByRole("button", { name: "发送消息", exact: true }), isMobile);
    await web.expectTurn(manualRetry, 2);
    await expect(web.composer).toBeEmpty();
    expect(await oneJournal(webDirectory, [webFirst, tuiPrompt, manualRetry])).toEqual({
      ...original,
      userTexts: [webFirst, tuiPrompt, manualRetry],
    });
  } finally {
    await resumedTui.dispose();
  }

  const freshTui = startTui({ cwd: tuiDirectory, home, configRoot, prompt: tuiPrompt });
  try {
    await freshTui.expectOutput(tuiReply);
    await freshTui.quit();
  } finally {
    await freshTui.dispose();
  }
  const tuiOriginal = await oneJournal(tuiDirectory, [tuiPrompt]);
  await page.reload();
  await tui.open(tuiPrompt);
  await expect(tui.message(tuiReply)).toBeVisible();
  await tui.send(webContinuesTui);
  await tui.expectTurn(webContinuesTui, 1);
  expect(await oneJournal(tuiDirectory, [tuiPrompt, webContinuesTui])).toEqual({
    ...tuiOriginal,
    userTexts: [tuiPrompt, webContinuesTui],
  });

  await page.reload();
  await openRecent(page, isMobile);
  const recent = page.getByRole("navigation", { name: "最近会话", exact: true });
  for (const [cwd, first] of [
    [webDirectory, webFirst],
    [tuiDirectory, tuiPrompt],
  ]) {
    const group = recent.locator("section").filter({
      has: page.getByRole("heading", { level: 3, name: cwd, exact: true }),
    });
    await expect(group.getByRole("list").getByRole("button")).toHaveCount(1);
    await expect(group.getByRole("button", { name: first, exact: true })).toBeVisible();
  }

  await test.step("已确认可读的个人原生日志不对红区和 AIReq 开放", async () => {
    const red = e2ePaths("red");
    const redFile = join(red.agentSessions, relative(agentSessions, tuiOriginal.file));
    await mkdir(toNamespacedPath(dirname(redFile)), { recursive: true });
    // Give the actual red SDK root the *same file*, not an empty sibling root
    // or an out-of-root symlink that native history would reject independently.
    await link(toNamespacedPath(tuiOriginal.file), toNamespacedPath(redFile));
    const lifetime = new AbortController();
    try {
      const info = (file: string) => stat(toNamespacedPath(file), { bigint: true });
      const [source, alias] = await Promise.all([info(tuiOriginal.file), info(redFile)]);
      expect({ dev: alias.dev, ino: alias.ino }).toEqual({ dev: source.dev, ino: source.ino });
      expect(await listSessions(red.agentSessions)).toContainEqual(
        expect.objectContaining({
          id: tuiOriginal.id,
          path: redFile,
          cwd: tuiDirectory,
          firstMessage: tuiPrompt,
        }),
      );

      async function openEntry(zone: E2EZone, path: "/ws/chat" | "/ws") {
        const url = new URL(path, e2eWebOrigin(zone));
        url.protocol = "ws:";
        const clientId = randomUUID();
        url.searchParams.set("clientId", clientId);
        if (path === "/ws") url.searchParams.set("employeeId", "a00000001");
        const { agent } = await connectWebChatAgent(url.href, { signal: lifetime.signal });
        const hello = await agent.helloConversationV4();
        await agent.initializeConversationV4({
          kind: "clientHello",
          protocolVersion: hello.protocolVersion,
          clientId,
        });
        return agent;
      }

      const local = await openEntry("yellow", "/ws/chat");
      const session = (await local.listRecentChatSessions!())
        .flatMap(({ sessions }) => sessions)
        .find(({ workspacePath, title }) => workspacePath === tuiDirectory && title === tuiPrompt);
      expect(session).toBeDefined();
      const { sessionId, workspacePath, workspaceIdentity } = session!;
      const target = { sessionId, workspacePath, workspaceIdentity };
      const range = { ...target, limit: 10 };
      expect((await local.conversationRowsRangeV4(range)).rows).toContainEqual(
        expect.objectContaining({ kind: "userInput", text: tuiPrompt }),
      );

      await page.goto(new URL("/chat", e2eWebOrigin("red")).href);
      await openRecent(page, isMobile);
      await expect(
        recent
          .getByRole("heading", { level: 3 })
          .first()
          .or(recent.getByText("发送消息后，会话会显示在这里。", { exact: true })),
      ).toBeVisible();
      await expect(recent.getByRole("button", { name: tuiPrompt, exact: true })).toHaveCount(0);
      await expect(recent.getByRole("heading", { name: tuiDirectory, exact: true })).toHaveCount(0);
      const [redChat, business] = await Promise.all([
        openEntry("red", "/ws/chat"),
        openEntry("yellow", "/ws"),
      ]);
      await Promise.all(
        [redChat, business].flatMap((entry) => [
          expect(entry.subscribeConversationV4(target)).rejects.toThrow(/会话不存在或当前无法访问/),
          expect(entry.conversationRowsRangeV4(range)).rejects.toThrow(/会话不存在或当前无法访问/),
        ]),
      );
    } finally {
      lifetime.abort();
      await unlink(toNamespacedPath(redFile));
    }
  });
});
