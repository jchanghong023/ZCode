import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import {
  discussionWorkDirectory,
  openDiscussion,
  requirementsModelId,
  startDiscussionProject,
} from "./aireq-discussion-browser.ts";
import { e2ePaths, type E2EZone } from "./runtime.ts";
import { expectSessionStatus } from "./session-status-browser.ts";

const project = "协作平台开发";
const irTitle = "按需求域筛选需求列表";
const irId = "IR20990101000001";
const reply = "先明确筛选条件，再确认空结果的展示。";
const turns = [
  ["first", "想确认列表按需求域筛选时，哪些条件应该保留？"],
  ["reopened", "补充一个例子：返回列表时应保留当前筛选。"],
  ["reconnected", "无匹配项时应允许一键清除筛选。"],
] as const;

type Turn = (typeof turns)[number];
type NativeMessage = {
  role: string;
  content: string | { type: string; text?: string }[];
  toolCallId?: string;
  toolName?: string;
  isError?: boolean;
  details?: { op?: string; screens?: unknown[]; hiddenKilled?: string[] };
};
type JournalEntry = {
  type: string;
  id?: string;
  message?: NativeMessage;
  mode?: string;
  data?: { workModeId?: string };
};

function promptLabel([phase, text]: Turn, zone: E2EZone) {
  return `${text} AIReq native-mode E2E (${phase}) [${zone}]`;
}

function prompt(turn: Turn, zone: E2EZone) {
  return `${promptLabel(turn, zone)}${turn[0] === "reopened" ? " @filter-example" : ""}`;
}

async function publishHistoryExample(zone: E2EZone) {
  const publishedRoot = join(e2ePaths(zone).data, "files", "aireq", "projects", "gmockdev01");
  await mkdir(publishedRoot, { recursive: true });
  await writeFile(join(publishedRoot, "filter-example.txt"), "Remember the selected filters.");
}

function messageText(message: NativeMessage) {
  return typeof message.content === "string"
    ? message.content
    : message.content
        .filter((block) => block.type === "text")
        .map((block) => block.text)
        .join("");
}

async function readDiscussionJournal(zone: E2EZone) {
  const sessionDirectory = e2ePaths(zone).aireqSessions;
  const files = await readdir(sessionDirectory, { withFileTypes: true }).catch((error) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  for (const file of files) {
    if (!file.isFile() || !file.name.endsWith(".jsonl")) continue;
    const source = await readFile(join(sessionDirectory, file.name), "utf8");
    const entries = source
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line): JournalEntry => JSON.parse(line));
    const header = entries.find((entry) => entry.type === "session");
    if (typeof header?.id !== "string" || !header.id) continue;
    const messages: NativeMessage[] = [];
    const modeAtUserMessages: (JournalEntry | undefined)[] = [];
    let activeMode: JournalEntry | undefined;
    for (const entry of entries) {
      if (entry.type === "mode_change") {
        activeMode = entry;
      } else if (entry.type === "message" && entry.message) {
        messages.push(entry.message);
        if (entry.message.role === "user") modeAtUserMessages.push(activeMode);
      }
    }
    if (
      messages.some(
        (message) => message.role === "user" && messageText(message) === prompt(turns[0], zone),
      )
    ) {
      return { id: header.id, messages, modeAtUserMessages, entries };
    }
  }
  return undefined;
}

async function exerciseDiscussion(page: Page, agent: "需求" | "方案", zone: E2EZone) {
  const workspace = page.getByTestId("aireq-agent-workspace");
  const entry = page.getByRole("button", { name: `讨论${agent} · ${irTitle}`, exact: true });
  const composer = workspace.getByRole("textbox", { name: `${agent} Agent 消息`, exact: true });
  const send = workspace.getByRole("button", { name: "发送", exact: true });
  const timeline = workspace.getByTestId("v4-timeline");
  const replies = timeline.getByText(reply, { exact: true });
  const composerGroup = workspace.getByTestId("v4-composer");
  const mentionPanel = composerGroup.locator('[data-trigger="@"]');
  const mode = zone === "red" ? "solution" : "requirements";
  const worker = zone === "red" ? "Scout" : "Scan";
  const status = { context: "known", model: requirementsModelId, mode } as const;

  await entry.click();
  await expect(page).toHaveURL(new RegExp(`[?&]aireqIr=${irId}(?:&|$)`));
  for (const [index, turn] of turns.entries()) {
    if (index === 1) {
      await workspace.getByRole("button", { name: "返回需求共创", exact: true }).click();
      await entry.click();
    } else if (index === 2) {
      // Reload the live discussion URL: a new transport must attach to the original session.
      await page.reload();
    }
    const userText = prompt(turn, zone);
    if (index > 0) {
      await expect(timeline.getByText(promptLabel(turns[index - 1]!, zone))).toBeVisible();
      await expect(replies).toHaveCount(index);
      await expectSessionStatus(page, composerGroup, false, status);
    }
    await expect(composer).toBeEditable();
    if (index === 2) {
      await expect(composer).toHaveText("");
      await composer.press("ArrowDown");
      await expect(composer).toHaveText(prompt(turns[1], zone));
      await composer.press("ArrowDown");
      await expect(composer).toHaveText("");
    }
    await expect(workspace.getByTestId("chat-mode-select-trigger")).toBeHidden();
    await composer.fill(userText);
    await composer.press("ArrowUp");
    await expect(composer).toHaveText(userText);
    if (index === 1) {
      await composer.press("End");
      await expect(mentionPanel).toHaveCount(0);
    }
    await send.click();
    await expect(timeline.getByText(promptLabel(turn, zone))).toBeVisible();
    await expect(replies).toHaveCount(index + 1, { timeout: 30_000 });
    await expect(workspace.getByRole("button", { name: "停止生成", exact: true })).toBeHidden();
    if (index === 0) {
      await expect(composer).toHaveText("");
      await composer.press("ArrowUp");
      await expect(composer).toHaveText(userText);
      await composer.press("ArrowDown");
      await expect(composer).toHaveText("");
      await expectSessionStatus(page, composerGroup, false, status, send);
      await expect(
        workspace.getByRole("button", { name: "查看云龙原文", exact: true }),
      ).toBeVisible();
    } else if (index === 1) {
      await expect(composer).toHaveText("");
      for (const [key, text] of [
        ["ArrowUp", userText],
        ["ArrowUp", prompt(turns[0], zone)],
        ["ArrowDown", userText],
        ["ArrowDown", ""],
      ] as const) {
        await composer.press(key);
        await expect(composer).toHaveText(text);
        await expect(mentionPanel).toBeHidden();
        if (text) await expect(send).toBeEnabled();
      }
    }
  }

  const observedPrompts = turns.map((turn) => prompt(turn, zone));
  let journal: Awaited<ReturnType<typeof readDiscussionJournal>>;
  await expect
    .poll(
      async () => {
        journal = await readDiscussionJournal(zone);
        return journal?.messages.filter((message) => message.role === "user").map(messageText);
      },
      { message: `${agent}讨论的三个发送应归入同一个真实 OMP 会话` },
    )
    .toEqual(observedPrompts);
  if (!journal) throw new Error("未找到讨论的 OMP 会话日志。");

  expect(
    journal.modeAtUserMessages,
    `${agent}讨论（OMP ${journal.id}）：三轮发送前的原生会话模式均应为 ${mode}`,
  ).toMatchObject(
    turns.map(() => ({ type: "mode_change", mode: "vibe", data: { workModeId: mode } })),
  );
  for (const entry of journal.entries.filter(({ type }) => type === "mode_change")) {
    expect(entry, "重开和重连均不得切换到其他 OMP 工作模式").toMatchObject({
      mode: "vibe",
      data: { workModeId: mode },
    });
  }

  // Only a fresh native prompt for the expected mode triggers the mock's vibe_list call.
  // Both zones require native write/edit and no workflow staging tool; red also requires Scout and Reviewer choices, yellow Scan and Reviewer.
  // The ordinary reply isn't proof: the SDK must log a successful result in each turn.
  const { messages, id } = journal;
  const evidence = turns.map((turn, index) => {
    const [phase] = turn;
    const start = messages.findIndex(
      (message) => message.role === "user" && messageText(message) === prompt(turn, zone),
    );
    const next = turns[index + 1];
    const end = next
      ? messages.findIndex(
          (message) => message.role === "user" && messageText(message) === prompt(next, zone),
        )
      : messages.length;
    const results = messages
      .slice(start + 1, end)
      .filter(
        (message) =>
          message.role === "toolResult" && message.toolCallId === `e2e-aireq-list-${phase}`,
      );
    return { phase, results };
  });
  expect(
    evidence,
    `${agent}讨论（OMP ${id}）：首轮、重开和重连都应由新鲜 ${mode} 上下文及正确工具列表触发成功的原生 vibe_list（原生 write/edit、无暂存工具、${worker}/Reviewer）`,
  ).toMatchObject(
    turns.map(([phase]) => ({
      phase,
      results: [{ toolName: "vibe_list", isError: false, details: { op: "list", screens: [] } }],
    })),
  );
}

test("黄区需求讨论创建、重开及刷新重连时均运行原生 requirements", async ({ page }) => {
  test.setTimeout(90_000);
  await publishHistoryExample("yellow");
  await startDiscussionProject(page, "yellow", project);
  await exerciseDiscussion(page, "需求", "yellow");
});

test("红区方案讨论创建、重开及刷新重连时均运行原生 solution", async ({ page }) => {
  test.setTimeout(90_000);
  await publishHistoryExample("red");
  await startDiscussionProject(page, "red", project);
  await exerciseDiscussion(page, "方案", "red");
});

for (const [zone, agent] of [
  ["yellow", "需求"],
  ["red", "方案"],
] as const) {
  test(`${agent}讨论：Write/Edit 有只读差异，重开仍可审查且没有撤销`, async ({ page }) => {
    test.setTimeout(90_000);
    await startDiscussionProject(page, zone, project);
    const cwd = discussionWorkDirectory(zone, project);
    const filename = zone === "yellow" ? "requirements.md" : "proposal.md";
    const parts = zone === "yellow" ? [filename] : ["SR-001", filename];
    const path = join(cwd, "docs", "areq", irId, ...parts);

    const chat = await openDiscussion(page, agent, { id: irId, title: irTitle });
    const message = `请写入并编辑验收文件。AIReq E2E review Write and Edit. [${zone}]`;
    const finished = "文件变更验收完成。";
    await chat.composer.fill(message);
    await chat.send.click();
    await expect(chat.timeline.getByText(finished, { exact: true })).toBeVisible({
      timeout: 30_000,
    });
    await expect(chat.stop).toBeHidden();
    expect(await readFile(path, "utf8")).toContain("# 修改验收预览");

    async function expectReadOnlyDiff() {
      const options = { timeout: 5_000 };
      const turn = chat.timeline.locator("[data-v4-turn-unit]").filter({
        has: page.getByText(message, { exact: true }),
      });
      const history = turn.getByRole("button", { name: /^工作过程(?: · .+)?$/ });
      if ((await history.getAttribute("aria-expanded", options)) !== "true") await history.click();
      const work = turn.getByRole("button", { name: /已修改 1 文件/ });
      if ((await work.getAttribute("aria-expanded", options)) !== "true") await work.click();
      const read = turn.getByTestId(`chat-tool-call-block-e2e-aireq-preview-read-${zone}`);
      const readGroup = turn.getByRole("button", { name: /已查阅 1 项/ });
      if (
        (await readGroup.isVisible()) &&
        (await readGroup.getAttribute("aria-expanded", options)) === "false"
      ) {
        await readGroup.click();
      }
      await expect(read.getByText(filename, { exact: true })).toBeVisible();
      const readPreview = read.getByRole("button", { name: /^(?:展开|收起)工具详情$/ });
      if ((await readPreview.getAttribute("aria-expanded", options)) !== "true")
        await readPreview.click();
      await expect(read.getByText(/写入验收预览/)).toBeVisible();

      const write = turn.getByTestId(`chat-tool-call-block-e2e-aireq-preview-write-${zone}`);
      const preview = write.getByRole("button", { name: /^(?:展开|收起)工具详情$/ });
      if ((await preview.getAttribute("aria-expanded", options)) !== "true") await preview.click();
      await expect(write.locator("[data-inline-diff-preview]")).toContainText("写入验收预览");
      await expect(
        turn.getByTestId(`chat-tool-call-block-e2e-aireq-preview-edit-${zone}`),
      ).toContainText(filename);

      const summary = turn.getByTestId("chat-tool-file-summary");
      await expect(summary.getByText("1 个文件已更改")).toBeVisible();
      const toggle = summary.getByRole("button", { name: /^(?:展开|收起)已更改文件$/ });
      if ((await toggle.getAttribute("aria-expanded", options)) !== "true") await toggle.click();
      await expect(summary.getByRole("button", { name: "撤销", exact: true })).toHaveCount(0);
      const review = summary.getByRole("button", { name: "审查", exact: true });
      await review.press("Space");
      const reviewDiff = summary.locator("[data-inline-diff-preview]");
      await expect(reviewDiff).toContainText("修改验收预览");
      await review.press("Enter");
      await expect(reviewDiff).toHaveCount(0);
    }
    await expectReadOnlyDiff();
    await page.reload();
    await expect(chat.timeline.getByText(finished, { exact: true })).toHaveCount(1);
    await expectReadOnlyDiff();
  });
}
