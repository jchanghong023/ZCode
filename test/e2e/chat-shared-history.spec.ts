import { randomUUID } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { networkInterfaces } from "node:os";
import { basename, dirname, join, toNamespacedPath } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { connectFreeDiscussion } from "@zcode/client/aireq";
import { connectWebChatAgent } from "@zcode/client/agent";
import {
  activate,
  chooseWorkspace,
  closeRecent,
  newChatContext,
  openRecent,
  projectPicker,
  selectModel,
} from "./chat-browser.ts";
import {
  loadNativeTerminal,
  readNativeJournals,
  type NativeJournal,
} from "./chat-native-terminal.ts";
import { e2ePaths, e2ePorts, e2eWebOrigin } from "./runtime.ts";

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
    conversation,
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

test("冷重读个人历史可查看 Markdown，普通附件仍只展示且拒绝跨会话读取", async ({
  page,
  isMobile,
}) => {
  test.setTimeout(60_000);
  const { workspace, agentSessions } = e2ePaths("chat");
  const directory = await realpath(await mkdtemp(join(workspace, "chat-markdown-")));
  const chat = chatPage(page, isMobile, directory);
  const title = "Chat history with a Markdown attachment";
  const otherTitle = "Chat history without this attachment";
  const prompt = "Keep these notes with this turn";
  const markdown = "# Original notes\n\n保留发送时的 Markdown 内容。\n";
  const otherMarkdown = "# Same name, different conversation\n";
  await page.goto("/");
  await chooseWorkspace(page, isMobile, directory);
  await chat.send(title);
  await chat.expectTurn(title, 1);

  const main = page.getByRole("main");
  async function attach(files: { name: string; mimeType: string; buffer: Buffer }[]) {
    await activate(main.getByRole("button", { name: "添加", exact: true }), isMobile);
    const [chooser] = await Promise.all([
      page.waitForEvent("filechooser"),
      activate(page.getByRole("button", { name: "上传文件", exact: true }), isMobile),
    ]);
    await chooser.setFiles(files);
  }
  await attach([
    { name: "release.md", mimeType: "text/plain", buffer: Buffer.from(markdown) },
    { name: "plain.txt", mimeType: "text/plain", buffer: Buffer.from("Plain attachment") },
  ]);
  await chat.send(prompt);
  await chat.expectTurn(prompt, 2);

  // 另一条同目录会话提供真正可访问的同名文件，不用伪造任何会话或附件标识。
  await chat.newConversation();
  await chat.send(otherTitle);
  await chat.expectTurn(otherTitle, 1);
  await attach([
    { name: "release.md", mimeType: "text/markdown", buffer: Buffer.from(otherMarkdown) },
  ]);
  const otherPrompt = "The other release notes";
  await chat.send(otherPrompt);
  await chat.expectTurn(otherPrompt, 2);

  const [journal] = (await readNativeJournals(agentSessions, [directory])).filter(
    ({ userTexts }) => userTexts[0] === title,
  );
  expect(journal?.userTexts[1]).toContain("release.md");
  // 改动日志版本但不改消息，强制读取 OMP 日志而不是沿用内存行。
  await utimes(toNamespacedPath(journal!.file), new Date(), new Date());
  // 工作区同名文件不能变成内容来源。
  await writeFile(join(directory, "release.md"), "Different workspace file");
  await page.reload();
  await chat.open(title);
  await chat.expectTurn(prompt, 2);
  const turn = main
    .getByTestId("v4-timeline")
    .locator("[data-v4-turn-unit]")
    .filter({ hasText: prompt });
  const openMarkdown = turn.getByRole("button", { name: "打开文本附件", exact: true }).filter({
    hasText: "release.md",
  });
  await expect(turn.getByText("plain.txt", { exact: true })).toBeVisible();
  await expect(turn.getByRole("button").filter({ hasText: "plain.txt" })).toHaveCount(0);
  await activate(openMarkdown, isMobile);
  const dialog = page.getByRole("dialog", { name: "release.md", exact: true });
  await expect(dialog.locator("pre")).toHaveText(markdown);
  await expect(dialog.getByRole("textbox")).toHaveCount(0);

  // 新匿名连接按自己的会话读取权限读取相同历史；普通文件与跨会话 ref 不可读。
  const lifetime = new AbortController();
  try {
    const url = new URL("/ws/chat", e2eWebOrigin("chat"));
    url.protocol = "ws:";
    const clientId = randomUUID();
    url.searchParams.set("clientId", clientId);
    const { agent } = await connectWebChatAgent(url.href, { signal: lifetime.signal });
    const { protocolVersion } = await agent.helloConversationV4();
    await agent.initializeConversationV4({ kind: "clientHello", protocolVersion, clientId });
    const recent = (await agent.listRecentChatSessions()).flatMap(({ sessions }) => sessions);
    const owner = recent.find(
      (session) => session.workspacePath === directory && session.title === title,
    );
    const other = recent.find(
      (session) => session.workspacePath === directory && session.title === otherTitle,
    );
    expect(owner).toBeDefined();
    expect(other).toBeDefined();
    const { workspacePath, workspaceIdentity, sessionId } = owner!;
    const scope = { workspacePath, workspaceIdentity, sessionId };
    const { rows } = await agent.conversationRowsRangeV4({ ...scope, limit: 20 });
    const row = rows.find((item) => item.kind === "userInput" && item.text === prompt);
    if (row?.kind !== "userInput") throw new Error("未找到真实的附件消息。");
    const md = row.attachments?.find((item) => item.fileName === "release.md");
    const plain = row.attachments?.find((item) => item.fileName === "plain.txt");
    expect(md).toBeDefined();
    expect(plain).toBeDefined();
    const read = { ...scope, ref: md!.ref, offset: 0, limit: 4096 };
    const bytes = await agent.attachmentReadV4(read);
    expect(Buffer.from(bytes.dataBase64, "base64").toString()).toBe(markdown);
    await expect(agent.attachmentReadV4({ ...read, ref: plain!.ref })).rejects.toThrow();
    await expect(
      agent.attachmentReadV4({ ...read, sessionId: other!.sessionId }),
    ).rejects.toThrow();
    const otherScope = {
      workspacePath,
      workspaceIdentity: other!.workspaceIdentity,
      sessionId: other!.sessionId,
    };
    const otherHistory = await agent.conversationRowsRangeV4({ ...otherScope, limit: 20 });
    const otherRow = otherHistory.rows.find(
      (item) => item.kind === "userInput" && item.text === otherPrompt,
    );
    if (otherRow?.kind !== "userInput") throw new Error("未找到第二条会话的附件消息。");
    const ownRef = otherRow.attachments?.find((item) => item.fileName === "release.md")?.ref;
    expect(ownRef).toBeDefined();
    const own = await agent.attachmentReadV4({ ...read, ...otherScope, ref: ownRef! });
    expect(Buffer.from(own.dataBase64, "base64").toString()).toBe(otherMarkdown);
  } finally {
    lifetime.abort();
  }
});

test("个人聊天历史的多网页元素附件显示完整名称和数量", async ({ page, isMobile }) => {
  test.setTimeout(60_000);
  const directory = await realpath(
    await mkdtemp(join(e2ePaths("chat").workspace, "chat-web-elements-")),
  );
  const chat = chatPage(page, isMobile, directory);
  const title = "Chat history with page references";
  const prompt = "Compare these page elements";
  await page.goto("/");
  await chooseWorkspace(page, isMobile, directory);
  await chat.send(title);
  await chat.expectTurn(title, 1);

  // 通过真实会话写入旧版网页元素尾块，重开后走历史消息还原，不恢复旧采集入口。
  const lines = [
    prompt,
    "",
    "# Web page elements:",
    "",
    "## Element 1",
    "URL: https://example.test/",
    "Tag: button",
    "## Element 2",
    "URL: https://example.test/",
    "Tag: a",
  ];
  await chat.composer.fill(prompt);
  for (const line of lines.slice(1)) {
    await chat.composer.press("Shift+Enter");
    if (line) await page.keyboard.insertText(line);
  }
  await activate(page.getByRole("button", { name: "发送消息", exact: true }), isMobile);
  await chat.expectTurn(prompt, 2);

  await page.reload();
  await chat.open(title);
  const label = page.getByTestId("web-element-context-chip").getByText("2 个网页元素", {
    exact: true,
  });
  await expect(label).toBeVisible();
});

test("删除会话可取消，确认后删除 OMP 日志并返回新会话", async ({ page, isMobile }) => {
  const { workspace, agentSessions } = e2ePaths("chat");
  const directory = await realpath(await mkdtemp(join(workspace, "delete-chat-")));
  const chat = chatPage(page, isMobile, directory);
  await page.goto("/");
  await chooseWorkspace(page, isMobile, directory);
  const remove = page.getByRole("button", { name: "删除会话", exact: true });
  await expect(remove).toHaveCount(0);
  const kept = "Keep this OMP log";
  await chat.send(kept);
  await chat.expectTurn(kept, 1);
  await chat.newConversation();
  await chat.send(original);
  await chat.expectTurn(original, 1);
  const journals = await readNativeJournals(agentSessions, [directory]);
  expect(journals).toHaveLength(2);
  const removedJournal = journals.find(({ userTexts }) => userTexts.includes(original))!;
  const keptJournal = journals.find(({ userTexts }) => userTexts.includes(kept))!;
  await activate(remove, isMobile);
  // 删除提示必须说明网页与命令行（TUI）两端都会失去这段共享历史。
  await expect(page.getByRole("alertdialog")).toContainText(
    "网页和命令行（OMP TUI）两端都会失去这段历史",
  );
  await activate(page.getByRole("button", { name: "取消", exact: true }), isMobile, 48);
  await expect(chat.message(original)).toBeVisible();
  await activate(remove, isMobile);
  await activate(page.getByRole("button", { name: "确认删除" }), isMobile, 48);
  await expect(page.getByRole("heading", { name: "新会话", exact: true })).toBeVisible();
  await expect(remove).toHaveCount(0);
  await expect(stat(toNamespacedPath(removedJournal.file))).rejects.toMatchObject({
    code: "ENOENT",
  });
  expect(await readNativeJournals(agentSessions, [directory])).toEqual([keptJournal]);
  await page.reload();
  await openRecent(page, isMobile);
  const recent = page.getByRole("navigation", { name: "最近会话", exact: true });
  // 双端共享历史，同名会话须按本次创建的目录核对。
  const group = recent.locator("section").filter({
    has: page.getByRole("heading", { name: directory, level: 3, exact: true }),
  });
  await expect(group.getByRole("button", { name: kept, exact: true })).toBeVisible();
  await expect(recent.getByRole("button", { name: original, exact: true })).toHaveCount(0);
});

test("首发附件不可读时保留新草稿，不产生最近会话或 OMP 日志", async ({ page, isMobile }) => {
  const { workspace, agentSessions } = e2ePaths("chat");
  const directory = await realpath(await mkdtemp(join(workspace, "delete-failed-chat-")));
  const prompt = "Unreadable first file";
  const chat = chatPage(page, isMobile, directory);
  await page.goto("/");
  await chooseWorkspace(page, isMobile, directory);
  const main = page.getByRole("main");
  await activate(main.getByRole("button", { name: "添加", exact: true }), isMobile, 48);
  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    activate(page.getByRole("button", { name: "上传文件", exact: true }), isMobile),
  ]);
  // 上传完成不代表接纳消息；不能把不可读的文件变成一轮已发送的历史。
  await chooser.setFiles({
    name: "binary.dat",
    mimeType: "application/octet-stream",
    buffer: Buffer.from([255]),
  });
  await chat.send(prompt);
  await expect(main.getByRole("alert")).toContainText("binary.dat");
  await expect(chat.message(prompt)).toHaveCount(0);
  await expect(chat.composer).toHaveText(prompt);
  await expect(main.getByRole("button", { name: "移除附件：binary.dat" })).toBeVisible();
  await expect(main.getByRole("heading", { name: "新会话", exact: true })).toBeVisible();
  await expect(main.getByRole("button", { name: "删除会话", exact: true })).toHaveCount(0);
  expect(await readNativeJournals(agentSessions, [directory])).toEqual([]);
  await openRecent(page, isMobile);
  await expect(chat.conversation(prompt)).toHaveCount(0);
});

test("两个独立浏览器共享会话历史和实时消息，不串入另一会话", async ({
  page,
  browser,
  isMobile,
}, testInfo) => {
  test.setTimeout(90_000);
  // The provider expects exact prompts; the real workspace separates these sessions across projects.
  const workspace = await realpath(
    await mkdtemp(join(e2ePaths("chat").workspace, "shared-history-")),
  );
  const first = chatPage(page, isMobile, workspace);
  const independent = await newChatContext(browser, testInfo);
  try {
    const [secondPage] = await Promise.all([independent.newPage(), page.goto("/")]);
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
    await secondPage.goto("/");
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

test("另一匿名浏览器可永久删除共享会话，两端历史和原生日志同时消失", async ({
  page,
  browser,
  isMobile,
}, testInfo) => {
  test.setTimeout(90_000);
  const { agentSessions } = e2ePaths("chat");
  const workspace = await realpath(
    await mkdtemp(join(e2ePaths("chat").workspace, "delete-shared-")),
  );
  const first = chatPage(page, isMobile, workspace);
  const independent = await newChatContext(browser, testInfo);
  try {
    const [secondPage] = await Promise.all([independent.newPage(), page.goto("/")]);
    await chooseWorkspace(page, isMobile, workspace);
    await first.send(original);
    await first.expectTurn(original, 1);
    // 同名会话可能存在于其他工作区；只认本工作区里这条会话对应的原生日志。
    const removedJournal = (await readNativeJournals(agentSessions, [workspace])).find(
      ({ userTexts }) => userTexts.includes(original),
    );
    expect(removedJournal, "the shared conversation must have a native journal").toBeDefined();
    const second = chatPage(secondPage, isMobile, workspace);
    await secondPage.goto("/");
    await second.open(original);
    await expect(second.message(original)).toBeVisible();

    await activate(secondPage.getByRole("button", { name: "删除会话", exact: true }), isMobile);
    await expect(secondPage.getByRole("alertdialog")).toContainText(
      "网页和命令行（OMP TUI）两端都会失去这段历史",
    );
    await activate(secondPage.getByRole("button", { name: "确认删除" }), isMobile);
    await expect(secondPage.getByRole("heading", { name: "新会话", exact: true })).toBeVisible();
    await expect(secondPage.getByRole("button", { name: "删除会话", exact: true })).toHaveCount(0);

    // 另一匿名客户端刷新后也不再看到这条工作区里的会话，对应原生日志已真正删除。
    await page.reload();
    await openRecent(page, isMobile);
    await expect(first.conversation(original)).toHaveCount(0);
    await expect(stat(toNamespacedPath(removedJournal!.file))).rejects.toMatchObject({
      code: "ENOENT",
    });
    expect(await readNativeJournals(agentSessions, [workspace])).toEqual([]);
  } finally {
    await independent.close();
  }
});

test("历史项目新建任务连续删除后，不刷新即可按当前模型在原目录首发", async ({ page, isMobile }) => {
  test.setTimeout(90_000);
  const { home, workspace, configRoot } = e2ePaths("chat");
  const { start } = await loadNativeTerminal();
  const outside = await realpath(await mkdtemp(join(dirname(workspace), "delete-outside-")));
  const terminal = start({ cwd: outside, home, configRoot, prompt: "Keep project history" });
  try {
    await terminal.expectOutput(reply);
    await terminal.quit();
  } finally {
    await terminal.dispose();
  }
  await page.goto("/");
  const chat = chatPage(page, isMobile, outside);
  await openRecent(page, isMobile);
  await activate(page.getByRole("button", { name: `新建任务：${outside}`, exact: true }), isMobile);
  await chat.send(original);
  await chat.expectTurn(original, 1);
  await selectModel(page, isMobile, "zcode-tools");
  const model = page.getByRole("main").getByRole("button", { name: "模型", exact: true });
  await expect(model).toContainText("zcode-tools");
  for (let round = 0; round < 2; round++) {
    await activate(page.getByRole("button", { name: "删除会话", exact: true }), isMobile);
    await activate(page.getByRole("button", { name: "确认删除" }), isMobile);
    await expect(page.getByRole("heading", { name: "新会话", exact: true })).toBeVisible();
    await expect(model).toContainText("zcode-tools");
    await chat.send("Chat E2E controls selected model");
    await expect(chat.message("Chat controls selected model: zcode-tools.")).toBeVisible({
      timeout: 30_000,
    });
    await expect(page.getByRole("main").locator(":scope > header")).toContainText(outside);
  }
  await activate(page.getByRole("button", { name: "删除会话", exact: true }), isMobile);
  await activate(page.getByRole("button", { name: "确认删除" }), isMobile);
  await expect(page.getByRole("heading", { name: "新会话", exact: true })).toBeVisible();
  await chat.open("Keep project history");
  await activate(page.getByRole("button", { name: "删除会话", exact: true }), isMobile);
  await activate(page.getByRole("button", { name: "确认删除" }), isMobile);
  await expect(page.getByRole("heading", { name: "新会话", exact: true })).toBeVisible();
  // 来源会话被删除后仍保留选定项目，但不得再用已删除的记录授权根外目录。
  if (isMobile) {
    await openRecent(page, isMobile);
    await expect(projectPicker(page, isMobile)).toHaveAccessibleName(`选择项目：${outside}`);
    await closeRecent(page, isMobile);
    await expect(page.getByRole("main").locator(":scope > header")).toContainText(
      basename(outside),
    );
  } else {
    await expect(projectPicker(page, isMobile)).toHaveAccessibleName(`选择项目：${outside}`);
  }
  const denied = "删除历史项目来源后不得复用其目录授权";
  await chat.composer.fill(denied);
  await activate(
    page.getByRole("main").getByRole("button", { name: "发送消息", exact: true }),
    isMobile,
  );
  await expect(page.getByRole("main").getByRole("alert")).toHaveText(
    "工作目录不可用，请输入服务端工作目录根下已有的目录。",
  );
  await expect(chat.composer).toHaveText(denied);
  await expect(chat.message(denied)).toHaveCount(0);
});

test("删除从最近会话直接打开的项目会话后，新草稿保留原工作目录", async ({ page, isMobile }) => {
  test.setTimeout(60_000);
  const { workspace, agentSessions } = e2ePaths("chat");
  const directory = await realpath(await mkdtemp(join(workspace, "delete-keep-dir-")));
  const chat = chatPage(page, isMobile, directory);
  await page.goto("/");
  await chooseWorkspace(page, isMobile, directory);
  await chat.send(original);
  await chat.expectTurn(original, 1);
  // 刷新后草稿目录回到默认根，模拟安卓重新打开 App 后从最近会话进入项目会话。
  await page.reload();
  await chat.open(original);
  await activate(page.getByRole("button", { name: "删除会话", exact: true }), isMobile);
  await activate(page.getByRole("button", { name: "确认删除" }), isMobile);
  await expect(page.getByRole("heading", { name: "新会话", exact: true })).toBeVisible();
  if (isMobile) {
    await openRecent(page, isMobile);
    await expect(projectPicker(page, isMobile)).toHaveAccessibleName(`选择项目：${directory}`);
    await closeRecent(page, isMobile);
    await expect(page.getByRole("main").locator(":scope > header")).toContainText(
      basename(directory),
    );
  } else {
    await expect(projectPicker(page, isMobile)).toHaveAccessibleName(`选择项目：${directory}`);
  }
  const next = "继续在删除会话的原工作目录发送";
  await chat.send(next);
  await chat.expectTurn(next, 1);
  expect(
    (await readNativeJournals(agentSessions, [directory])).map(({ userTexts }) => userTexts),
  ).toEqual([[next]]);
});

test("根外 TUI 历史项目可在原目录新建并首发，手动输入同一路径仍被拒绝", async ({
  page,
  isMobile,
}) => {
  test.setTimeout(60_000);
  const { home, workspace, configRoot, agentSessions } = e2ePaths("chat");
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

  await page.goto("/");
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
  // 候选行还包含单独的「打开会话」操作；用该行的插入按钮定位标题和项目。
  const historyOption = page.locator('[data-trigger="#"]').getByRole("option").filter({
    has: page.getByRole("button", { name: `${tuiPrompt} ${basename(outside)}`, exact: true }),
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
    .poll(async () =>
      (await readNativeJournals(agentSessions, [outside])).map((entry) => entry.userTexts),
    )
    .toEqual(expect.arrayContaining([[tuiPrompt], [separate]]));

  // 网页会话已成为该项目最近条目（不再是原生日志会话）后，再次从项目新建仍须在原目录
  // 读取模型并首发；此前只认原生日志标识会误拒，模型选择器和发送都报工作目录不可用。
  // 这里验收同目录再次首发，不需要专用模型阶段；用共同模型支持的普通消息。
  const secondSeparate = "A second chat in the terminal project";
  await historical.newConversation();
  await openRecent(page, isMobile);
  await activate(page.getByRole("button", { name: `新建任务：${outside}`, exact: true }), isMobile);
  await expect(main.getByRole("heading", { name: "新会话", exact: true })).toBeVisible();
  await activate(main.getByRole("button", { name: "模型", exact: true }), isMobile);
  const models = page.getByRole("dialog", { name: "会话模型", exact: true });
  await expect(models).toBeVisible();
  await expect(models.getByText("无法读取模型，请检查连接和项目目录后重试。")).toHaveCount(0);
  await expect(models.getByRole("button", { name: /^(default|smol|slow|task)$/ })).toHaveCount(4);
  await activate(models.getByRole("button", { name: "关闭", exact: true }), isMobile);
  await historical.send(secondSeparate);
  await historical.expectTurn(secondSeparate, 1);
  await expect
    .poll(async () =>
      (await readNativeJournals(agentSessions, [outside])).map((entry) => entry.userTexts),
    )
    .toEqual(expect.arrayContaining([[tuiPrompt], [separate], [secondSeparate]]));
});

test("真实 OMP TUI 与 Web 轮流续写原日志，第二写者被拒绝后可手动重发", async ({
  page,
  request,
  isMobile,
}) => {
  test.setTimeout(90_000);
  const { home, workspace, configRoot, agentSessions } = e2ePaths("chat");
  const [webDirectory, tuiDirectory, { start: startTui }] = await Promise.all([
    mkdtemp(join(workspace, "web-first-")).then((path) => realpath(path)),
    mkdtemp(join(workspace, "tui-first-")).then((path) => realpath(path)),
    loadNativeTerminal(),
    page.goto("/"),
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
  await test.step("默认全网卡：回环与本机真实 IPv4 读到同一 API 和 TUI 历史", async () => {
    // 首张网卡可能是代理的基准测试网段（198.18.0.0/15），不能拿隧道地址冒充局域网。
    const addresses = Object.values(networkInterfaces())
      .flat()
      .filter((info) => info?.family === "IPv4" && !info.internal)
      .map((info) => info!.address)
      .filter((ip) => !/^198\.(18|19)\./.test(ip));
    const lan =
      addresses.find((ip) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip)) ??
      addresses[0];
    if (!lan) {
      test.info().annotations.push({
        type: "未验收真实 IPv4",
        description: "当前主机没有非回环 IPv4 地址，继续验证回环和原日志续写。",
      });
      return;
    }
    const { backend, web } = e2ePorts("chat");
    const lanOrigin = `http://${lan}:${web}`;
    const configsPath = "/api/v1/client/configs";
    const responses = await Promise.all(
      [
        `http://127.0.0.1:${backend}`,
        `http://${lan}:${backend}`,
        e2eWebOrigin("chat"),
        lanOrigin,
      ].map((origin) => request.get(`${origin}${configsPath}`, { timeout: 5_000 })),
    );
    for (const response of responses) expect(response.ok()).toBe(true);
    const [loopback, ...others] = await Promise.all(responses.map((response) => response.json()));
    expect(loopback).toMatchObject({ code: 0, data: { configs: expect.any(Object) } });
    for (const body of others) expect(body).toEqual(loopback);

    expect((await page.goto(`${lanOrigin}/`))?.ok()).toBe(true);
    await tui.open(tuiPrompt);
    await expect(tui.message(tuiReply)).toBeVisible();
  });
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

  await test.step("两个 AIReq 分区既不提供个人入口，也不能通过团队通道读个人日志", async () => {
    const lifetime = new AbortController();
    const clientId = randomUUID();
    try {
      const url = new URL("/ws/chat", e2eWebOrigin("chat"));
      url.protocol = "ws:";
      url.searchParams.set("clientId", clientId);
      const { agent } = await connectWebChatAgent(url.href, { signal: lifetime.signal });
      const hello = await agent.helloConversationV4();
      await agent.initializeConversationV4({
        kind: "clientHello", protocolVersion: hello.protocolVersion, clientId,
      });
      const session = (await agent.listRecentChatSessions())
        .flatMap(({ sessions }) => sessions)
        .find(({ workspacePath, title }) => workspacePath === tuiDirectory && title === tuiPrompt);
      expect(session).toBeDefined();
      const { sessionId, workspacePath, workspaceIdentity } = session!;
      const target = { sessionId, workspacePath, workspaceIdentity };
      const range = { ...target, limit: 10 };
      expect((await agent.conversationRowsRangeV4(range)).rows).toContainEqual(
        expect.objectContaining({ kind: "userInput", text: tuiPrompt }),
      );
      await Promise.all((["yellow", "red"] as const).map(async (zone) => {
        const origin = e2eWebOrigin(zone);
        for (const path of ["/chat", "/chat/", "/ws/chat"])
          expect((await request.get(`${origin}${path}`, { maxRedirects: 0 })).status()).toBe(404);

        const teamUrl = new URL("/ws", origin);
        teamUrl.protocol = "ws:";
        teamUrl.searchParams.set("clientId", clientId);
        teamUrl.searchParams.set("employeeId", "a00000001");
        const [business, discussion] = await Promise.all([
          connectWebChatAgent(teamUrl.href, { signal: lifetime.signal }),
          connectFreeDiscussion(teamUrl.href, { signal: lifetime.signal }),
        ]);
        for (const { agent: other } of [business, discussion]) {
          const handshake = await other.helloConversationV4();
          await other.initializeConversationV4({
            kind: "clientHello", protocolVersion: handshake.protocolVersion, clientId,
          });
          await expect(other.subscribeConversationV4(target)).rejects.toThrow();
          await expect(other.conversationRowsRangeV4(range)).rejects.toThrow();
        }
      }));
    } finally {
      lifetime.abort();
    }
  });
});
