import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, toNamespacedPath } from "node:path";
import { connectWebChatAgent } from "@zcode/client/agent";
import { loadOmpSdk } from "../../packages/server/src/production/load-sdk.ts";
import {
  activate,
  chooseWorkspace,
  closeRecent,
  newChatContext,
  openRecent,
  projectPicker,
  revealByTouch,
} from "./chat-browser.ts";
import { readNativeJournals, type NativeJournal } from "./chat-native-terminal.ts";
import { e2ePaths, e2eWebOrigin } from "./runtime.ts";

const alphaPrompts = ["Chat projects E2E Alpha 1", "Chat projects E2E Alpha 2"] as const;
const betaPrompts = ["Chat projects E2E Beta 1", "Chat projects E2E Beta 2"] as const;
const followUp = "Chat projects E2E Alpha 1 follow-up";
const prompts = [...alphaPrompts, ...betaPrompts, followUp];
const replyText = "VidaiMock E2E response.";

async function createProjectDirectories(device: string) {
  const { workspace, agentSessions: sessionsRoot } = e2ePaths("yellow");
  const projects = await mkdtemp(join(workspace, `projects-${device}-`));
  // OMP derives a -tmp- bucket from the cwd relative to the Windows temp root.
  // Use that to size the fixture; the test measures the real buckets enumerated from disk.
  const relativeParent = relative(await realpath(tmpdir()), projects).replace(/[/\\:]/g, "-");
  const prefixLength = join(sessionsRoot, `-tmp-${relativeParent}-`).length;
  expect(
    259 - prefixLength,
    "room for a distinct project name at the MAX_PATH boundary",
  ).toBeGreaterThanOrEqual("Beta".length);
  const paths = [
    join(projects, "Alpha".padEnd(260 - prefixLength, "a")),
    join(projects, "Beta".padEnd(259 - prefixLength, "b")),
  ] as const;
  await Promise.all(paths.map((path) => mkdir(toNamespacedPath(path))));
  const [alpha, beta] = await Promise.all([realpath(paths[0]), realpath(paths[1])]);
  return { alpha, beta, sessionsRoot };
}

test("Windows：跨项目恢复 259/260 字符原生桶中的会话并续写原会话", async ({
  page,
  isMobile,
}, testInfo) => {
  test.skip(process.platform !== "win32", "仅验证 Windows 原生会话路径边界");
  test.setTimeout(90_000);
  const [{ alpha, beta, sessionsRoot }] = await Promise.all([
    createProjectDirectories(testInfo.project.name),
    page.goto("/chat"),
  ]);
  const workspaces = [alpha, beta];

  const chat = page.getByRole("main");
  const newChat = chat.getByRole("heading", { name: "新会话", exact: true });
  const sidebar = page.getByRole("complementary", {
    name: "会话列表",
    exact: true,
    includeHidden: true,
  });
  const recent = sidebar.getByRole("navigation", {
    name: "最近会话",
    exact: true,
    includeHidden: true,
  });
  const picker = projectPicker(page, isMobile);
  const pickerDialog = page.getByRole("dialog", { name: "选择项目", exact: true });
  const composer = chat.getByRole("textbox", { name: "消息内容", exact: true });
  const modelPicker = chat.getByRole("button", { name: "模型", exact: true });
  const send = chat.getByRole("button", { name: "发送消息", exact: true });
  const stop = chat.getByRole("button", { name: "停止当前任务", exact: true });
  const timeline = chat.getByTestId("v4-timeline");
  const replies = timeline.getByText(replyText, { exact: true });
  const heading = (cwd: string) =>
    page.getByRole("heading", { level: 3, name: cwd, exact: true, includeHidden: true });
  const directoryHeading = (cwd: string) => recent.locator(heading(cwd));
  const directoryGroup = (cwd: string) => recent.locator("section").filter({ has: heading(cwd) });
  const directorySessions = (cwd: string) =>
    directoryGroup(cwd).getByRole("list").getByRole("button");
  const workspaceLabel = (cwd: string) =>
    chat.locator(":scope > header").getByText(cwd, { exact: true });

  async function sendMessage(text: string, replyCount: number) {
    await composer.fill(text);
    await activate(send, isMobile);
    await expect(
      timeline.locator("[data-v4-user-input-bubble]").getByText(text, { exact: true }),
    ).toBeVisible();
    await expect(replies).toHaveCount(replyCount, { timeout: 30_000 });
    await expect(stop).toBeHidden();
    await expect(modelPicker).toBeEnabled();
  }

  async function assertRecent(order: string[], alphaOrder: string[]) {
    await openRecent(page, isMobile);
    await expect(directoryHeading(alpha).or(directoryHeading(beta))).toHaveText(order);
    await expect(directorySessions(alpha).locator(".chat-session-title")).toHaveText(alphaOrder);
    await expect(directorySessions(beta).locator(".chat-session-title")).toHaveText([...betaPrompts]);
    await closeRecent(page, isMobile);
  }

  async function openSession(cwd: string, expected: [string, ...string[]]) {
    await openRecent(page, isMobile);
    const session = directoryGroup(cwd).getByRole("button", {
      name: expected[0],
      exact: true,
      includeHidden: true,
    });
    if (isMobile) await revealByTouch(recent, session);
    await activate(session, isMobile);
    if (isMobile) await expect(sidebar).toBeHidden();
    await expect(session).toHaveAttribute("aria-current", "true");
    await expect(workspaceLabel(cwd)).toBeVisible();
    for (const text of expected) {
      const message = timeline.getByText(text, { exact: true });
      await expect(message).toHaveCount(1);
      await expect(message).toBeVisible();
    }
    await expect(replies).toHaveCount(expected.length);
    for (const text of prompts) {
      if (!expected.includes(text))
        await expect(timeline.getByText(text, { exact: true })).toHaveCount(0);
    }
  }

  let previousWorkspace: string | undefined;
  for (const [cwd, texts] of [
    [alpha, alphaPrompts],
    [beta, betaPrompts],
  ] as const) {
    for (const text of texts) {
      await test.step(`首发：${text}`, async () => {
        await openRecent(page, isMobile);
        await activate(sidebar.getByRole("button", { name: "新建会话", exact: true }), isMobile);
        await expect(newChat).toBeVisible();
        if (isMobile) await expect(projectPicker(page, false)).toHaveCount(0);
        await openRecent(page, isMobile);
        if (previousWorkspace) {
          await expect(picker).toHaveAccessibleName(`选择项目：${previousWorkspace}`);
        }
        if (previousWorkspace !== cwd) {
          await activate(picker, isMobile);
          const otherDirectory = pickerDialog.getByRole("button", {
            name: "选择其他目录…",
            exact: true,
          });
          if (isMobile) await revealByTouch(pickerDialog, otherDirectory);
          await activate(otherDirectory, isMobile);
          await pickerDialog.getByRole("textbox", { name: "工作目录路径", exact: true }).fill(cwd);
          await activate(pickerDialog.getByRole("button", { name: "应用", exact: true }), isMobile);
          await expect(picker).toHaveAccessibleName(`选择项目：${cwd}`);
        }
        await closeRecent(page, isMobile);
        await expect(modelPicker).toContainText("zcode-chat");
        await sendMessage(text, 1);
        await expect(workspaceLabel(cwd)).toBeVisible();
        previousWorkspace = cwd;
      });
    }
  }

  const expectedFirstTurns = [
    ...alphaPrompts.map((text) => ({ cwd: alpha, userTexts: [text] })),
    ...betaPrompts.map((text) => ({ cwd: beta, userTexts: [text] })),
  ];
  const before = await test.step("从磁盘确认四个原生会话和真实桶路径", async () => {
    let journals: NativeJournal[] = [];
    await expect(async () => {
      journals = await readNativeJournals(sessionsRoot, workspaces);
      expect(journals.map(({ cwd, userTexts }) => ({ cwd, userTexts }))).toEqual(
        expectedFirstTurns,
      );
    }).toPass({ timeout: 10_000 });
    expect(new Set(journals.map(({ id }) => id)).size).toBe(4);
    for (const { file, cwd } of journals) {
      const bucket = dirname(file);
      expect(isAbsolute(bucket), bucket).toBe(true);
      expect(bucket.length, bucket).toBe(cwd === alpha ? 260 : 259);
    }
    return journals;
  });

  await test.step("核对分组排序并按 Beta → Alpha → Beta 恢复会话", async () => {
    await assertRecent([alpha, beta], [...alphaPrompts]);
    await openSession(beta, [betaPrompts[1]]);
    await openSession(alpha, [alphaPrompts[0]]);
    await openSession(beta, [betaPrompts[0]]);
  });

  await test.step("续写旧 Alpha，仍使用原生会话 ID 和原日志文件", async () => {
    await openSession(alpha, [alphaPrompts[0]]);
    await sendMessage(followUp, 2);
    await expect(workspaceLabel(alpha)).toBeVisible();
    const after = before.map((journal) =>
      journal.userTexts[0] === alphaPrompts[0]
        ? { ...journal, userTexts: [...journal.userTexts, followUp] }
        : journal,
    );
    await expect(async () => {
      expect(await readNativeJournals(sessionsRoot, workspaces)).toEqual(after);
    }).toPass({ timeout: 10_000 });
  });

  await test.step("刷新后核对活动排序和独立历史", async () => {
    await page.reload();
    await expect(newChat).toBeVisible();
    await assertRecent([beta, alpha], [...alphaPrompts].reverse());
    await openSession(alpha, [alphaPrompts[0], followUp]);
    await openSession(alpha, [alphaPrompts[1]]);
    await openSession(beta, [betaPrompts[1]]);
  });
});

test("最近会话按活动只展示十个项目及每项目四条会话，较新的空草稿不占名额", async ({
  page,
  browser,
  isMobile,
}, testInfo) => {
  test.setTimeout(90_000);
  const { workspace, agentSessions, configRoot } = e2ePaths("yellow");
  const root = await realpath(await mkdtemp(join(workspace, "recent-cap-")));
  const paths = Array.from({ length: 11 }, (_, index) => join(root, `project-${index}`));
  const empty = join(root, "empty");
  await Promise.all([...paths, empty].map((path) => mkdir(path)));
  const primary = paths[0]!;
  // 根因：`#` 查询解析不接受空白；仅给最旧种子追加无空格唯一标记，历史定位仍用完整标题。
  const oldestMarker = `ChatCap${randomUUID().replaceAll("-", "")}`;
  const primaryPrompts = Array.from({ length: 6 }, (_, index) =>
    index === 0 ? `Chat cap primary ${index + 1} ${oldestMarker}` : `Chat cap primary ${index + 1}`,
  );
  const savedConfig = process.env.OMP_CONFIG_ROOT;
  process.env.OMP_CONFIG_ROOT = configRoot;
  try {
    const sdk = await loadOmpSdk();
    expect(resolve(sdk.getSessionsDir())).toBe(agentSessions);
    async function save(cwd: string, prompt?: string) {
      const { session } = await sdk.createAgentSession({
        cwd,
        disableExtensionDiscovery: true,
        enableMCP: false,
        enableLsp: false,
      });
      try {
        if (prompt) await session.prompt(prompt, { throwOnDrop: true });
        else await session.sessionManager.ensureOnDisk();
        await session.sessionManager.flush();
      } finally {
        await session.dispose();
      }
    }
    // 最近列表按真实活动时间排序；并行写入有消息的夹具会破坏预期顺序。
    for (let index = 1; index < paths.length; index++) {
      await save(paths[index]!, `Chat cap other project ${index}`);
    }
    for (const prompt of primaryPrompts) await save(primary, prompt);
    // Persist genuine empty native files newer than the populated candidates at both levels.
    await save(primary);
    await save(empty);
  } finally {
    if (savedConfig === undefined) delete process.env.OMP_CONFIG_ROOT;
    else process.env.OMP_CONFIG_ROOT = savedConfig;
  }
  const [originals] = await Promise.all([
    readNativeJournals(agentSessions, [primary, empty]),
    page.goto("/chat"),
  ]);
  expect(
    originals
      .filter(({ userTexts }) => userTexts.length === 0)
      .map(({ cwd }) => cwd)
      .sort(),
  ).toEqual([primary, empty].sort());

  const recent = page.getByRole("navigation", { name: "最近会话", exact: true });
  const projects = recent.getByRole("heading", { level: 3 });
  const sessions = recent
    .locator("section")
    .filter({
      has: page.getByRole("heading", { level: 3, name: primary, exact: true }),
    })
    .getByRole("list")
    .getByRole("button");
  const projectOrder = [...paths.slice(2), primary];
  const sessionOrder = primaryPrompts.slice(2);
  const chat = page.getByRole("main");
  const composer = chat.getByRole("textbox", { name: "消息内容", exact: true });
  const savedDraft = "Chat cap unsent task draft";
  await chooseWorkspace(page, isMobile, empty);
  await expect(composer).toBeEmpty();
  await composer.fill(savedDraft);
  await openRecent(page, isMobile);
  await expect(projects).toHaveText(projectOrder);
  await expect(sessions.locator(".chat-session-title")).toHaveText(sessionOrder);
  await expect(sessions.last()).toBeInViewport({ ratio: 1 });
  await expect(projects.first()).not.toBeInViewport();
  await testInfo.attach("最新项目和会话在底部", {
    body: await recent.screenshot({ scale: "css" }),
    contentType: "image/png",
  });

  // 只推进观察端时钟，续写端仍使用真实时间。
  await using observerContext = await newChatContext(browser, testInfo);
  const observer = await observerContext.newPage();
  const filter = observer.getByRole("button", { name: "近 2 小时", exact: true });
  const filtered = observer.getByRole("navigation", { name: "最近会话", exact: true });
  const filteredProjects = filtered.getByRole("heading", { level: 3 });
  const filteredSessions = filtered.getByRole("list").getByRole("button");
  await test.step("近 2 小时含边界，过期后隐藏空项目，不影响草稿和目录", async () => {
    const lifetime = new AbortController();
    let latest: number;
    try {
      const url = new URL("/ws/chat", e2eWebOrigin("yellow"));
      url.protocol = "ws:";
      const clientId = randomUUID();
      url.searchParams.set("clientId", clientId);
      const { agent } = await connectWebChatAgent(url.href, { signal: lifetime.signal });
      const { protocolVersion } = await agent.helloConversationV4();
      await agent.initializeConversationV4({ kind: "clientHello", protocolVersion, clientId });
      const [group] = await agent.listRecentChatSessions();
      expect(group!.sessions[0].title).toBe(sessionOrder.at(-1));
      latest = group!.sessions[0].lastActivityAt;
    } finally {
      lifetime.abort();
    }
    await observer.clock.install();
    await observer.goto("/chat");
    await chooseWorkspace(observer, isMobile, empty);
    const editor = observer.getByRole("textbox", { name: "消息内容", exact: true });
    await editor.fill(savedDraft);
    await openRecent(observer, isMobile);
    await expect(filteredProjects).toHaveText(projectOrder);
    await expect(filter).toHaveAttribute("aria-pressed", "false");
    await filter.focus();
    await observer.clock.pauseAt(new Date(latest + 2 * 60 * 60 * 1000));
    await observer.keyboard.press("Space");
    await expect(filter).toHaveAttribute("aria-pressed", "true");
    await expect(filteredProjects).toHaveText([primary]);
    await expect(filteredSessions).toHaveAccessibleName(sessionOrder.at(-1)!);
    await expect(filteredSessions).toBeInViewport({ ratio: 1 });
    await observer.clock.fastForward(1);
    await observer.clock.resume();
    await expect(filtered.getByText("近 2 小时没有更新的会话")).toBeVisible();
    await expect(filteredProjects).toHaveCount(0);
    await activate(filter, isMobile, 48);
    await expect(filteredProjects).toHaveText(projectOrder);
    await activate(filter, isMobile, 48);
    await closeRecent(observer, isMobile);
    await expect(editor).toHaveText(savedDraft);
    await openRecent(observer, isMobile);
    await expect(projectPicker(observer, isMobile)).toHaveAccessibleName(`选择项目：${empty}`);
    await expect(filter).toHaveAttribute("aria-pressed", "true");
  });

  // 续写后移到本组最后，未被截取的更早历史仍不占用名额。
  const resumed = sessionOrder[0]!;
  const afterResume = [...sessionOrder.slice(1), resumed];
  const oldestSession = sessions.and(recent.getByRole("button", { name: resumed, exact: true }));
  if (isMobile) await revealByTouch(recent, oldestSession);
  await activate(oldestSession, isMobile);
  const timeline = chat.getByTestId("v4-timeline");
  await expect(timeline.getByText(resumed, { exact: true })).toBeVisible();
  await expect(timeline.getByText(replyText, { exact: true })).toBeVisible();
  await chat
    .getByRole("textbox", { name: "消息内容", exact: true })
    .fill("Chat cap resumed oldest visible");
  await activate(chat.getByRole("button", { name: "发送消息", exact: true }), isMobile);
  await expect(timeline.getByText(replyText, { exact: true })).toHaveCount(2);
  await expect(chat.getByRole("button", { name: "停止当前任务", exact: true })).toBeHidden();
  await openRecent(page, isMobile);
  await expect(projects).toHaveText(projectOrder);
  await expect(sessions.locator(".chat-session-title")).toHaveText(afterResume);

  const unfiltered =
    await test.step("旧会话更新后重新出现，刷新和重开保留筛选选择而非旧结果", async () => {
      await expect(filteredProjects).toHaveText([primary]);
      await expect(filteredSessions).toHaveCount(1);
      await expect(filteredSessions).toHaveAccessibleName(resumed);
      await expect(filteredSessions).toHaveAccessibleDescription(/^未阅读(?: |$)/);
      await observer.reload();
      await openRecent(observer, isMobile);
      await expect(filter).toHaveAttribute("aria-pressed", "true");
      await expect(filteredSessions).toHaveAccessibleName(resumed);
      await expect(filteredSessions).not.toHaveAccessibleDescription(/^未阅读/);
      await observer.close();

      await observerContext.clock.fastForward(2 * 60 * 60 * 1000);
      const reopened = await observerContext.newPage();
      await reopened.goto("/chat");
      await openRecent(reopened, isMobile);
      const restored = reopened.getByRole("button", { name: "近 2 小时", exact: true });
      await expect(restored).toHaveAttribute("aria-pressed", "true");
      await expect(reopened.getByText("近 2 小时没有更新的会话")).toBeVisible();
      await activate(restored, isMobile, 48);
      await reopened.close();

      const unfiltered = await observerContext.newPage();
      await unfiltered.goto("/chat");
      await openRecent(unfiltered, isMobile);
      await expect(
        unfiltered.getByRole("button", { name: "近 2 小时", exact: true }),
      ).toHaveAttribute("aria-pressed", "false");
      const allProjects = unfiltered.getByRole("navigation", { name: "最近会话" });
      await expect(allProjects.getByRole("heading", { level: 3 })).toHaveText(projectOrder);
      return unfiltered;
    });

  // A real continuation must also re-rank projects, independently of creation time.
  const promotedProject = projectOrder[0]!;
  const history = unfiltered.getByRole("navigation", { name: "最近会话" });
  const earlier = history.getByRole("button", { name: "Chat cap other project 3", exact: true });
  const oldest = history.getByRole("button", { name: "Chat cap other project 2", exact: true });
  if (isMobile) await revealByTouch(history, oldest);
  else await oldest.scrollIntoViewIfNeeded();
  await expect(earlier).toBeInViewport({ ratio: 1 });
  const oldestProjectSession = recent.getByRole("button", {
    name: "Chat cap other project 2",
    exact: true,
  });
  if (isMobile) await revealByTouch(recent, oldestProjectSession);
  await activate(oldestProjectSession, isMobile);
  await expect(timeline.getByText("Chat cap other project 2", { exact: true })).toBeVisible();
  await chat
    .getByRole("textbox", { name: "消息内容", exact: true })
    .fill("Chat cap promote oldest project");
  await activate(chat.getByRole("button", { name: "发送消息", exact: true }), isMobile);
  await expect(timeline.getByText(replyText, { exact: true })).toHaveCount(2);
  await expect(chat.getByRole("button", { name: "停止当前任务", exact: true })).toBeHidden();
  await openRecent(page, isMobile);
  await expect(projects).toHaveText([...projectOrder.slice(1), promotedProject]);
  await expect(oldest).toHaveAccessibleDescription(/^未阅读(?: |$)/);
  await expect(history.getByRole("heading", { level: 3 }).last()).toHaveText(promotedProject);
  await expect(earlier).toBeInViewport();
  await expect(oldest).not.toBeInViewport();
  if (isMobile) {
    await closeRecent(unfiltered, true);
    await openRecent(unfiltered, true);
    await expect(oldest).toBeInViewport({ ratio: 1 });
  }
  await unfiltered.close();
  await expect(sessions.locator(".chat-session-title")).toHaveText(afterResume);

  await activate(page.getByRole("button", { name: "新建会话", exact: true }), isMobile);
  if (isMobile) await expect(recent).toBeHidden();
  await expect(composer).toHaveText(savedDraft);
  await openRecent(page, isMobile);
  await expect(projectPicker(page, isMobile)).toHaveAccessibleName(`选择项目：${empty}`);

  const newTask = recent.getByRole("button", { name: `新建任务：${primary}`, exact: true });
  if (isMobile) await revealByTouch(recent, newTask);
  await activate(newTask, isMobile, 48);
  if (isMobile) await expect(recent).toBeHidden();
  await expect(chat.getByRole("heading", { name: "新会话", exact: true })).toBeVisible();
  await expect(composer).toHaveText(savedDraft);
  await openRecent(page, isMobile);
  await expect(projectPicker(page, isMobile)).toHaveAccessibleName(`选择项目：${primary}`);
  await expect(sessions.locator(".chat-session-title")).toHaveText(afterResume);
  await closeRecent(page, isMobile);

  const firstTaskMessage = "Chat cap primary 7";
  await composer.fill(firstTaskMessage);
  await activate(chat.getByRole("button", { name: "发送消息", exact: true }), isMobile);
  await expect(timeline.getByText(replyText, { exact: true })).toBeVisible();
  await openRecent(page, isMobile);
  await expect(sessions.locator(".chat-session-title")).toHaveText([
    ...afterResume.slice(1),
    firstTaskMessage,
  ]);

  await test.step("不在最近 10×4 的旧 # 候选可显式打开并看到原日志正文", async () => {
    expect(sessionOrder).not.toContain(primaryPrompts[0]);
    // 移动端侧栏打开时主区被隐藏，先关闭再操作提及输入框。
    await closeRecent(page, isMobile);
    await composer.fill("");
    // 裸 # 的第七项在手机可视区外；无空格唯一标记让旧候选成为唯一高亮项。
    await page.keyboard.insertText(`#${oldestMarker}`);
    const panel = chat.locator('[data-trigger="#"]');
    const oldOption = panel.getByRole("option").filter({ hasText: primaryPrompts[0] });
    // 候选项来自真实 project.readTree 全量提及列表，而不是最近 10×4。
    await expect(oldOption).toBeVisible();
    if (isMobile) {
      await activate(oldOption.getByRole("button", { name: /打开会话/ }), isMobile);
    } else {
      // 桌面走显式键盘动作；Enter/Tab 只插入的既有行为已有真实覆盖，不在此重复。
      await page.keyboard.press("Alt+Enter");
    }
    await expect(chat.locator(":scope > header").getByText(primary, { exact: true })).toBeVisible();
    const timeline = chat.getByTestId("v4-timeline");
    await expect(timeline.getByText(primaryPrompts[0], { exact: true })).toBeVisible();
  });
});

test("两个项目并发首发时可读取原生 Skill 目录，回复、子代理和重开历史独立", async ({
  page,
  browser,
  isMobile,
}, testInfo) => {
  test.setTimeout(90_000);
  const { workspace, agentSessions } = e2ePaths("yellow");
  const root = await realpath(await mkdtemp(join(workspace, "parallel-projects-")));
  const alpha = {
    cwd: join(root, "alpha"),
    first: "E2E delegate to child.",
    reply: "VidaiMock E2E agent finished.",
    child: "VidaiMock E2E child finished.",
    childCount: 2,
    skill: "registry-alpha-scope",
    output: ["child-second-agent-output.txt", "E2E_SECOND_CHILD_WROTE\n"] as const,
  };
  const beta = {
    cwd: join(root, "beta"),
    first: "E2E delegate to another child.",
    reply: "VidaiMock E2E next agent turn finished.",
    child: "VidaiMock E2E next child finished.",
    childCount: 1,
    skill: "chat-command-proof",
    output: ["child-next-agent-output.txt", "E2E_NEXT_CHILD_WROTE\n"] as const,
  };
  const skillInput = `/skill:${beta.skill} later-activation`;
  const skillReply = "Chat Skill later activation verified.";
  await Promise.all(
    [alpha, beta].map(async (project) => {
      const skillDir = join(project.cwd, ".omp", "skills", project.skill);
      await mkdir(skillDir, { recursive: true });
      await Promise.all([
        ...[
          "parent-tool.txt",
          "child-tool.txt",
          ...(project === alpha ? ["child-second-tool.txt"] : []),
        ].map((file) => copyFile(join(workspace, file), join(project.cwd, file))),
        writeFile(
          join(skillDir, "SKILL.md"),
          `---\nname: ${project.skill}\ndescription: Native command for this project only.\n---\n` +
            (project === beta
              ? "ZCODE_CHAT_E2E_ACTIVATED_SKILL_BODY\n"
              : "Use only in the Alpha project.\n"),
        ),
      ]);
    }),
  );

  function pane(tab: Page) {
    const main = tab.getByRole("main");
    const messages = main
      .getByTestId("v4-timeline")
      .locator('[data-v4-timeline-message-layer="true"]');
    const agents = main.getByRole("group", { name: "代理对话", exact: true });
    return {
      tab,
      main,
      messages,
      agents,
      composer: main.getByRole("textbox", { name: "消息内容", exact: true }),
      send: main.getByRole("button", { name: "发送消息", exact: true }),
      stop: main.getByRole("button", { name: "停止当前任务", exact: true }),
      line: (text: string) => messages.getByText(text, { exact: true }),
    };
  }

  const independent = await newChatContext(browser, testInfo);
  try {
    const a = pane(page);
    const b = pane(await independent.newPage());
    const cases = [
      [a, alpha],
      [b, beta],
    ] as const;
    await Promise.all(
      cases.map(async ([view, project]) => {
        await view.tab.goto("/chat");
        await chooseWorkspace(view.tab, isMobile, project.cwd);
        await expect(view.main.getByRole("button", { name: "模型", exact: true })).toContainText(
          "zcode-chat",
        );
        await view.composer.fill(project.first);
        await expect(view.send).toBeEnabled();
      }),
    );
    await Promise.all([activate(a.send, isMobile), activate(b.send, isMobile)]);

    // Admission changes the catalogue scope from draft to the new session. A matching
    // option while the Task is live requires the real post-admission native catalogue.
    await expect(a.stop).toBeEnabled();
    await a.composer.pressSequentially("/skill:registry-alpha");
    await expect(
      a.tab.getByRole("option", { name: /^\/skill:registry-alpha-scope(?:\s|$)/ }),
    ).toBeVisible();
    // 查询词是可发送草稿；清空后恢复停止按钮，确认目录读取未中断原回合。
    await expect(a.send).toBeEnabled();
    await a.composer.press("Escape");
    await a.composer.press("ControlOrMeta+a");
    await a.composer.press("Backspace");
    await expect(a.composer).toBeEmpty();
    await expect(a.stop).toBeEnabled();

    await Promise.all(
      cases.map(async ([view, project]) => {
        await expect(view.line(project.reply)).toBeVisible({ timeout: 40_000 });
        await expect(view.stop).toBeHidden();
      }),
    );
    const workspaces = [alpha.cwd, beta.cwd];
    let journals: NativeJournal[] = [];
    await expect(async () => {
      journals = await readNativeJournals(agentSessions, workspaces);
      expect(journals.map(({ cwd, userTexts }) => ({ cwd, userTexts }))).toEqual([
        { cwd: beta.cwd, userTexts: [beta.first] },
        { cwd: alpha.cwd, userTexts: [alpha.first] },
      ]);
    }).toPass({ timeout: 10_000 });
    const [originalBeta, originalAlpha] = journals as [NativeJournal, NativeJournal];
    expect(originalBeta.id).not.toBe(originalAlpha.id);
    expect(originalBeta.file).not.toBe(originalAlpha.file);
    for (const [project, other] of [
      [alpha, beta],
      [beta, alpha],
    ] as const) {
      expect(await readFile(join(project.cwd, project.output[0]), "utf8")).toBe(project.output[1]);
      await expect(readFile(join(other.cwd, project.output[0]), "utf8")).rejects.toMatchObject({
        code: "ENOENT",
      });
    }

    await b.composer.pressSequentially("/skill:chat-command");
    const option = b.tab.getByRole("option", { name: /^\/skill:chat-command-proof(?:\s|$)/ });
    await expect(option).toBeVisible();
    if (isMobile) await activate(option, isMobile);
    else await b.composer.press("Enter");
    await expect(b.composer).toHaveText(`/skill:${beta.skill}`);
    await b.composer.fill(skillInput);
    await activate(b.send, isMobile);
    await expect(b.line(skillReply)).toBeVisible({ timeout: 30_000 });
    await expect(b.stop).toBeHidden();
    await expect(a.line(skillReply)).toHaveCount(0);

    async function reopen(
      view: ReturnType<typeof pane>,
      project: typeof alpha | typeof beta,
      other: typeof alpha | typeof beta,
    ) {
      await openRecent(view.tab, isMobile);
      const recent = view.tab.getByRole("navigation", { name: "最近会话", exact: true });
      const item = recent
        .locator("section")
        .filter({
          has: view.tab.getByRole("heading", { level: 3, name: project.cwd, exact: true }),
        })
        .getByRole("list")
        .getByRole("button");
      await expect(item).toHaveCount(1);
      if (isMobile) await revealByTouch(recent, item);
      await activate(item, isMobile);
      await expect(
        view.main.locator(":scope > header").getByText(project.cwd, { exact: true }),
      ).toBeVisible();
      await expect(view.line(project.first)).toBeVisible();
      await expect(view.line(project.reply)).toBeVisible();
      await expect(view.line(other.first)).toHaveCount(0);
      await expect(view.line(other.reply)).toHaveCount(0);
      await expect(view.line(skillReply)).toHaveCount(project === beta ? 1 : 0);
      const toggle = view.agents.locator('button[aria-haspopup="dialog"]');
      const collapsed = await toggle.isVisible();
      if (collapsed) await activate(toggle, isMobile);
      const container = collapsed
        ? view.tab.getByRole("dialog", { name: "代理对话" })
        : view.agents;
      const children = container.getByRole("button", { name: /^task(?: \d+)? · 已执行 ·/ });
      await expect(children).toHaveCount(project.childCount);
      await activate(children.first(), isMobile);
      await expect(view.line(project.child)).toBeVisible();
      await expect(view.line(other.child)).toHaveCount(0);
      await expect(view.line(project.reply)).toHaveCount(0);
    }

    await Promise.all([page.reload(), b.tab.reload()]);
    await Promise.all([reopen(a, beta, alpha), reopen(b, alpha, beta)]);

    async function readSkillPrompts(file: string) {
      const journal = await readFile(toNamespacedPath(file), "utf8");
      return journal
        .trimEnd()
        .split("\n")
        .flatMap((line) => {
          const entry = JSON.parse(line) as {
            type: string;
            customType?: string;
            attribution?: string;
            details?: { prompt?: string };
          };
          return entry.type === "custom_message" && entry.customType === "skill-prompt"
            ? [{ attribution: entry.attribution, prompt: entry.details?.prompt }]
            : [];
        });
    }

    await expect(async () => {
      const current = await readNativeJournals(agentSessions, workspaces);
      expect(current).toHaveLength(2);
      expect(current.find(({ cwd }) => cwd === alpha.cwd)).toEqual(originalAlpha);
      expect(current.find(({ cwd }) => cwd === beta.cwd)).toEqual(originalBeta);
      expect(await readSkillPrompts(originalAlpha.file)).toEqual([]);
      expect(await readSkillPrompts(originalBeta.file)).toEqual([
        { attribution: "user", prompt: skillInput },
      ]);
    }).toPass({ timeout: 10_000 });
  } finally {
    await independent.close();
  }
});
