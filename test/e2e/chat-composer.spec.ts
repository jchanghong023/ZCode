import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { BufferReader, deserialize, ProtocolMessageType, VSBuffer } from "@zcode/rpc";
import {
  activate,
  activateProjectOption,
  closeRecent,
  expectTouchTarget,
  newChatContext,
  openRecent,
  projectPicker,
  revealByTouch,
} from "./chat-browser.ts";
import { e2ePaths } from "./runtime.ts";

const seedPrompt = "Chat E2E restore anonymous conversation 01";
const modelReply = "VidaiMock E2E response.";
const projectName = /^选择项目(?:：|$)/;

function chatControls(page: Page) {
  const main = page.getByRole("main", { includeHidden: true });
  const sidebar = page.getByRole("complementary", { name: "会话列表", exact: true });
  return {
    main,
    sidebar,
    composer: main.getByRole("textbox", { name: "消息内容", exact: true }),
    send: main.getByRole("button", { name: "发送消息", exact: true }),
    timeline: main.getByTestId("v4-timeline"),
    recent: sidebar.getByRole("navigation", { name: "最近会话", exact: true }),
    newChat: sidebar.getByRole("button", { name: "新建会话", exact: true }),
    dialog: page.getByRole("dialog", { name: "选择项目", exact: true }),
  };
}

type ChatControls = ReturnType<typeof chatControls>;
type SendKind = "createSession" | "sendText";

function observeSends(page: Page) {
  const sends: SendKind[] = [];
  // Observe the real outgoing /ws/chat frames; never route, replace, or delay them.
  page.on("websocket", (socket) => {
    if (new URL(socket.url()).pathname !== "/ws/chat") return;
    socket.on("framesent", ({ payload }) => {
      // SocketProtocol writes one complete regular frame per WebSocket send.
      const headerLength = 13;
      if (
        typeof payload === "string" ||
        payload.length < headerLength ||
        payload[0] !== ProtocolMessageType.Regular ||
        payload.readUInt32BE(9) !== payload.length - headerLength
      )
        return;
      const reader = new BufferReader(VSBuffer.wrap(payload.subarray(headerLength)));
      const header = deserialize(reader);
      if (header?.[3] !== "sendConversationCommandV4") return;
      const type = deserialize(reader)?.[0]?.envelope?.type;
      if (type === "createSession" || type === "sendText") sends.push(type);
    });
  });
  return sends;
}

async function createProject(skill?: string) {
  const project = await mkdtemp(join(e2ePaths("yellow").workspace, "composer-"));
  if (skill) {
    const directory = join(project, ".omp", "skills", skill);
    await mkdir(directory, { recursive: true });
    await writeFile(
      join(directory, "SKILL.md"),
      `---\nname: ${skill}\ndescription: Composer scope fixture for ${skill}.\n---\nUse this skill only in its fixture project.\n`,
    );
  }
  return project;
}

async function applyProject(page: Page, chat: ChatControls, isMobile: boolean, project: string) {
  await openRecent(page, isMobile);
  const picker = projectPicker(page, isMobile);
  await expect(picker).toBeInViewport({ ratio: 1 });
  await activate(picker, isMobile);
  const other = chat.dialog.getByRole("button", { name: "选择其他目录…", exact: true });
  await activateProjectOption(chat.dialog, other, isMobile);
  const pathField = chat.dialog.getByRole("textbox", { name: "工作目录路径", exact: true });
  await pathField.fill(project);
  if (isMobile)
    await activate(chat.dialog.getByRole("button", { name: "应用", exact: true }), true);
  else await pathField.press("Enter");
  await expect(chat.dialog).toBeHidden();
  await expect(picker).toHaveAccessibleName(`选择项目：${project}`);
  await closeRecent(page, isMobile);
}

async function startDraft(page: Page, chat: ChatControls, isMobile: boolean) {
  await openRecent(page, isMobile);
  await activate(chat.newChat, isMobile);
  await expect(chat.main.getByRole("heading", { name: "新会话", exact: true })).toBeVisible();
}

function timelineTurn(chat: ChatControls, prompt: string) {
  return chat.timeline.locator("[data-v4-turn-unit]").filter({ hasText: prompt });
}

function turnReply(chat: ChatControls, prompt: string) {
  return timelineTurn(chat, prompt).getByText(modelReply, { exact: true });
}

async function sendTurn(chat: ChatControls, prompt: string, isMobile: boolean) {
  const model = chat.main.getByRole("button", { name: "模型", exact: true });
  await expect(model).toContainText("zcode-chat");
  await chat.composer.fill(prompt);
  await activate(chat.send, isMobile);
  await expect(turnReply(chat, prompt)).toBeVisible({ timeout: 30_000 });
  await expect(chat.main.getByRole("button", { name: "停止当前任务", exact: true })).toBeHidden();
  await expect(model).toBeEnabled();
}

async function openRecentSession(
  page: Page,
  chat: ChatControls,
  isMobile: boolean,
  workspace: string,
  title: string,
) {
  const workspaceHeading = page.getByRole("heading", {
    name: new RegExp(`${basename(workspace)}$`),
  });
  const item = chat.recent
    .locator("section")
    .filter({ has: workspaceHeading })
    .getByRole("button", { name: title, exact: true });
  if (isMobile) {
    await revealByTouch(chat.recent, item);
    await activate(item, true);
  } else {
    await expect(item).toBeInViewport({ ratio: 1, timeout: 5_000 });
    await item.click({ timeout: 5_000 });
  }
  if (isMobile) await expect(chat.sidebar).toBeHidden();
  else await expect(item).toHaveAttribute("aria-current", "true");
  // The native header can shorten its title; the saved turn identifies the conversation.
  await expect(chat.main.getByRole("heading", { level: 1 })).toBeVisible();
  const turn = timelineTurn(chat, title);
  await expect(turn.getByText(title, { exact: true })).toBeVisible();
  await expect(turn.getByText(modelReply, { exact: true })).toBeVisible();
}

for (const width of [320, 390]) {
  test.describe(`目录切换边界 ${width === 320 ? "紧凑" : "标准"}`, () => {
    test("应用目录、返回草稿及切换历史均不发送", async ({ page, isMobile }) => {
      test.setTimeout(60_000);
      const [seedWorkspace, project] = await Promise.all([createProject(), createProject()]);
      const title = `${seedPrompt} composer ${width}px`;
      const draft = `Unsent composer draft for ${width}px`;
      const sends = observeSends(page);
      const chat = chatControls(page);
      const viewport = page.viewportSize()!;
      const boundaryWidth = isMobile ? width : width === 320 ? 1100 : viewport.width;
      if (boundaryWidth !== viewport.width) {
        await page.setViewportSize({ ...viewport, width: boundaryWidth });
      }
      await page.goto("/chat");
      await applyProject(page, chat, isMobile, seedWorkspace);
      await sendTurn(chat, title, isMobile);
      // The legitimate seed is a positive control for the wire observer.
      await expect.poll(() => sends.slice()).toEqual(["createSession"]);

      await startDraft(page, chat, isMobile);
      const mainPicker = chat.main.getByRole("button", { name: projectName, includeHidden: true });
      const sidebarPicker = chat.sidebar.getByRole("button", { name: projectName });
      if (isMobile) {
        await expect(mainPicker).toHaveCount(0);
        await expect(sidebarPicker).toBeHidden();
      } else {
        await expect(mainPicker).toBeInViewport({ ratio: 1 });
        await expect(sidebarPicker).toHaveCount(0);
      }
      await activate(chat.composer, isMobile);
      await expect(chat.composer).toBeFocused();
      await chat.composer.fill(draft);
      await expect(chat.send).toBeEnabled();

      await applyProject(page, chat, isMobile, project);
      await expect(chat.composer).toHaveText(draft);
      await expect(chat.send).toBeEnabled();
      expect(sends).toEqual(["createSession"]);

      await openRecent(page, isMobile);
      if (isMobile) await expect(mainPicker).toHaveCount(0);
      await expect(projectPicker(page, isMobile)).toHaveAccessibleName(`选择项目：${project}`);
      await openRecentSession(page, chat, isMobile, seedWorkspace, title);
      await expect(chat.composer).toHaveText("");
      await expect(chat.timeline.locator("[data-v4-turn-unit]").getByText(draft)).toHaveCount(0);

      await startDraft(page, chat, isMobile);
      await expect(chat.composer).toHaveText(draft);
      await openRecent(page, isMobile);
      await expect(projectPicker(page, isMobile)).toHaveAccessibleName(`选择项目：${project}`);
      expect(sends).toEqual(["createSession"]);
    });
  });
}

test("上下方向键浏览已发送的输入历史，刷新后仍可回填且不自动发送", async ({ page, isMobile }) => {
  test.setTimeout(60_000);
  const workspace = await createProject();
  const chat = chatControls(page);
  const sends = observeSends(page);
  const first = "First recalled prompt";
  const second = "Second recalled prompt";
  await page.goto("/chat");
  await applyProject(page, chat, isMobile, workspace);
  await sendTurn(chat, first, isMobile);
  await sendTurn(chat, second, isMobile);
  await expect(chat.composer).toHaveText("");

  for (const [key, text] of [
    ["ArrowUp", second],
    ["ArrowUp", first],
    ["ArrowDown", second],
    ["ArrowDown", ""],
  ] as const) {
    await chat.composer.press(key);
    await expect(chat.composer).toHaveText(text);
    if (text) await expect(chat.send).toBeEnabled();
  }

  await chat.composer.fill("Unsent draft");
  await chat.composer.press("ArrowUp");
  await expect(chat.composer).toHaveText("Unsent draft");
  await startDraft(page, chat, isMobile);
  await chat.composer.press("ArrowUp");
  await expect(chat.composer).toHaveText("");

  await page.reload();
  await openRecent(page, isMobile);
  await openRecentSession(page, chat, isMobile, workspace, first);
  await expect(chat.composer).toHaveText("");
  await chat.composer.press("ArrowDown");
  await expect(chat.composer).toHaveText(second);
  expect(sends).toEqual(["createSession", "sendText"]);
});

test("滚动实际历史时，输入框和发送按钮仍完整位于视口内", async ({ page, isMobile }) => {
  test.setTimeout(60_000);
  const workspace = await createProject();
  const chat = chatControls(page);
  await page.goto("/chat");
  await page.setViewportSize({ ...page.viewportSize()!, height: 640 });
  await applyProject(page, chat, isMobile, workspace);
  const turns = Array.from(
    { length: 5 },
    (_, index) =>
      `${seedPrompt} viewport turn ${index + 1}. ${"Review this saved conversation history for the scrolling test. ".repeat(3).trim()}`,
  );
  for (const prompt of turns) await sendTurn(chat, prompt, isMobile);

  const oldest = chat.timeline.getByText(turns[0]!, { exact: true });
  const latest = turnReply(chat, turns.at(-1)!);
  await expect(latest).toBeInViewport();
  await expect(oldest).not.toBeInViewport();
  const historyScroll = () => chat.timeline.evaluate((element) => element.scrollTop);
  const bottom = await historyScroll();
  if (isMobile) {
    for (let gesture = 0, offset = bottom; gesture < turns.length && offset > 1; gesture++) {
      await scrollHistoryUp(page, chat.timeline, true, offset, 420);
      offset = await historyScroll();
    }
  } else {
    await chat.timeline.hover();
    await page.mouse.wheel(0, -2_000);
  }
  await expect.poll(historyScroll).toBeLessThan(bottom);
  await expect(oldest).toBeInViewport({ ratio: 0.5 });
  await expect(latest).not.toBeInViewport();
  await expect(chat.composer).toBeInViewport({ ratio: 1 });
  await expect(chat.send).toBeInViewport({ ratio: 1 });
  await activate(chat.main.getByRole("button", { name: "滚动到底部", exact: true }), isMobile);
  await expect(latest).toBeInViewport();
  await expect(chat.composer).toBeInViewport({ ratio: 1 });
});

async function scrollHistoryUp(
  page: Page,
  timeline: Locator,
  mobile: boolean,
  before: number,
  distance = 100,
) {
  const start = await timeline.evaluate((element, distance) => {
    const box = element.getBoundingClientRect();
    const left = Math.max(0, box.left);
    const top = Math.max(0, box.top);
    const right = Math.min(window.innerWidth, box.right);
    const bottom = Math.min(window.innerHeight, box.bottom);
    for (let y = Math.ceil(top) + 2; y < bottom; y += 4) {
      for (const fraction of [0.5, 0.25, 0.75]) {
        const x = Math.round(left + (right - left) * fraction);
        const target = document.elementFromPoint(x, y);
        // A touch beginning over the dock can scroll the editor instead.
        if (target && element.contains(target) && !target.closest("[data-v4-composer-dock]")) {
          return { x, y, travel: Math.min(distance, window.innerHeight - y - 1) };
        }
      }
    }
    return null;
  }, distance);
  if (!start) throw new Error("No exposed timeline point for scrolling history.");
  const { x, y, travel } = start;
  if (mobile) {
    // Start a real touch drag on the exposed timeline. Give the pointer a slow
    // final movement before release so Chromium does not turn the pan into a fling.
    const cdp = await page.context().newCDPSession(page);
    try {
      const startedAt = Date.now() / 1000 - 0.5;
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchStart",
        timestamp: startedAt,
        touchPoints: [{ x, y, id: 0 }],
      });
      for (let step = 1; step <= 5; step++) {
        await cdp.send("Input.dispatchTouchEvent", {
          type: "touchMove",
          timestamp: startedAt + step * 0.025,
          touchPoints: [{ x, y: y + Math.round(((travel - 1) * step) / 5), id: 0 }],
        });
      }
      await expect
        .poll(() => timeline.evaluate((element) => element.scrollTop), {
          message: "The touch drag moves the timeline before releasing the pointer",
        })
        .toBeLessThan(before);
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        timestamp: startedAt + 0.325,
        touchPoints: [{ x, y: y + travel, id: 0 }],
      });
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchEnd",
        timestamp: startedAt + 0.425,
        touchPoints: [],
      });
    } finally {
      await cdp.detach();
    }
  } else {
    await page.mouse.move(x, y);
    await page.mouse.wheel(0, -200);
  }
}

for (const { fixtureSize, desktop, mobile } of [
  { fixtureSize: "390×200", desktop: [1440, 320], mobile: [390, 200] },
  { fixtureSize: "1100×320", desktop: [1100, 320], mobile: [390, 260] },
  { fixtureSize: "1100×460", desktop: [1100, 460], mobile: [390, 320] },
] as const) {
  test.describe(`长编辑区边界（桌面 ${desktop.join("×")} / 触控 ${mobile.join("×")}）`, () => {
    test("长草稿可滚动编辑和发送，滚动历史后仍可继续收发", async ({ page, isMobile }) => {
      test.setTimeout(60_000);
      const workspace = await createProject();
      const [width, height] = isMobile ? mobile : desktop;
      const chat = chatControls(page);
      const sends = observeSends(page);
      // Keep the model fixture's exact prompt independent of the device's viewport.
      const draft = `${seedPrompt} ${fixtureSize}. ${"This draft must scroll without moving the send control. ".repeat(30).trimEnd()}`;
      const edited = `${draft} Edited at the end.`;
      await page.goto("/chat");
      await applyProject(page, chat, isMobile, workspace);
      await page.setViewportSize({ width, height });
      await expect(chat.main.getByRole("button", { name: "模型", exact: true })).toContainText(
        "zcode-chat",
      );
      await expect(chat.composer).toBeInViewport({ ratio: 1 });
      await activate(chat.composer, isMobile);
      await expect(chat.composer).toBeFocused();
      // Keyboard actions drive the editor; they do not emulate an OS keyboard.
      await chat.composer.fill(draft);
      const editorScroll = () => chat.composer.evaluate((element) => element.scrollTop);
      await chat.composer.press("Control+Home");
      await expect.poll(editorScroll).toBeLessThanOrEqual(1);
      await expect
        .poll(
          () =>
            chat.composer.evaluate((element) => {
              const selection = window.getSelection();
              if (!selection?.isCollapsed || !element.contains(selection.anchorNode)) return false;
              const range = selection.getRangeAt(0).cloneRange();
              range.setStart(element, 0);
              if (range.toString() !== "") return false;

              const text = document.createTreeWalker(element, NodeFilter.SHOW_TEXT).nextNode();
              if (!text?.textContent) return false;
              range.setStart(text, 0);
              range.setEnd(text, 1);
              const glyph = range.getBoundingClientRect();
              const hit = document.elementFromPoint(
                glyph.left + glyph.width / 2,
                glyph.top + glyph.height / 2,
              );
              return glyph.width > 0 && glyph.height > 0 && element.contains(hit);
            }),
          { message: "Control+Home leaves the caret at the visible start of the draft" },
        )
        .toBe(true);
      await chat.composer.press("Control+End");
      await page.keyboard.insertText(" Edited at the end.");
      await expect(chat.composer).toHaveText(edited);
      await expect.poll(editorScroll).toBeGreaterThan(0);
      await expect(chat.composer).toBeInViewport({ ratio: 1 });
      await expect(chat.send).toBeInViewport({ ratio: 1 });
      await activate(chat.send, isMobile);
      await expect(turnReply(chat, edited)).toBeVisible({ timeout: 30_000 });
      await expect(chat.composer).toBeEmpty();
      await expect(
        chat.main.getByRole("button", { name: "停止当前任务", exact: true }),
      ).toBeHidden();

      const historyScroll = () => chat.timeline.evaluate((element) => element.scrollTop);
      await expect.poll(historyScroll).toBeGreaterThan(0);
      const bottom = await historyScroll();
      await scrollHistoryUp(page, chat.timeline, isMobile, bottom);
      await expect.poll(historyScroll).toBeLessThan(bottom);
      await expect(chat.composer).toBeInViewport({ ratio: 1 });
      await expect(chat.send).toBeInViewport({ ratio: 1 });
      await activate(chat.composer, isMobile);
      await expect(chat.composer).toBeFocused();
      await sendTurn(chat, `${seedPrompt} ${fixtureSize} after scrolling`, isMobile);
      await expect.poll(() => sends.slice()).toEqual(["createSession", "sendText"]);
    });
  });
}

test("@ 打开文件提及，持续输入相对路径并按项目搜索", async ({ page, isMobile }) => {
  const first = await createProject();
  const second = await createProject();
  const filename = "mention-reference.txt";
  await mkdir(join(first, "src", "deep"), { recursive: true });
  await writeFile(join(first, "src", "deep", filename), "Nested file");
  await writeFile(join(first, filename), "Same name outside src");
  const otherFilename = "mention-reference (other).txt";
  await writeFile(join(second, otherFilename), "Second workspace");

  const sends = observeSends(page);
  await page.goto("/chat");
  const chat = chatControls(page);
  await applyProject(page, chat, isMobile, first);
  await activate(chat.composer, isMobile);
  await page.keyboard.insertText("@");
  const panel = chat.main.locator('[data-trigger="@"]');
  await expect(panel).toBeInViewport();
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await expect(chat.composer).toHaveText("@");

  await page.keyboard.press("Backspace");
  await page.keyboard.insertText("@src");
  const option = panel.getByRole("option", {
    name: `${filename} src/deep/ ${basename(first)}`,
    exact: true,
  });
  await expect(option).toBeInViewport();
  await page.keyboard.insertText("/");
  await expect(chat.composer).toHaveText("@src/");
  await expect(option).toBeInViewport();
  await page.keyboard.insertText("deep/mention-ref");
  await expect(chat.composer).toHaveText("@src/deep/mention-ref");
  await expect(option).toBeInViewport();
  await expect(panel.getByRole("option")).toHaveCount(1);
  // 在路径中间重新键入字符：候选按光标前缀搜索，点选须吃掉光标后的同一 token。
  for (let index = 0; index < "/deep/mention-ref".length; index++) {
    await page.keyboard.press("ArrowLeft");
  }
  await page.keyboard.press("Backspace");
  await page.keyboard.insertText("c");
  await expect(chat.composer).toHaveText("@src/deep/mention-ref");
  await expect(option).toBeInViewport();
  if (isMobile) await option.tap();
  else await page.keyboard.press("Enter");
  await expect(panel).toBeHidden();
  await expect(chat.composer.locator('[data-mention-category="files"]')).toHaveText(filename);
  await expect(chat.composer).toHaveText(filename);
  if (!isMobile) {
    await chat.composer.press("Home");
    await page.keyboard.insertText("查看 ");
    await expect(chat.composer).toHaveText(`查看 ${filename}`);
    await page.keyboard.press("Alt+ArrowRight");
    await page.keyboard.insertText("说明");
    await expect(chat.composer.locator('[data-mention-category="files"]')).toHaveText(filename);
    await expect(chat.composer).toHaveText(`查看 ${filename} 说明`);
  }
  expect(sends).toEqual([]);

  await applyProject(page, chat, isMobile, second);
  await chat.composer.press("ControlOrMeta+a");
  await chat.composer.press("Backspace");
  await expect(chat.composer).toBeEmpty();
  await page.keyboard.insertText("@mention-ref");
  const otherOption = panel.getByRole("option").filter({
    has: page.getByText(otherFilename, { exact: true }),
  });
  await expect(otherOption).toBeInViewport();
  await expect(panel.getByRole("option")).toHaveCount(1);
  await activate(otherOption, isMobile);
  await expect(chat.composer.locator('[data-mention-category="files"]')).toHaveText(otherFilename);
  expect(sends).toEqual([]);
  await activate(chat.send, isMobile);
  await expect(turnReply(chat, otherFilename)).toBeVisible({ timeout: 30_000 });
  const bubble = chat.timeline.locator("[data-v4-user-input-bubble]").filter({
    hasText: otherFilename,
  });
  await expect(bubble.getByText(otherFilename, { exact: true })).toBeVisible();
  await expect(bubble).toHaveText(otherFilename);
  expect(sends).toEqual(["createSession"]);
});

test("@ 文件提及跳过版本控制、依赖和缓存目录，保留相似目录和同名文件", async ({
  page,
  isMobile,
}) => {
  const project = await createProject();
  const fixtures = [
    ["src", "mention-scan-source.txt"],
    [".github", "mention-scan-hidden.txt"],
    [".github/node_modules", "mention-scan-nested.txt"],
    ["node_modules_extra", "mention-scan-similar.txt"],
    ["node_modules", "mention-scan-dependency.txt"],
    [".git", "mention-scan-git.txt"],
    [".cache", "mention-scan-cache.txt"],
    ["__pycache__", "mention-scan-pycache.txt"],
  ] as const;
  for (const [directory, name] of fixtures) {
    await mkdir(join(project, directory), { recursive: true });
    await writeFile(join(project, directory, name), "mention scan fixture");
  }
  // 与依赖目录同名的普通文件仍应出现在候选中。
  await writeFile(join(project, "src", "node_modules"), "A regular file named like a directory");

  await page.goto("/chat");
  const chat = chatControls(page);
  await applyProject(page, chat, isMobile, project);
  await activate(chat.composer, isMobile);
  await page.keyboard.insertText("@mention-scan");
  const panel = chat.main.locator('[data-trigger="@"]');
  const root = basename(project);
  await expect(panel.getByRole("option")).toHaveCount(3);
  for (const [name, directory] of [
    ["mention-scan-source.txt", "src/"],
    ["mention-scan-hidden.txt", ".github/"],
    ["mention-scan-similar.txt", "node_modules_extra/"],
  ] as const) {
    await expect(
      panel.getByRole("option", { name: `${name} ${directory} ${root}`, exact: true }),
    ).toBeInViewport();
  }
  for (const name of [
    "mention-scan-nested.txt",
    "mention-scan-dependency.txt",
    "mention-scan-git.txt",
    "mention-scan-cache.txt",
    "mention-scan-pycache.txt",
  ]) {
    await expect(panel.getByText(name, { exact: true })).toHaveCount(0);
  }

  // 只存在于跳过目录的匹配不产生候选。
  await chat.composer.press("ControlOrMeta+a");
  await chat.composer.press("Backspace");
  await page.keyboard.insertText("@mention-scan-git");
  await expect(panel.getByText("没有匹配的提及结果", { exact: true })).toBeVisible();
  await expect(panel.getByRole("option")).toHaveCount(0);

  // 同名普通文件仍可被搜索并选中。
  await chat.composer.press("ControlOrMeta+a");
  await chat.composer.press("Backspace");
  await page.keyboard.insertText("@src/node_modules");
  await expect(
    panel.getByRole("option", { name: `node_modules src/ ${root}`, exact: true }),
  ).toBeInViewport();
  await expect(panel.getByRole("option")).toHaveCount(1);
});

test("@ 和 # 插入真实对话引用，$ 使用当前 OMP Skill 目录", async ({ page, isMobile }) => {
  const [first, second] = await Promise.all([
    createProject("mention-skill-first"),
    createProject("mention-skill-second"),
  ]);
  const firstTitle = `mention-session-first-${basename(first)}`;
  const secondTitle = `mention-session-second-${basename(second)}`;
  const sends = observeSends(page);
  const chat = chatControls(page);
  await page.goto("/chat");
  await applyProject(page, chat, isMobile, first);
  await sendTurn(chat, firstTitle, isMobile);
  await startDraft(page, chat, isMobile);
  await applyProject(page, chat, isMobile, second);
  await sendTurn(chat, secondTitle, isMobile);

  async function selectMention(trigger: string, query: string, label: string, excluded?: string) {
    await chat.composer.fill("");
    await page.keyboard.insertText(trigger);
    const panel = chat.main.locator(`[data-trigger="${trigger}"]`);
    await expect(panel).toBeInViewport();
    await page.keyboard.insertText(query);
    const option = panel.getByRole("option").filter({ hasText: label });
    await expect(option).toBeInViewport();
    if (excluded)
      await expect(panel.getByRole("option").filter({ hasText: excluded })).toHaveCount(0);
    await activate(option, isMobile);
    await expect(panel).toBeHidden();
    await expect(chat.composer.locator("[data-mention-category]")).toHaveText(label);
    expect(sends).toEqual(["createSession", "createSession"]);
  }

  await selectMention("@", "mention-session", secondTitle, firstTitle);
  await selectMention("#", firstTitle, firstTitle);
  await selectMention("$", "mention-skill", "mention-skill-second", "mention-skill-first");
  await startDraft(page, chat, isMobile);
  await applyProject(page, chat, isMobile, first);
  await selectMention("$", "mention-skill", "mention-skill-first", "mention-skill-second");
});

test("# 会话候选的无标题回退使用中文", async ({ page, isMobile }) => {
  const workspace = await createProject();
  const chat = chatControls(page);
  const prefixOnlyTitle = `#sess_prefix_only_${basename(workspace)}`;
  const sends = observeSends(page);
  await page.goto("/chat");
  await applyProject(page, chat, isMobile, workspace);
  await chat.composer.fill(prefixOnlyTitle);
  await activate(chat.send, isMobile);
  await expect(chat.timeline.getByText(modelReply, { exact: true })).toBeVisible({
    timeout: 30_000,
  });

  await startDraft(page, chat, isMobile);
  await activate(chat.composer, isMobile);
  await page.keyboard.insertText(prefixOnlyTitle);
  const panel = chat.main.locator('[data-trigger="#"]');
  // 保留原标题供搜索，并检验刚创建的会话（而非其他同样无标题的会话）。
  const option = panel.getByRole("option").filter({
    has: page.getByText(basename(workspace), { exact: true }),
  });
  await expect(option.getByText("新任务", { exact: true })).toBeVisible();
  await activate(option, isMobile);
  await expect(chat.composer.locator('[data-mention-category="sessions"]')).toHaveText("新任务");
  expect(sends).toEqual(["createSession"]);
});

test("真实 Skill 候选随项目切换，/ren 补全独立保留且不发送", async ({ page, isMobile }) => {
  test.setTimeout(60_000);
  const alpha = "composer-scope-alpha";
  const beta = "composer-scope-beta";
  const [projectA, projectB] = await Promise.all([createProject(alpha), createProject(beta)]);
  const sends = observeSends(page);
  const chat = chatControls(page);
  const alphaOption = page.getByRole("option", { name: /^\/skill:composer-scope-alpha(?:\s|$)/ });
  const betaOption = page.getByRole("option", { name: /^\/skill:composer-scope-beta(?:\s|$)/ });
  const rename = page.getByRole("option", { name: /^\/rename(?:\s|$)/ });
  const title = `${seedPrompt} composer completion`;
  await page.goto("/chat");
  await applyProject(page, chat, isMobile, projectA);
  await sendTurn(chat, title, isMobile);
  await expect.poll(() => sends.slice()).toEqual(["createSession"]);

  // /rename is a session command, not a new-project draft command.
  await chat.composer.pressSequentially("/ren");
  await expect(rename).toBeVisible();
  await expect(rename).toHaveAttribute("aria-selected", "true");
  await expect(chat.send).toBeEnabled();
  await chat.composer.press("Enter");
  await expect(chat.composer).toHaveText("/rename");
  await expect(rename).toBeHidden();
  expect(sends).toEqual(["createSession"]);

  await startDraft(page, chat, isMobile);
  await chat.composer.pressSequentially("/skill:composer-scope-");
  await expect(alphaOption).toBeVisible();
  await expect(betaOption).toHaveCount(0);
  await activate(alphaOption, isMobile);
  await expect(chat.composer).toHaveText(`/skill:${alpha}`);

  await applyProject(page, chat, isMobile, projectB);
  await expect(chat.composer).toHaveText(`/skill:${alpha}`);
  await chat.composer.press("Control+a");
  await chat.composer.press("Backspace");
  await expect(chat.composer).toBeEmpty();
  await expect(chat.send).toBeDisabled();
  await chat.composer.pressSequentially("/skill:composer-scope-");
  await expect(chat.composer).toHaveText("/skill:composer-scope-");
  await expect(betaOption).toBeVisible();
  await expect(alphaOption).toHaveCount(0);
  await activate(betaOption, isMobile);
  await expect(chat.composer).toHaveText(`/skill:${beta}`);

  await openRecent(page, isMobile);
  await openRecentSession(page, chat, isMobile, projectA, title);
  await expect(chat.composer).toHaveText("/rename");
  await expect(
    chat.timeline.locator("[data-v4-turn-unit]").getByText("/rename", { exact: true }),
  ).toHaveCount(0);
  expect(sends).toEqual(["createSession"]);
});

const otherDirectory = "选择其他目录…";
const pathName = "工作目录路径";

function draftLines(editor: Locator) {
  return editor.evaluate((element) =>
    (element as HTMLElement).innerText.split("\n").filter(Boolean),
  );
}

async function tapOutsideOnRecent(page: Page, recent: Locator) {
  const point = await recent.evaluate((element) => {
    const { left, right, top, bottom } = element.getBoundingClientRect();
    for (let y = Math.ceil(top) + 2; y < bottom - 1; y += 4) {
      for (let x = Math.ceil(left) + 4; x < right - 3; x += 7) {
        const hit = document.elementFromPoint(x, y);
        // Non-navigating surface of the focusable recent-list region.
        if (element.contains(hit) && !hit?.closest("button, a")) return { x, y };
      }
    }
    return null;
  });
  if (!point) throw new Error("The open picker leaves no visible recent-list surface to tap.");
  await page.touchscreen.tap(point.x, point.y);
}

for (const height of [250, 200]) {
  test(
    `390×${height} 触控项目弹层保留草稿和焦点，已有会话目录只读`,
    { tag: "@android-chat-layout" },
    async ({ page, browser }, testInfo) => {
      test.setTimeout(60_000);
      const [recentWorkspace, longBase] = await Promise.all([createProject(), createProject()]);
      const longWorkspace = join(longBase, "project-with-a-long-display-name-".repeat(3) + "end");
      await mkdir(longWorkspace);
      const title = `Saved conversation for compact project picker ${height}`;
      const seedContext = await newChatContext(browser, testInfo);
      try {
        const seed = await seedContext.newPage();
        await seed.goto("/chat");
        const original = chatControls(seed);
        await applyProject(seed, original, true, recentWorkspace);
        await sendTurn(original, title, true);
      } finally {
        await seedContext.close();
      }

      const sends = observeSends(page);
      await page.setViewportSize({ width: 390, height });
      await page.goto("/chat");
      expect(await page.evaluate(() => window.visualViewport?.scale)).toBe(1);
      const chat = chatControls(page);
      const open = chat.main.getByRole("button", { name: "打开会话列表", exact: true });
      const back = chat.sidebar.getByRole("button", { name: "返回聊天", exact: true });
      const picker = projectPicker(page, true);
      const path = chat.dialog.getByRole("textbox", { name: pathName, exact: true });
      const editPath = chat.dialog.getByRole("button", { name: otherDirectory, exact: true });
      const defaultOption = chat.dialog.getByRole("button", { name: "默认工作目录", exact: true });
      const recentOption = chat.dialog.getByRole("button", { name: recentWorkspace, exact: true });
      const apply = chat.dialog.getByRole("button", { name: "应用", exact: true });
      const tapOption = (option: Locator) => activateProjectOption(chat.dialog, option, true);
      await activate(open, true, 48);
      await activate(chat.newChat, true, 48);
      await activate(chat.composer, true);
      const lines = ["First unsent line", "Second unsent line", "Third unsent line"];
      for (const [index, line] of lines.entries()) {
        if (index > 0) await chat.composer.press("Shift+Enter");
        await page.keyboard.insertText(line);
      }
      await expect.poll(() => draftLines(chat.composer)).toEqual(lines);
      await activate(open, true, 48);
      await expect(picker).toHaveAccessibleName("选择项目");
      await activate(picker, true, 48);
      await expect(defaultOption).toHaveAttribute("aria-pressed", "true");
      await expect(path).toHaveCount(0);
      await tapOption(recentOption);
      await expect(picker).toHaveAccessibleName(`选择项目：${recentWorkspace}`);
      await expect(chat.sidebar).toBeVisible();
      await expect(
        chat.recent.getByRole("button", { name: title, exact: true }),
      ).not.toHaveAttribute("aria-current", "true");
      await activate(picker, true, 48);
      await expect(recentOption).toHaveAttribute("aria-pressed", "true");
      await tapOption(defaultOption);
      await expect(picker).toHaveAccessibleName("选择项目");

      await activate(picker, true, 48);
      await tapOption(editPath);
      await expect(path).toBeFocused();
      await expect(path).toHaveValue("");
      await path.fill(recentWorkspace);
      await activate(apply, true, 48);
      await expect(chat.dialog).toBeHidden();
      await expect(picker).toBeFocused();
      await expect(picker).toHaveAccessibleName(`选择项目：${recentWorkspace}`);

      // A distinct keyboard path must also apply the long directory.
      await activate(picker, true, 48);
      await tapOption(editPath);
      await expect(path).toBeFocused();
      await expect(path).toHaveValue(recentWorkspace);
      await path.fill(longWorkspace);
      await path.press("Enter");
      await expect(chat.dialog).toBeHidden();
      await expect(picker).toBeFocused();
      await expect(picker).toHaveAccessibleName(`选择项目：${longWorkspace}`);

      await activate(picker, true, 48);
      await tapOption(editPath);
      await expect(path).toHaveValue(longWorkspace);
      await path.fill(recentWorkspace);
      await path.press("Escape");
      await expect(chat.dialog).toBeHidden();
      await expect(picker).toBeFocused();
      await expect(picker).toHaveAccessibleName(`选择项目：${longWorkspace}`);

      await activate(picker, true, 48);
      await expect(chat.dialog).toBeVisible();
      await tapOutsideOnRecent(page, chat.recent);
      await expect(chat.dialog).toBeHidden();
      await expect(chat.recent).toBeFocused();
      await activate(back, true, 48);
      await expect(chat.main.getByRole("heading", { name: "新会话", exact: true })).toBeVisible();
      await expect(
        chat.main.getByRole("button", { name: projectName, includeHidden: true }),
      ).toHaveCount(0);
      await expect.poll(() => draftLines(chat.composer)).toEqual(lines);
      await activate(chat.composer, true);
      await chat.composer.press("Control+End");
      await page.keyboard.insertText(" edited");
      await expect
        .poll(() => draftLines(chat.composer))
        .toEqual([lines[0], lines[1], `${lines[2]} edited`]);
      await expect(chat.send).toBeEnabled();
      await expectTouchTarget(chat.send, 48);
      expect(
        await page.evaluate(() => [
          window.scrollX,
          window.scrollY,
          document.documentElement.scrollWidth,
        ]),
      ).toEqual([0, 0, 390]);

      await activate(open, true, 48);
      await expect(picker).toHaveAccessibleName(`选择项目：${longWorkspace}`);
      const saved = chat.recent.getByRole("button", { name: title, exact: true });
      await revealByTouch(chat.sidebar, saved);
      await activate(saved, true, 48);
      await expect(
        chat.main.locator(":scope > header").getByText(recentWorkspace, { exact: true }),
      ).toBeVisible();
      await expect(turnReply(chat, title)).toBeVisible();
      await expect(
        chat.main.getByRole("button", { name: projectName, includeHidden: true }),
      ).toHaveCount(0);
      await activate(open, true, 48);
      await expect(picker).toHaveCount(0);
      expect(sends).toEqual([]);
    },
  );
}

async function expectCenteredDraft(chat: ChatControls) {
  const greeting = chat.main.locator("[data-v4-draft-greeting]");
  const dock = chat.main.locator("[data-v4-composer-dock-content]");
  for (const target of [greeting, chat.composer, chat.send]) {
    await expect(target).toBeInViewport({ ratio: 1 });
  }
  await expect
    .poll(
      async () => {
        const [history, message, composer] = await Promise.all([
          chat.timeline.boundingBox(),
          greeting.boundingBox(),
          dock.boundingBox(),
        ]);
        if (!history || !message || !composer) return Infinity;
        const verticalCenter = (message.y + composer.y + composer.height) / 2;
        const horizontalCenter = composer.x + composer.width / 2;
        return Math.max(
          Math.abs(verticalCenter - history.y - history.height / 2),
          Math.abs(horizontalCenter - history.x - history.width / 2),
        );
      },
      { message: "The greeting and empty composer form a centered group in the chat pane" },
    )
    .toBeLessThan(55);
}

test(
  "桌面 1100×320/700/460 的空稿、居中、长稿、历史收发与恢复",
  { tag: "@desktop-chat-layout" },
  async ({ page, context }) => {
    test.setTimeout(60_000);
    const chat = chatControls(page);
    const sends = observeSends(page);
    await page.setViewportSize({ width: 1100, height: 320 });
    await page.goto("/chat");
    await chat.newChat.click();
    const picker = projectPicker(page, false);
    await expect(picker).toHaveAccessibleName("选择项目");
    await expect(chat.composer).toBeEmpty();
    await expect(chat.composer).toBeInViewport({ ratio: 1 });
    await expect(chat.send).toBeInViewport({ ratio: 1 });
    await expect(chat.send).toBeDisabled();
    expect(await page.evaluate(() => window.scrollY)).toBe(0);

    await page.setViewportSize({ width: 1100, height: 700 });
    await expectCenteredDraft(chat);
    const lines = Array.from({ length: 24 }, (_, index) => `Unsent draft line ${index + 1}`);
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.evaluate((text) => navigator.clipboard.writeText(text), lines.join("\n"));
    await chat.composer.click();
    await page.keyboard.press("Control+V");
    await expect.poll(() => draftLines(chat.composer)).toEqual(lines);
    await page.setViewportSize({ width: 1100, height: 460 });
    const editorScroll = () => chat.composer.evaluate((element) => element.scrollTop);
    await chat.composer.press("Control+Home");
    await expect.poll(editorScroll).toBeLessThanOrEqual(1);
    await chat.composer.press("Control+End");
    await expect.poll(editorScroll).toBeGreaterThan(0);
    await expect.poll(() => draftLines(chat.composer)).toEqual(lines);
    await expect(chat.composer).toBeInViewport({ ratio: 1 });
    await expect(chat.send).toBeInViewport({ ratio: 1 });

    await expect(picker).toBeInViewport({ ratio: 1 });
    await picker.click();
    await expect(
      chat.dialog.getByRole("button", { name: "默认工作目录", exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    await chat.composer.click();
    await expect(chat.dialog).toBeHidden();
    await expect(chat.composer).toBeFocused();
    await expect.poll(() => draftLines(chat.composer)).toEqual(lines);
    expect(sends).toEqual([]);

    // Send through a separate tab in the same browser identity, leaving the
    // original tab's long unsent draft untouched during the history exercise.
    const historyPage = await context.newPage();
    try {
      await historyPage.setViewportSize({ width: 1100, height: 460 });
      await historyPage.goto("/chat");
      const history = chatControls(historyPage);
      const first = "First long history prompt. ".repeat(90).trimEnd();
      const second = "Second long history prompt. ".repeat(90).trimEnd();
      for (const text of [first, second]) await sendTurn(history, text, false);
      await expect(turnReply(history, second)).toBeInViewport();
      await history.timeline.hover({ position: { x: 100, y: 40 } });
      await historyPage.mouse.wheel(0, -4000);
      await expect(history.timeline.getByText(first, { exact: true })).toBeInViewport();
      await expect(history.composer).toBeInViewport({ ratio: 1 });
      await expect(history.send).toBeInViewport({ ratio: 1 });
      const top = "Send while viewing the top of a long history";
      await sendTurn(history, top, false);
      const jump = history.main.getByRole("button", { name: "滚动到底部", exact: true });
      if (await jump.isVisible()) await jump.click();
      await expect(turnReply(history, top)).toBeInViewport();
      const bottom = "Send while viewing the bottom of a long history";
      await sendTurn(history, bottom, false);
      await expect(turnReply(history, bottom)).toBeInViewport();
    } finally {
      await historyPage.close();
    }

    await page.setViewportSize({ width: 1100, height: 700 });
    await expect.poll(() => draftLines(chat.composer)).toEqual(lines);
    await chat.composer.fill("");
    await expect(chat.send).toBeDisabled();
    await expectCenteredDraft(chat);
    expect(sends).toEqual([]);
  },
);
