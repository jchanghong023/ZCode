import { copyFile, mkdtemp, readdir, readFile, realpath, rename } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { basename, join, relative, toNamespacedPath } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { connectWebChatAgent, type WebChatAgent } from "@zcode/client/agent";
import { BufferReader, deserialize, ProtocolMessageType, VSBuffer } from "@zcode/rpc";
import {
  PROTOCOL_V4_LIMITS,
  conversationTopicWireFrameSchema,
  webCommandAckSchema,
  webCommandsQueryResultSchema,
  type SessionUsageState,
  type WebCommandAck,
  type WebCommandsQueryResult,
} from "@zcode/shared/zcode-protocol-v4";
import { RequestType, ResponseType } from "../../packages/rpc/src/channels.shared.ts";
import { HEADER_SIZE } from "../../packages/rpc/src/protocol.ts";
import { diagnosticOperationId } from "../../packages/server/src/diagnostic-operation.ts";
import {
  activate,
  chooseWorkspace,
  closeSessionModelRow,
  modelRow,
  newChatContext,
  openModelRow,
  openRecent,
  openSessionModelRow,
  pickModel,
  revealByTouch,
  selectModel,
  sessionModelButton,
  sessionModels,
} from "./chat-browser.ts";
import { e2ePaths, e2eWebOrigin } from "./runtime.ts";
import { expectSessionStatus, sessionStatusTrigger } from "./session-status-browser.ts";

const defaultModel = "zcode-chat";
const model = "zcode-agent";
const childModel = "zcode-child";
const child = "task";
const parentPrompt = "E2E delegate to child.";
const parentReply = "VidaiMock E2E agent finished.";
const parentReasoning = "I will read the parent fixture before writing and delegating.";
const parentDraft = "Unsent parent draft stays with the main agent.";
const childReply = "VidaiMock E2E child finished.";
const childReasoning = "I will read the child fixture before replying.";
const secondReply = "VidaiMock E2E second child finished.";
const secondReasoning = "I will use the separate second child fixture.";
const followupPrompt = "E2E follow up with child.";
const followupReply = "VidaiMock E2E child follow-up.";
const secondAssignment = "E2E second child assignment.";
const failedAssignment = "E2E failed child assignment.";
const cancelledAssignment = "E2E cancelled child assignment.";
const outcomesPrompt = "E2E recover child outcomes.";
const outcomesReply = "VidaiMock E2E child outcomes verified.";

type JournalMessage = { role: string; text: string };
type JournalEntry = {
  type: string;
  id?: string;
  cwd?: string;
  thinkingLevel?: string;
  message?: {
    role: string;
    attribution?: string;
    stopReason?: string;
    model?: string;
    duration?: number;
    usage?: { output: number };
    toolCallId?: string;
    details?: { results?: { id: string }[] };
    content: string | { type: string; text?: string }[];
  };
};

async function journalEntries(file: string): Promise<JournalEntry[]> {
  const text = await readFile(toNamespacedPath(file), "utf8");
  return text
    .trimEnd()
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as JournalEntry);
}

function assistantModels(entries: readonly JournalEntry[]) {
  return new Set(
    entries.flatMap(({ message }) => (message?.role === "assistant" ? [message.model] : [])),
  );
}

function journalText(content: NonNullable<JournalEntry["message"]>["content"]) {
  return typeof content === "string"
    ? content
    : content
        .filter((block) => block.type === "text")
        .map((block) => block.text)
        .join("");
}

async function journalMessages(file: string): Promise<JournalMessage[]> {
  const messages: JournalMessage[] = [];
  for (const { type, message } of await journalEntries(file)) {
    if (type !== "message" || !message || !["user", "assistant"].includes(message.role)) continue;
    messages.push({ role: message.role, text: journalText(message.content) });
  }
  return messages;
}

function childAssignment(timeline: Locator, assignment: string) {
  return timeline
    .locator("[data-v4-user-input-bubble]")
    .getByText(`Complete assignment thoroughly: ${assignment}`, { exact: true });
}

async function expandAssignments(
  timeline: Locator,
  isMobile: boolean,
  label = /^2 个子代理 · 2 个已完成$/,
) {
  const group = timeline.getByRole("button", { name: label });
  await expect(group).toHaveAttribute("aria-expanded", "false");
  await activateInScroll(timeline, group, isMobile);
  await expect(group).toHaveAttribute("aria-expanded", "true");
}

function pairedTaskStatus(card: Locator, status: "执行失败" | "已停止" | "已执行") {
  return card.getByText(new RegExp(`^(?:.+ · )?task · ${status}(?: · .+)?$`, "u"));
}

function pairedTaskResult(card: Locator, reply: string) {
  return card.getByText(`结果: ${reply}`, { exact: true });
}

function childJournalDirectory(parentJournal: string) {
  return parentJournal.slice(0, -".jsonl".length);
}

async function childJournalForResult(parentJournal: string, toolCallId: string) {
  const result = (await journalEntries(parentJournal)).find(
    ({ message }) => message?.role === "toolResult" && message.toolCallId === toolCallId,
  )?.message?.details?.results;
  expect(result, `Expected a single native child result for ${toolCallId}`).toEqual([
    expect.objectContaining({ id: expect.any(String) }),
  ]);
  return join(childJournalDirectory(parentJournal), `${result![0]!.id}.jsonl`);
}

async function childJournalForAssignment(parentJournal: string, assignment: string) {
  const directory = childJournalDirectory(parentJournal);
  const matches: string[] = [];
  await expect
    .poll(
      async () => {
        matches.length = 0;
        const entries = await readdir(toNamespacedPath(directory), { withFileTypes: true }).catch(
          (error: unknown) => {
            if (error instanceof Error && "code" in error && error.code === "ENOENT") return [];
            throw error;
          },
        );
        for (const entry of entries) {
          if (!entry.isFile() || !entry.name.endsWith(".jsonl")) continue;
          const file = join(directory, entry.name);
          const firstUserMessage = (await journalMessages(file)).find(
            ({ role }) => role === "user",
          );
          if (firstUserMessage?.text.endsWith(assignment)) matches.push(file);
        }
        return matches.length;
      },
      { message: `Expected one native child journal for ${assignment}` },
    )
    .toBe(1);
  return matches[0]!;
}

async function findParentJournal(sessions: string, workspace: string, prompt?: string) {
  const files: string[] = [];
  for (const bucket of await readdir(toNamespacedPath(sessions), { withFileTypes: true })) {
    if (!bucket.isDirectory()) continue;
    const dir = join(sessions, bucket.name);
    for (const entry of await readdir(toNamespacedPath(dir), { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith(".jsonl")) continue;
      const file = join(dir, entry.name);
      const entries = await journalEntries(file);
      const matchesTurn =
        !prompt ||
        entries.some(
          ({ message }) =>
            message?.role === "user" &&
            (typeof message.content === "string"
              ? message.content === prompt
              : message.content.some(({ type, text }) => type === "text" && text === prompt)),
        );
      if (
        matchesTurn &&
        entries.some(({ type, cwd }) => type === "session" && cwd && !relative(workspace, cwd))
      ) {
        files.push(file);
      }
    }
  }
  expect(files, `Expected one native parent journal for ${workspace}`).toHaveLength(1);
  return files[0]!;
}

async function createTaskWorkspace(root: string) {
  const workspace = await realpath(await mkdtemp(join(root, "task-")));
  await Promise.all(
    ["parent-tool.txt", "child-tool.txt", "child-second-tool.txt"].map((file) =>
      copyFile(join(root, file), join(workspace, file)),
    ),
  );
  return workspace;
}

async function seedPagedTask(
  workspace: string,
  lastPrompt: string,
  childFile?: string,
  prompt = parentPrompt,
) {
  const { configRoot, home } = e2ePaths("yellow");
  // The SDK snapshots its directory resolver on first import, including in other specs.
  const script = fileURLToPath(new URL("./chat-paged-task-seed.ts", import.meta.url));
  const child = Bun.spawn(
    [
      process.execPath,
      "--no-env-file",
      script,
      workspace,
      prompt,
      lastPrompt,
      ...(childFile ? [childFile] : []),
    ],
    {
      env: {
        ...process.env,
        HOME: home,
        USERPROFILE: home,
        APPDATA: join(home, "AppData", "Roaming"),
        LOCALAPPDATA: join(home, "AppData", "Local"),
        OMP_CONFIG_ROOT: configRoot,
      },
      signal: AbortSignal.timeout(45_000),
      stdin: "ignore",
      stdout: "ignore",
      stderr: "inherit",
    },
  );
  const exitCode = await child.exited;
  if (exitCode !== 0) throw new Error(`原生 Task 历史种子进程失败（退出码 ${exitCode}）。`);
}

async function expectTaskOutputs(workspace: string) {
  for (const [file, contents] of [
    ["parent-agent-output.txt", "E2E_PARENT_AGENT_WROTE\n"],
    ["child-agent-output.txt", "E2E_FIRST_CHILD_WROTE\n"],
    ["child-second-agent-output.txt", "E2E_SECOND_CHILD_WROTE\n"],
  ] as const) {
    expect(await readFile(join(workspace, file), "utf8"), file).toBe(contents);
  }
}

function recentWorkspace(page: Page, workspace: string) {
  const heading = page.getByRole("heading", {
    name: workspace,
    level: 3,
    exact: true,
    includeHidden: true,
  });
  return page
    .getByRole("navigation", { name: "最近会话", exact: true, includeHidden: true })
    .locator("section")
    .filter({ has: heading });
}

function recentConversation(page: Page, workspace: string, title: string) {
  return recentWorkspace(page, workspace).getByRole("button", {
    name: title,
    exact: true,
    includeHidden: true,
  });
}

async function activateInScroll(
  container: Locator,
  control: Locator,
  isMobile: boolean,
  axis?: "vertical" | "horizontal",
) {
  if (isMobile) await revealByTouch(container, control, axis);
  await activate(control, isMobile);
}

function activateRecent(page: Page, control: Locator, isMobile: boolean) {
  return activateInScroll(
    page.getByRole("navigation", { name: "最近会话", exact: true }),
    control,
    isMobile,
  );
}

function taskChat(page: Page, isMobile: boolean, workspace: string) {
  const main = page.getByRole("main");
  const timeline = main.getByTestId("v4-timeline");
  const agents = main.getByRole("group", { name: "代理对话", exact: true });
  return {
    main,
    timeline,
    agents,
    agent: (name: string) => agentButton(agents, name),
    line: (text: string) => timeline.getByText(text, { exact: true }),
    parentInput: main.getByRole("textbox", { name: "消息内容", exact: true }),
    childInput: main.getByRole("textbox", { name: "发给：task", exact: true }),
    sendChild: main.getByRole("button", { name: "发送给task", exact: true }),
    stop: main.getByRole("button", { name: "停止当前任务", exact: true }),
    async sendParent(text: string) {
      await main.getByRole("textbox", { name: "消息内容", exact: true }).fill(text);
      await activate(main.getByRole("button", { name: "发送消息", exact: true }), isMobile);
    },
    async reopen(title: string) {
      await openRecent(page, isMobile);
      await activateRecent(page, recentConversation(page, workspace, title), isMobile);
    },
  };
}

type ChildInput = Parameters<WebChatAgent["sendConversationSubagentTextV4"]>[0];
type ReceiptQuery = Parameters<WebChatAgent["queryConversationCommandsV4"]>[0];

function rpcFrame(message: string | Buffer) {
  if (
    typeof message === "string" ||
    message.length <= HEADER_SIZE ||
    message[0] !== ProtocolMessageType.Regular ||
    message.readUInt32BE(9) !== message.length - HEADER_SIZE
  )
    return;
  const reader = new BufferReader(VSBuffer.wrap(message.subarray(HEADER_SIZE)));
  const [tag, id, , method] = deserialize(reader) as [number, number, string?, string?];
  return { tag, id, method, reader };
}

async function openTaskProtocol(
  clientId: string,
  signal: AbortSignal,
  entry: "chat" | "aireq" = "chat",
) {
  const url = new URL(entry === "chat" ? "/ws/chat" : "/ws", e2eWebOrigin("yellow"));
  url.protocol = "ws:";
  url.searchParams.set("clientId", clientId);
  if (entry === "aireq") url.searchParams.set("employeeId", "a00000001");
  const { agent } = await connectWebChatAgent(url.toString(), { signal });
  const hello = await agent.helloConversationV4();
  await agent.initializeConversationV4({
    kind: "clientHello",
    protocolVersion: hello.protocolVersion,
    clientId,
  });
  return agent;
}

function agentMenu(strip: Locator) {
  return strip.page().getByRole("dialog", { name: "代理对话", exact: true });
}
function agentButton(strip: Locator, name: string | RegExp) {
  const option = { name: typeof name === "string" ? new RegExp("^" + name + "(?: ·|$)") : name };
  return strip.getByRole("button", option).or(agentMenu(strip).getByRole("button", option));
}
async function openAgents(strip: Locator, mobile: boolean) {
  const toggle = strip.locator('button[aria-haspopup="dialog"]');
  if ((await toggle.isVisible()) && !(await agentMenu(strip).isVisible())) {
    await activate(toggle, mobile);
    await expect(agentMenu(strip)).toBeVisible();
  }
}
async function chooseAgent(strip: Locator, button: Locator, mobile: boolean) {
  await expect(strip).toBeVisible();
  if (await strip.locator('button[aria-expanded="false"]').count())
    await expect(agentMenu(strip)).toBeHidden();
  if (!(await button.isVisible())) await openAgents(strip, mobile);
  await activate(button, mobile);
  await expect(agentMenu(strip)).toBeHidden();
}

test("个人 Chat 同一模型从高档恢复 OMP 默认档，原生子会话仍可追问 @desktop-chat-layout", async ({
  page,
  isMobile,
}) => {
  test.setTimeout(60_000);
  const paths = e2ePaths("yellow");
  const workspace = await createTaskWorkspace(paths.workspace);
  await page.goto("/chat");
  await chooseWorkspace(page, isMobile, workspace);
  const chat = taskChat(page, isMobile, workspace);
  await selectModel(page, isMobile, model);
  const picker = await openSessionModelRow(page, isMobile);
  const high = picker
    .getByRole("group", { name: "思考强度" })
    .getByRole("button", { name: "高", exact: true });
  await activate(high, isMobile);
  await expect(high).toHaveAttribute("aria-pressed", "true");
  await closeSessionModelRow(picker, isMobile);
  await chat.sendParent(parentPrompt);
  // 验证宿主仍有可追问的 OMP 父实例，不依赖子代理任务的回复措辞或派发数量。
  const firstChild = chat.agents.getByRole("button", { name: /^task(?: 1)? · 已执行 ·/ });
  await expect(firstChild).toBeVisible({ timeout: 30_000 });
  // 首个子任务结束不代表主回合结束：同一场景还会派发一个持续 8 秒的子任务。
  // 先核对主代理的最终回复，再检查停止按钮和下一轮模型配置。
  await expect(chat.line(parentReply)).toBeVisible({ timeout: 30_000 });
  await expect(chat.stop).toBeHidden();
  await firstChild.click();
  await expect(chat.childInput).toBeEditable();
  await chat.agent("主代理").click();

  const journal = await findParentJournal(paths.agentSessions, workspace, parentPrompt);
  const lastEffort = async () =>
    (await journalEntries(journal)).findLast(({ type }) => type === "thinking_level_change")
      ?.thinkingLevel;
  await expect.poll(lastEffort).toBe("high");
  await openSessionModelRow(page, isMobile);
  await activate(picker.getByRole("button", { name: "默认思考档位", exact: true }), isMobile);
  await expect(high).toHaveAttribute("aria-pressed", "false");
  await expect(picker.getByRole("button", { name: "恢复默认模型", exact: true })).toBeVisible();
  await closeSessionModelRow(picker, isMobile);
  await expect(sessionModelButton(page)).toContainText(model);
  await chat.sendParent("默认档继续同一讨论");
  await expect(chat.line("VidaiMock E2E response.")).toBeVisible();
  await expect(chat.stop).toBeHidden();
  await expect.poll(lastEffort).toBe("medium");
  await firstChild.click();
  await expect(chat.childInput).toBeEditable();
});

test("主代理与两个真实子代理独立执行、实时切换并在已完成子对话中追问", async ({
  page,
  isMobile,
  viewport,
}) => {
  test.setTimeout(90_000);
  const paths = e2ePaths("yellow");
  const workspace = await createTaskWorkspace(paths.workspace);
  if (!viewport) throw new Error("The Chat project must provide its initial viewport.");
  await page.goto("/chat");
  await chooseWorkspace(page, isMobile, workspace);

  const chat = page.getByRole("main");
  const timeline = chat.getByTestId("v4-timeline");
  const line = (text: string) => timeline.getByText(text, { exact: true });
  const followupRow = timeline
    .locator("[data-v4-user-input-bubble]")
    .getByText(followupPrompt, { exact: true });
  const parentComposer = chat.getByRole("textbox", { name: "消息内容", exact: true });
  const agentStrip = chat.getByRole("group", { name: "代理对话", exact: true });
  const selectAgent = (button: Locator) => chooseAgent(agentStrip, button, isMobile);
  const parentAgent = agentButton(agentStrip, "主代理");
  const firstChildDone = agentButton(agentStrip, "task 1 · 已执行");
  const secondChildRunning = agentButton(agentStrip, "task 2 · 执行中");
  const secondChildDone = agentButton(agentStrip, "task 2 · 已执行");
  const stripButtons = agentStrip.getByRole("button");
  const work = timeline.getByRole("button", { name: /^工作过程(?: · |$)/ });
  const thought = timeline.getByRole("button", { name: /^思考 持续了/ });
  const expectToolRecords = async (
    readStage: string,
    writeStage: string,
    paths?: { read?: string; write?: string },
  ) => {
    const block = (stage: string) => timeline.getByTestId(`chat-tool-call-block-e2e-${stage}`);
    const read = block(readStage);
    const write = block(writeStage);
    // 原生文件路径存在时显示文件名；「read」只用于没有路径的回退状态。
    await expect(read.getByText(paths?.read ?? "read", { exact: true })).toBeVisible();
    // The status labels collapse at narrow widths, but the write disclosure stays usable.
    await expect(write.getByRole("button", { name: /^(?:展开|收起)工具详情$/ })).toBeVisible();
    if (paths?.write) await expect(write.getByText(paths.write, { exact: true })).toBeVisible();
    const readStatus = expect(read.getByText("已读取", { exact: true }));
    const writeStatus = expect(write.getByText("已写入", { exact: true }));
    if (isMobile) {
      await readStatus.toBeAttached();
      await writeStatus.toBeAttached();
    } else {
      await readStatus.toBeVisible();
      await writeStatus.toBeVisible();
    }
  };
  const openDisclosure = async (trigger: Locator) => {
    await activateInScroll(timeline, trigger, isMobile);
    await expect(trigger).toHaveAttribute("aria-expanded", "true");
    if (!isMobile) return;
    // 外层展开动画会触发时间线贴底；相邻两帧坐标短暂相同并不代表下一次触点稳定。
    await trigger.evaluate(async (trigger) => {
      const content = document.getElementById(trigger.getAttribute("aria-controls")!);
      await Promise.allSettled(content!.getAnimations().map((animation) => animation.finished));
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      );
    });
  };
  const openToolGroup = () =>
    openDisclosure(timeline.getByRole("button", { name: /^(?:已)?查阅 [12] 项(?:，|$)/ }));
  const childComposer = chat.getByRole("textbox", { name: `发给：${child}`, exact: true });

  await expect(chat.getByRole("heading", { name: "新会话", exact: true })).toBeVisible();
  await expect(agentStrip).toHaveCount(0);
  const modelPicker = sessionModelButton(page);
  const roleDialog = sessionModels(page);
  const taskRole = modelRow(roleDialog, "task");
  const slowRole = modelRow(roleDialog, "slow");
  const overridden = (row: Locator) => row.getByRole("img", { name: "本次会话已修改" });
  await activate(modelPicker, isMobile);
  await expect(modelRow(roleDialog, "default")).toContainText(defaultModel);
  await expect(taskRole).toContainText("zcode-child");
  await expect(overridden(taskRole)).toHaveCount(0);
  const taskPicker = await openModelRow(roleDialog, isMobile, "task");
  // 选用区别于继承高档的真实覆盖，才能验证切换或重开后仍保留配置。
  const low = taskPicker
    .getByRole("group", { name: "思考强度" })
    .getByRole("button", { name: "低", exact: true });
  await activate(low, isMobile);
  await expect(low).toHaveAttribute("aria-pressed", "true");
  await closeSessionModelRow(taskPicker, isMobile);

  await parentComposer.fill(parentPrompt);
  await activate(chat.getByRole("button", { name: "发送消息", exact: true }), isMobile);
  await expect(line(parentPrompt)).toBeVisible();
  // A later real assignment must move ahead of its earlier, already completed sibling.
  if (isMobile) {
    await expect(stripButtons.last()).toHaveAccessibleName("子代理 2", { timeout: 45000 });
    await openAgents(agentStrip, true);
  }
  await expect(secondChildRunning).toBeVisible({ timeout: 45000 });
  const children = isMobile ? agentMenu(agentStrip).getByRole("button") : stripButtons;
  await expect(children.nth(isMobile ? 0 : 1)).toHaveAccessibleName(/^task 2 · 执行中/);
  await expect(children.nth(isMobile ? 1 : 2)).toHaveAccessibleName(
    /^task 1 · 已执行 .*zcode-child/,
  );
  await expect(parentAgent).toHaveAttribute("aria-pressed", "true");
  if (isMobile) {
    await page.keyboard.press("Escape");
    await expect(agentMenu(agentStrip)).toBeHidden();
  }
  const composerShell = chat.locator("[data-composer-shell]:visible");
  const runningParentHeight = (await composerShell.boundingBox())!.height;
  await parentComposer.fill(parentDraft);

  await selectAgent(secondChildRunning);
  await expect(secondChildRunning).toContainText(childModel);
  await expect(secondChildRunning).toHaveAttribute("aria-pressed", "true");
  await expect(childComposer).toBeEditable();
  await expect(chat.getByText(`发给：${child}`, { exact: true })).toBeHidden();
  await expect
    .poll(async () => (await composerShell.boundingBox())?.height)
    .toBe(runningParentHeight);
  await openToolGroup();
  await activateInScroll(timeline, thought, isMobile);
  await expect(thought).toHaveAttribute("aria-expanded", "true");
  await expect(line(secondReasoning)).toBeVisible();
  await expectToolRecords("child-second-read", "child-second-write", {
    read: "child-second-tool.txt",
  });
  // The provider controls the active interval; a UI that only loads completed child logs fails here.
  await expect(secondChildRunning).toHaveAttribute("aria-pressed", "true");
  await expect(line(secondReply)).toBeHidden();
  await expect(line(parentPrompt)).toBeHidden();
  await expect(line(childReply)).toBeHidden();

  await expect(line(secondReply)).toBeVisible({ timeout: 30_000 });
  await expect(secondChildDone).toHaveAttribute("aria-pressed", "true");
  await expect(stripButtons.nth(1)).toHaveAccessibleName(/^task 2 · 已执行/);
  await selectAgent(parentAgent);
  await expect(line(parentReply)).toBeVisible({ timeout: 30_000 });
  await expect(chat.getByRole("button", { name: "停止当前任务", exact: true })).toBeHidden();
  await expect(parentComposer).toHaveText(parentDraft);
  await activate(modelPicker, isMobile);
  await expect(taskRole).toContainText("zcode-child");
  await expect(overridden(taskRole)).toBeVisible();
  const slowPicker = await openModelRow(roleDialog, isMobile, "slow");
  await pickModel(slowPicker, isMobile, "zcode-tools");
  await closeSessionModelRow(slowPicker, isMobile);
  await expectSessionStatus(page, chat, isMobile, { model: defaultModel, context: "known" });
  await openDisclosure(work);
  await openToolGroup();
  await activateInScroll(timeline, thought, isMobile);
  await expect(thought).toHaveAttribute("aria-expanded", "true");
  await expect(line(parentReasoning)).toBeVisible();
  await expectToolRecords("agent-read", "agent-write", {
    read: "parent-tool.txt",
    write: "parent-agent-output.txt",
  });
  await expect(timeline.getByTestId("chat-tool-call-block-e2e-agent-task")).toBeHidden();
  await expandAssignments(timeline, isMobile);
  await expect(
    timeline
      .getByTestId(/^chat-tool-call-block-/)
      .filter({ has: page.getByText("Task", { exact: true }) }),
  ).toHaveCount(2);

  // Replies require actual tool results; verify the actual writes independently of the UI and provider.
  await expectTaskOutputs(workspace);

  await selectAgent(firstChildDone);
  await expect(firstChildDone).toHaveAttribute("aria-pressed", "true");
  await expect(line(childReply)).toBeVisible();
  // Child transcripts have their own model messages, but no independent live usage snapshot.
  await expectSessionStatus(page, chat, isMobile, { context: "absent" });
  await expect(line(secondReply)).toBeHidden();
  await openDisclosure(work);
  await openToolGroup();
  await activateInScroll(timeline, thought, isMobile);
  await expect(thought).toHaveAttribute("aria-expanded", "true");
  await expect(line(childReasoning)).toBeVisible();
  await expectToolRecords("child-read", "child-write", {
    read: "child-tool.txt",
  });
  await expect(line(parentReply)).toBeHidden();

  const parentJournal = await findParentJournal(paths.agentSessions, workspace);
  const originalParentInput = (await journalMessages(parentJournal)).filter(
    ({ role }) => role === "user",
  );
  expect(originalParentInput).toEqual([{ role: "user", text: parentPrompt }]);
  const childJournalDir = childJournalDirectory(parentJournal);
  const childJournals = await Promise.all(
    (await readdir(toNamespacedPath(childJournalDir), { withFileTypes: true }))
      .filter((entry) => entry.isFile() && entry.name.endsWith(".jsonl"))
      .map(async (entry) => {
        const file = join(childJournalDir, entry.name);
        return { file, messages: await journalMessages(file) };
      }),
  );
  // VidaiMock's stream splitter can leave trailing whitespace in the raw native reply.
  const firstJournal = childJournals.find(({ messages }) =>
    messages.some(({ role, text }) => role === "assistant" && text.trimEnd() === childReply),
  );
  const secondJournal = childJournals.find(({ messages }) =>
    messages.some(({ role, text }) => role === "assistant" && text.trimEnd() === secondReply),
  );
  if (!firstJournal || !secondJournal || firstJournal.file === secondJournal.file)
    throw new Error("Expected distinct native journals with the original child replies");
  expect(assistantModels(await journalEntries(parentJournal))).toEqual(new Set([defaultModel]));
  expect(assistantModels(await journalEntries(firstJournal.file))).toEqual(new Set([childModel]));

  await expect(
    childComposer,
    "真实 OMP 必须通过 session.promptSubagent 允许向已完成的原子对话发送追问。",
  ).toBeEditable();
  await activate(childComposer, isMobile);
  const slashPanel = chat.locator('[data-trigger="/"]');
  await page.keyboard.insertText("/");
  await expect(childComposer).toHaveText("/");
  await expect(slashPanel).toBeHidden();
  await selectAgent(parentAgent);
  await expect(parentComposer).toHaveText(parentDraft);
  await selectAgent(firstChildDone);
  await expect(childComposer).toHaveText("/");
  await childComposer.fill(followupPrompt);
  await selectAgent(parentAgent);
  await expect(parentComposer).toHaveText(parentDraft);
  await selectAgent(secondChildDone);
  await expect(line(secondReply)).toBeVisible();
  await expect(childComposer).toHaveText("");
  await selectAgent(firstChildDone);
  await expect(childComposer).toHaveText(followupPrompt);
  await expect(followupRow).toBeHidden();
  await activate(chat.getByRole("button", { name: `发送给${child}`, exact: true }), isMobile);
  await expect(followupRow).toBeVisible();
  await expect(line(followupReply)).toBeVisible({ timeout: 15_000 });
  await expect
    .poll(async () =>
      (await journalMessages(firstJournal.file))
        .filter(({ text }) => text.trim())
        .slice(-2)
        .map(({ role, text }) => ({
          role,
          text: role === "assistant" ? text.trimEnd() : text,
        })),
    )
    .toEqual([
      { role: "user", text: followupPrompt },
      { role: "assistant", text: followupReply },
    ]);
  // Native callbacks may enrich the parent log, but the child's input must stay in its own turn.
  expect((await journalMessages(parentJournal)).filter(({ role }) => role === "user")).toEqual(
    originalParentInput,
  );
  expect(await journalMessages(secondJournal.file)).toEqual(secondJournal.messages);

  await selectAgent(parentAgent);
  await expect(parentAgent).toHaveAttribute("aria-pressed", "true");
  await expect(parentComposer).toHaveText(parentDraft);
  await expect(childComposer).toBeHidden();
  await expect(line(parentPrompt)).toBeVisible();
  await expect(line(parentReply)).toBeVisible();
  await expect(followupRow).toBeHidden();
  await expect(line(followupReply)).toBeHidden();
  await expect(chat.getByRole("button", { name: "停止当前任务", exact: true })).toBeHidden();
  await expectSessionStatus(page, chat, isMobile, { model: defaultModel, context: "known" });

  if (!isMobile) {
    await page.setViewportSize({ width: 460, height: 700 });
    await expect(stripButtons.last()).toHaveAccessibleName("其余 1 个");
    await expect(stripButtons.nth(1)).toContainText(childModel);
    await openAgents(agentStrip, false);
    await expect(agentMenu(agentStrip).getByRole("button")).toHaveCount(1);
    await expect(agentMenu(agentStrip).getByRole("button")).toContainText(childModel);
    await page.keyboard.press("Escape");
    await expect(agentMenu(agentStrip)).toBeHidden();
    await expect(parentComposer).toHaveText(parentDraft);
  }
  await page.setViewportSize({ width: 320, height: 640 });
  await expect(agentStrip).toBeVisible();
  await expect(stripButtons).toHaveCount(2);
  await selectAgent(secondChildDone);
  await expect(line(secondReply)).toBeVisible();
  await expect(line(followupReply)).toBeHidden();
  await selectAgent(parentAgent);
  await expect(parentComposer).toHaveText(parentDraft);
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
    .toBeLessThanOrEqual(320);

  expect(await agentStrip.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await openAgents(agentStrip, isMobile);
  await expect(agentMenu(agentStrip).getByRole("button")).toHaveCount(2);
  await page.keyboard.press("Escape");
  await expect(agentMenu(agentStrip)).toBeHidden();
  await expect(parentAgent).toHaveAttribute("aria-pressed", "true");
  await selectAgent(secondChildDone);
  await expect(secondChildDone).toHaveAttribute("aria-pressed", "true");
  await expect(line(secondReply)).toBeVisible();

  await page.setViewportSize(viewport);
  let reopenedUsage: SessionUsageState | undefined;
  await page.routeWebSocket(
    (url) => url.pathname === "/ws/chat",
    (socket) => {
      const server = socket.connectToServer();
      let parentTopic: string | undefined;
      server.onMessage((message) => {
        const rpc = rpcFrame(message);
        if (rpc?.tag === ResponseType.EventFire) {
          const wire = conversationTopicWireFrameSchema.safeParse(deserialize(rpc.reader));
          if (wire.success && wire.data.kind === "complete") {
            const {
              topic,
              frame: { payload },
            } = wire.data;
            if (payload.kind === "snapshot" && payload.snapshot.meta.title === parentPrompt) {
              parentTopic = topic;
              reopenedUsage = payload.snapshot.usage;
            } else if (topic === parentTopic && payload.kind === "deltas") {
              for (const delta of payload.deltas) {
                if (delta.op === "state.updated" && delta.patch.usage)
                  reopenedUsage = delta.patch.usage;
              }
            }
          }
        }
        socket.send(message);
      });
    },
  );
  await page.reload();
  await expect(chat.getByRole("heading", { name: "新会话", exact: true })).toBeVisible();
  await activate(modelPicker, isMobile);
  await expect(slowRole).toContainText("zcode-requirements");
  await expect(overridden(slowRole)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await openRecent(page, isMobile);
  const original = recentConversation(page, workspace, parentPrompt);
  await activateRecent(page, original, isMobile);
  await expect(original).toHaveAttribute("aria-current", "true");
  await expect(parentAgent).toHaveAttribute("aria-pressed", "true");
  await expect(line(parentReply)).toBeVisible();
  await expect(line(followupReply)).toBeHidden();
  await activate(modelPicker, isMobile);
  await expect(slowRole).toContainText("zcode-tools");
  await expect(overridden(slowRole)).toBeVisible();
  const reopenedSlowPicker = await openModelRow(roleDialog, isMobile, "slow");
  await activate(
    reopenedSlowPicker.getByRole("button", { name: "恢复默认模型", exact: true }),
    isMobile,
  );
  await activate(reopenedSlowPicker.getByRole("button", { name: "返回", exact: true }), isMobile);
  await expect(slowRole).toContainText("zcode-requirements");
  await expect(overridden(slowRole)).toHaveCount(0);
  await expect(overridden(taskRole)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect
    .poll(() => reopenedUsage, { message: "Reopened parent usage snapshot" })
    .toBeDefined();
  const contextWindow = reopenedUsage!.contextWindow;
  await expectSessionStatus(page, chat, isMobile, {
    model: defaultModel,
    context:
      contextWindow?.usedTokens != null && contextWindow.maxTokens != null ? "known" : "unknown",
  });
  await selectAgent(firstChildDone);
  await expect(firstChildDone).toContainText(childModel);
  await expect(line(childReply)).toBeVisible();
  await expectSessionStatus(page, chat, isMobile, { context: "absent" });
  await expect(followupRow).toBeVisible();
  await expect(line(followupReply)).toBeVisible();
  await expect(line(parentReply)).toBeHidden();
  await selectAgent(secondChildDone);
  await expect(line(secondReply)).toBeVisible();
  await expect(line(followupReply)).toBeHidden();
});

test("真实失败、停止、完成和执行中的子代理按分配稳定排序，重开时 Task 与子摘要仍配对", async ({
  page,
  browser,
  isMobile,
}, testInfo) => {
  test.setTimeout(90_000);
  const paths = e2ePaths("yellow");
  const workspace = await createTaskWorkspace(paths.workspace);
  const prompt = "E2E mix child outcomes.";
  const reply = "VidaiMock E2E mixed child outcomes verified.";
  const active = "task 4 · 执行中";
  const settled = ["task 1 · 执行失败", "task 2 · 已停止", "task 3 · 已执行", "task 4 · 已执行"];
  const main = page.getByRole("main");
  const chat = main.getByTestId("v4-timeline");
  const agents = main.getByRole("group", { name: "代理对话", exact: true });
  const agent = (name: string) => agentButton(agents, name);
  const expectOrder = async (names: string[]) => {
    // SDK 分配名长度可变，宽屏也可能将末项收进菜单。
    const direct = agents.getByRole("button").and(agents.locator("button:not([aria-haspopup])"));
    await expect(direct.first()).toHaveAccessibleName("主代理");
    // 切换子会话后的模型和活动状态都会令代理栏重新测量，按当前可见入口取序。
    const toggle = agents.locator('button[aria-haspopup="dialog"]');
    if (await toggle.isVisible()) await openAgents(agents, isMobile);
    const count = await direct.count();
    if (count < names.length) {
      if (count > 1)
        await expect(toggle).toHaveAccessibleName("其余 " + (names.length - count) + " 个");
      await expect(agentMenu(agents).getByRole("button")).toHaveCount(names.length - count);
    }
    for (const [index, name] of names.entries()) {
      const button =
        index < count
          ? direct.nth(index)
          : agentMenu(agents)
              .getByRole("button")
              .nth(index - count);
      await expect(button).toHaveAccessibleName(new RegExp("^" + name + "(?: ·|$)"));
    }
    if (count > 1 && count < names.length) {
      await page.keyboard.press("Escape");
      await expect(agentMenu(agents)).toBeHidden();
    }
  };

  await page.goto("/chat");
  await chooseWorkspace(page, isMobile, workspace);
  await selectModel(page, isMobile, model);
  await main.getByRole("textbox", { name: "消息内容", exact: true }).fill(prompt);
  await activate(main.getByRole("button", { name: "发送消息", exact: true }), isMobile);
  if (isMobile) {
    await expect(agents.getByRole("button").last()).toHaveAccessibleName(/子代理 4/, {
      timeout: 45000,
    });
    await openAgents(agents, true);
  }
  await expect(agent(active)).toBeVisible({ timeout: 45_000 });
  await expectOrder(["主代理", active, ...settled.slice(0, 3)]);
  await activate(agent(active), isMobile);
  await expect(childAssignment(chat, secondAssignment)).toBeVisible();
  await expect(chat.getByText(secondReply, { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(agent(settled[3]!)).toHaveAttribute("aria-pressed", "true");
  if (isMobile) await openAgents(agents, true);
  await expectOrder(["主代理", settled[3]!, ...settled.slice(0, 3)]);
  if (isMobile) {
    const original = page.viewportSize()!;
    await page.setViewportSize({ width: 320, height: 320 });
    const panel = agentMenu(agents);
    await expect
      .poll(() =>
        panel.evaluate(
          (el) => el.scrollHeight > el.clientHeight && el.scrollWidth === el.clientWidth,
        ),
      )
      .toBe(true);
    const last = panel.getByRole("button").last();
    await revealByTouch(panel, last);
    await expect(last).toBeInViewport({ ratio: 0.99 });
    await page.setViewportSize(original);
    await page.keyboard.press("Escape");
    await expect(agentMenu(agents)).toBeHidden();
  }
  await activate(agent("主代理"), isMobile);
  await expect(chat.getByText(reply, { exact: true })).toBeVisible();

  const independent = await newChatContext(browser, testInfo);
  try {
    const alternate = await independent.newPage();
    await alternate.goto("/chat");
    await openRecent(alternate, isMobile);
    await activateRecent(alternate, recentConversation(alternate, workspace, prompt), isMobile);
    const restored = alternate.getByTestId("v4-timeline");
    await expect(restored.getByText(reply, { exact: true })).toBeVisible();
    await activateInScroll(
      restored,
      restored.getByRole("button", { name: /^工作过程(?: · |$)/ }),
      isMobile,
    );
    await expandAssignments(
      restored,
      isMobile,
      /^4 个子代理 · 1 个失败 · 1 个已停止 · 2 个已完成$/,
    );
    const task = (stage: string) =>
      restored.getByTestId(`chat-tool-call-block-e2e-${stage}`).locator("..");
    for (const [stage, status, result] of [
      ["agent-recover-failed-task", "执行失败", undefined],
      ["agent-recover-cancelled-task", "已停止", undefined],
      ["agent-task", "已执行", childReply],
      ["agent-second-task", "已执行", secondReply],
    ] as const) {
      const paired = task(stage);
      await expect(paired.getByText("Task", { exact: true })).toBeVisible();
      await expect(pairedTaskStatus(paired, status)).toHaveCount(1);
      if (result) await expect(pairedTaskResult(paired, result)).toBeVisible();
    }
    const finishedAvatar = task("agent-second-task").locator("[data-subagent-avatar]");
    await expect(finishedAvatar).toHaveAttribute("data-expression", "happy");
    await expect(finishedAvatar.locator("[data-subagent-completion-badge]")).toBeAttached();
  } finally {
    await independent.close();
  }

  const parent = await findParentJournal(paths.agentSessions, workspace);
  const stoppedJournal = await childJournalForResult(parent, "e2e-agent-recover-cancelled-task");
  const unloaded = `${stoppedJournal}.offline`;
  const stopped = agent(settled[1]!);
  await chooseAgent(agents, stopped, isMobile);
  await expect(stopped).toHaveAttribute("aria-pressed", "true");
  await expect(childAssignment(chat, cancelledAssignment)).toBeVisible();
  // The last Task yield stopped; the live native child still accepts input.
  await expect(main.getByRole("textbox", { name: "发给：task", exact: true })).toBeEditable();

  // Keep the original parent's subscription alive; the independent browser reads a fresh roster.
  const unavailableContext = await newChatContext(browser, testInfo);
  try {
    const alternate = await unavailableContext.newPage();
    const reopened = taskChat(alternate, isMobile, workspace);
    await rename(toNamespacedPath(stoppedJournal), toNamespacedPath(unloaded));
    try {
      await alternate.goto("/chat");
      await reopened.reopen(prompt);
      await expect(reopened.line(reply)).toBeVisible();
      const unavailable = reopened.agent(settled[1]!);
      await chooseAgent(reopened.agents, unavailable, isMobile);
      await expect(unavailable).toHaveAttribute("aria-pressed", "true");
      await expect(reopened.line("此子代理的对话记录不可用。")).toBeVisible();
      await expect(childAssignment(reopened.timeline, cancelledAssignment)).toBeHidden();
      await expect(reopened.childInput).toBeVisible();
      await expect(reopened.childInput).not.toBeEditable();
      await expect(reopened.sendChild).toBeDisabled();
    } finally {
      await rename(toNamespacedPath(unloaded), toNamespacedPath(stoppedJournal));
    }
  } finally {
    await unavailableContext.close();
  }
});

test("真实子代理失败和取消的终态、原对话刷新后仍可恢复", async ({ page, isMobile }) => {
  test.setTimeout(90_000);
  const workspace = await realpath(
    await mkdtemp(join(e2ePaths("yellow").workspace, "task-outcomes-")),
  );
  await page.goto("/chat");
  await chooseWorkspace(page, isMobile, workspace);
  const chat = page.getByRole("main");
  const timeline = chat.getByTestId("v4-timeline");
  const group = chat.getByRole("group", { name: "代理对话", exact: true });
  const main = group.getByRole("button", { name: "主代理", exact: true });
  const failed = agentButton(group, `${child} 1 · 执行失败`);
  const cancelled = agentButton(group, `${child} 2 · 已停止`);
  const failedInput = childAssignment(timeline, failedAssignment);
  const cancelledInput = childAssignment(timeline, cancelledAssignment);
  const verified = timeline.getByText(outcomesReply, { exact: true });

  await selectModel(page, isMobile, model);
  await expect(chat.getByRole("button", { name: "模型", exact: true })).toContainText(model);
  await chat.getByRole("textbox", { name: "消息内容", exact: true }).fill(outcomesPrompt);
  await activate(chat.getByRole("button", { name: "发送消息", exact: true }), isMobile);
  // The provider only sends this parent reply after receiving both native Task results.
  await expect(verified).toBeVisible({ timeout: 60_000 });
  const turnId = await timeline.locator("[data-v4-turn-unit]").filter({ hasText: outcomesPrompt })
    .getAttribute("data-turn-id");
  expect(turnId).toBeTruthy();
  const logTurnId = diagnosticOperationId(turnId ?? undefined);
  await expect.poll(async () => {
    const log = await readFile(new URL("../../logs/warn_aireq.log", import.meta.url), "utf8");
    return log.split("\n").find((line) =>
      line.includes("[omp-task-results") && line.includes(`turnId: '${logTurnId}'`) &&
      line.includes("stage: 'task-result'") && line.includes("reason: 'invalidResult'"),
    ) ?? "";
  }).toMatch(/\[omp-task-results/);
  await openAgents(group, isMobile);
  await expect(failed).toBeVisible();
  await expect(cancelled).toBeVisible();
  const reason = chat.getByText("子代理返回的结果不符合任务要求。请核对输出格式后重新分配。", {
    exact: true,
  });
  await expect(chat.getByRole("button", { name: "停止当前任务", exact: true })).toBeHidden();
  await chooseAgent(group, failed, isMobile);
  await expect(reason).toBeVisible();
  await expect(failedInput).toBeVisible();

  await page.reload();
  await expect(chat.getByRole("heading", { name: "新会话", exact: true })).toBeVisible();
  await openRecent(page, isMobile);
  // 最近列表使用 OMP 的会话标题；未命名会话的标题可能是截断的首条消息。
  const original = recentWorkspace(page, workspace).getByRole("list").getByRole("button");
  await expect(original).toHaveCount(1);
  await activateRecent(page, original, isMobile);
  await expect(timeline.getByText(outcomesPrompt, { exact: true })).toBeVisible();
  await expect(verified).toBeVisible();
  await expect(main).toHaveAttribute("aria-pressed", "true");
  await chooseAgent(group, failed, isMobile);
  await expect(failed).toHaveAttribute("aria-pressed", "true");
  await expect(failedInput).toBeVisible();
  await expect(reason).toBeVisible();
  await expect(cancelledInput).toBeHidden();
  await chooseAgent(group, cancelled, isMobile);
  await expect(cancelled).toHaveAttribute("aria-pressed", "true");
  await expect(cancelledInput).toBeVisible();
  await expect(reason).toBeHidden();
  await expect(failedInput).toBeHidden();
  await expect(verified).toBeHidden();
});

test("子对话未知回执可确认结束，保留编辑且只在主动发送时使用新命令", async ({ page, isMobile }) => {
  test.setTimeout(60_000);
  const paths = e2ePaths("yellow");
  const workspace = await createTaskWorkspace(paths.workspace);
  const chat = taskChat(page, isMobile, workspace);
  const edited = "E2E next child assignment. This is my edited draft.";
  const sent: ChildInput[] = [];
  let delayed: { id: number; deliver: () => void } | undefined;
  let lateAck: WebCommandAck | undefined;
  let queryId: number | undefined;
  let lookup: WebCommandsQueryResult | undefined;

  await page.clock.install();
  await page.routeWebSocket(
    (url) => url.pathname === "/ws/chat",
    (socket) => {
      const server = socket.connectToServer();
      socket.onMessage((message) => {
        const frame = rpcFrame(message);
        if (frame?.tag === RequestType.Promise) {
          if (frame.method === "sendConversationSubagentTextV4") {
            const [request] = deserialize(frame.reader) as [ChildInput];
            sent.push(request);
            if (sent.length === 1) {
              // 延迟真实请求，先让服务端如实返回未知，再让原命令的实际回执迟到。
              delayed = { id: frame.id, deliver: () => server.send(message) };
              return;
            }
          } else if (frame.method === "queryConversationCommandsV4" && delayed) {
            const [request] = deserialize(frame.reader) as [ReceiptQuery];
            if (request.commands.some(({ commandId }) => commandId === sent[0]?.commandId)) {
              queryId = frame.id;
            }
          }
        }
        server.send(message);
      });
      server.onMessage((message) => {
        const frame = rpcFrame(message);
        if (frame?.tag === ResponseType.PromiseSuccess) {
          if (frame.id === delayed?.id) {
            lateAck = webCommandAckSchema.parse(deserialize(frame.reader));
          } else if (frame.id === queryId) {
            lookup = webCommandsQueryResultSchema.parse(deserialize(frame.reader));
          }
        }
        socket.send(message);
      });
    },
  );

  await page.goto("/chat");
  await chooseWorkspace(page, isMobile, workspace);
  await chat.sendParent(parentPrompt);
  await expect(chat.line(parentReply)).toBeVisible({ timeout: 45_000 });
  await chooseAgent(chat.agents, chat.agent("task 1 · 已执行"), isMobile);
  await expect(chat.line(childReply)).toBeVisible();
  await chat.childInput.fill(followupPrompt);
  await activate(chat.sendChild, isMobile);
  await expect.poll(() => sent.length).toBe(1);
  await page.clock.fastForward(PROTOCOL_V4_LIMITS.conversationQueryTimeoutMs);

  const status = chat.main.getByRole("status").filter({ hasText: "发送结果待确认，草稿已保留。" });
  const check = chat.main.getByRole("button", { name: "核对发送回执", exact: true });
  const end = chat.main.getByRole("button", { name: "结束核对", exact: true });
  await expect(status).toBeVisible();
  await activate(check, isMobile);
  const { sessionId, commandId } = sent[0]!;
  await expect
    .poll(() => lookup)
    .toEqual({
      results: [{ key: { sessionId, commandId }, result: "unknown" }],
    });
  await expect(status).toBeVisible();
  await chat.childInput.fill(edited);

  const confirm = page.getByRole("alertdialog", { name: "结束发送回执核对？" });
  await activate(end, isMobile);
  await expect(confirm).toContainText("原消息可能已送达，再次发送可能造成重复。");
  await activate(confirm.getByRole("button", { name: "取消", exact: true }), isMobile);
  await expect(confirm).toBeHidden();
  await expect(status).toBeVisible();
  await expect(chat.childInput).toHaveText(edited);
  await expect(chat.sendChild).toBeHidden();
  expect(sent).toHaveLength(1);

  await activate(end, isMobile);
  await activate(confirm.getByRole("button", { name: "确认结束核对", exact: true }), isMobile);
  await expect(confirm).toBeHidden();
  await expect(status).toBeHidden();
  await expect(chat.sendChild).toBeEnabled();
  await expect(chat.childInput).toHaveText(edited);
  expect(sent).toHaveLength(1);

  delayed!.deliver();
  await expect.poll(() => lateAck).toMatchObject({ commandId, status: "accepted" });
  const parentJournal = await findParentJournal(paths.agentSessions, workspace, parentPrompt);
  const childJournal = await childJournalForResult(parentJournal, "e2e-agent-task");
  await expect
    .poll(async () =>
      (await journalMessages(childJournal)).some(({ text }) => text === followupReply),
    )
    .toBe(true);
  await expect(chat.childInput).toHaveText(edited);
  await expect(check).toBeHidden();
  expect(sent).toHaveLength(1);

  await activate(chat.sendChild, isMobile);
  await expect(chat.childInput).toBeEmpty();
  expect(sent).toHaveLength(2);
  expect(sent[1]).toMatchObject({ text: edited, sessionId, agentId: sent[0]!.agentId });
  expect(sent[1]!.commandId).not.toBe(commandId);
  await expect(chat.line(edited)).toHaveCount(1);
});

test("独立浏览器续写原生子对话；回执丢失后仅查询，不重复发送或泄露给其他父会话和入口", async ({
  page,
  browser,
  isMobile,
}, testInfo) => {
  test.setTimeout(90_000);
  const paths = e2ePaths("yellow");
  const workspace = await createTaskWorkspace(paths.workspace);
  const original = taskChat(page, isMobile, workspace);
  const otherPrompt = "Chat E2E restore anonymous conversation 01";
  const otherReply = "VidaiMock E2E response.";
  let lateTopic: string | undefined;
  let lateSnapshot: { release(): void; model?: string; cacheRead: number } | undefined;
  const taskCallId = "e2e-agent-task";
  let omitted: { subscriptionId: string; toSeq: number } | undefined;
  let sawHigherWatermark = false;
  let recoveredTask = false;
  let recoverRequest: Parameters<WebChatAgent["resyncConversationV4"]>[0] | undefined;
  let creates = 0;
  await page.routeWebSocket(
    (url) => url.pathname === "/ws/chat",
    (socket) => {
      const server = socket.connectToServer();
      socket.onMessage((message) => {
        const rpc = rpcFrame(message);
        if (rpc?.tag === RequestType.Promise) {
          if (rpc.method === "resyncConversationV4") {
            const [params] = deserialize(rpc.reader) as [NonNullable<typeof recoverRequest>];
            if (params.subscriptionId === omitted?.subscriptionId) recoverRequest = params;
          } else if (rpc.method === "sendConversationCommandV4") {
            const [request] = deserialize(rpc.reader) as [{ envelope: { type: string } }];
            if (request.envelope.type === "createSession") creates++;
          }
        }
        server.send(message);
      });
      server.onMessage((message) => {
        const rpc = rpcFrame(message);
        if (rpc?.tag === ResponseType.EventFire) {
          const wire = conversationTopicWireFrameSchema.safeParse(deserialize(rpc.reader));
          if (wire.success && wire.data.kind === "complete") {
            const {
              frame: { payload, fromSeq, toSeq },
              subscriptionId,
              deliveryKind,
              topic,
            } = wire.data;
            if (payload.kind === "deltas" && deliveryKind === "online") {
              if (
                !omitted &&
                payload.deltas.some(
                  (delta) =>
                    (delta.op === "row.appended" || delta.op === "row.upserted") &&
                    delta.row.kind === "toolCall" &&
                    delta.row.toolCallId === taskCallId &&
                    delta.row.status === "success",
                )
              ) {
                // Omit exactly one genuine Task completion frame from the active subscription.
                omitted = { subscriptionId, toSeq };
                return;
              }
              if (omitted?.subscriptionId === subscriptionId && fromSeq >= omitted.toSeq)
                sawHigherWatermark = true;
            }
            if (payload.kind === "snapshot") {
              if (deliveryKind === "recovery" && subscriptionId === omitted?.subscriptionId) {
                recoveredTask ||= payload.snapshot.rows.window.some(
                  (row) =>
                    row.kind === "toolCall" &&
                    row.toolCallId === taskCallId &&
                    row.status === "success",
                );
              }
              if (topic === lateTopic) {
                // Hold the real old-session event only; other traffic travels normally.
                lateSnapshot = {
                  release: () => socket.send(message),
                  model: payload.snapshot.usage.activeModel?.modelId,
                  cacheRead: payload.snapshot.usage.cumulative.cacheReadTokens,
                };
                lateTopic = undefined;
                return;
              }
            }
          }
        }
        socket.send(message);
      });
    },
  );
  await page.goto("/chat");
  await chooseWorkspace(page, isMobile, workspace);
  await original.sendParent(parentPrompt);
  await expect(original.line(parentReply)).toBeVisible({ timeout: 45_000 });
  expect(omitted).toBeDefined();
  expect(sawHigherWatermark).toBe(true);
  expect(recoverRequest).toMatchObject({
    subscriptionId: omitted!.subscriptionId,
    base: null,
    forceSnapshot: true,
  });
  expect(recoveredTask).toBe(true);
  expect(creates).toBe(1);
  await activateInScroll(
    original.timeline,
    original.timeline.getByRole("button", { name: /^工作过程(?: · |$)/ }),
    isMobile,
  );
  await expandAssignments(original.timeline, isMobile);
  const recovered = original.timeline
    .getByTestId(`chat-tool-call-block-${taskCallId}`)
    .locator("..");
  await expect(recovered.getByText("Task", { exact: true })).toBeVisible();
  await expect(pairedTaskStatus(recovered, "已执行")).toHaveCount(1);
  await expect(pairedTaskResult(recovered, childReply)).toBeVisible();
  const parentJournal = await findParentJournal(paths.agentSessions, workspace, parentPrompt);
  const childJournal = await childJournalForResult(parentJournal, taskCallId);
  const siblingJournal = await childJournalForResult(parentJournal, "e2e-agent-second-task");
  const originalSibling = await journalMessages(siblingJournal);
  const originalFirst = original.agent("task 1 · 已执行");
  await chooseAgent(original.agents, originalFirst, isMobile);
  await expect(original.line(childReply)).toBeVisible();
  await expect(sessionStatusTrigger(original.main)).toBeHidden();
  const unsent = "This unsent draft belongs to the first browser only.";
  await original.childInput.fill(unsent, { timeout: 5_000 });

  const independent = await newChatContext(browser, testInfo);
  const lifetime = new AbortController();
  const reconnect = Promise.withResolvers<void>();
  const sent: ChildInput[] = [];
  const lookups: { request: ReceiptQuery; reconnected: boolean }[] = [];
  let lookupReply: WebCommandsQueryResult | undefined;
  const rejectedDraft = "This child draft is rejected before native delivery.";
  let rejectedReply: WebCommandAck | undefined;
  const missingJournal = `${childJournal}.offline`;
  let injectMissingJournal = false;
  let journalMove: Promise<void> | undefined;
  let lost: WebCommandAck | undefined;
  let clientId = "";
  try {
    const alternate = await independent.newPage();
    const second = taskChat(alternate, isMobile, workspace);
    await alternate.routeWebSocket(
      (url) => url.pathname === "/ws/chat",
      async (socket) => {
        clientId = new URL(socket.url()).searchParams.get("clientId")!;
        const reconnected = lost !== undefined;
        if (reconnected) await reconnect.promise;
        const server = socket.connectToServer();
        let submitId: number | undefined;
        let rejectedId: number | undefined;
        let lookupId: number | undefined;
        socket.onMessage(async (message) => {
          const frame = rpcFrame(message);
          if (frame?.tag === RequestType.Promise) {
            if (frame.method === "sendConversationSubagentTextV4") {
              const [request] = deserialize(frame.reader) as [ChildInput];
              if (request.text === rejectedDraft && injectMissingJournal && !journalMove) {
                rejectedId = frame.id;
                journalMove = rename(
                  toNamespacedPath(childJournal),
                  toNamespacedPath(missingJournal),
                );
                // The test awaits this same move to surface any filesystem error.
                if (
                  !(await journalMove.then(
                    () => true,
                    () => false,
                  ))
                )
                  return;
              } else {
                submitId = frame.id;
                sent.push(request);
              }
            } else if (frame.method === "queryConversationCommandsV4") {
              const [request] = deserialize(frame.reader) as [ReceiptQuery];
              lookupId = frame.id;
              lookups.push({ request, reconnected });
            }
          }
          server.send(message);
        });
        server.onMessage((message) => {
          const frame = rpcFrame(message);
          if (frame?.tag === ResponseType.PromiseSuccess) {
            if (frame.id === rejectedId) {
              rejectedReply = webCommandAckSchema.parse(deserialize(frame.reader));
            } else if (frame.id === lookupId) {
              lookupReply = webCommandsQueryResultSchema.parse(deserialize(frame.reader));
            } else if (!lost && frame.id === submitId) {
              const ack = webCommandAckSchema.parse(deserialize(frame.reader));
              if (ack.status === "accepted") {
                lost = ack;
                void socket.close();
                void server.close();
                return;
              }
            }
          }
          socket.send(message);
        });
      },
    );
    await alternate.goto("/chat");
    await second.reopen(parentPrompt);
    await expectSessionStatus(alternate, second.main, isMobile, {
      context: "known",
      model: defaultModel,
    });
    const secondFirst = second.agent("task 1 · 已执行");
    await chooseAgent(second.agents, secondFirst, isMobile);
    await expect(second.line(childReply)).toBeVisible();
    await expect(second.childInput).toBeEmpty();
    await expect(second.childInput).toBeEditable();
    await second.childInput.fill(rejectedDraft, { timeout: 5_000 });
    await expect(second.sendChild).toBeEnabled();
    // Remove the journal only when the real request is about to reach the server.
    injectMissingJournal = true;
    try {
      await activate(second.sendChild, isMobile);
      await expect
        .poll(
          async () => {
            await journalMove;
            return rejectedReply;
          },
          { timeout: 5_000, message: "Expected a real rejection for the missing child journal" },
        )
        .toMatchObject({
          status: "rejected",
          reasonCode: "fault.conversation.subagentUnavailable",
        });
      await expect(
        second.main.getByText("消息未发送，草稿已保留。", { exact: true }),
      ).toBeVisible();
      await expect(second.childInput).toHaveText(rejectedDraft);
      await expect(second.childInput).toBeEditable();
      const rejectedRow = second.timeline
        .locator("[data-v4-turn-unit] [data-v4-user-input-bubble]")
        .getByText(rejectedDraft, { exact: true });
      await expect(rejectedRow).toHaveCount(0);
    } finally {
      injectMissingJournal = false;
      if (
        await journalMove?.then(
          () => true,
          () => false,
        )
      ) {
        await rename(toNamespacedPath(missingJournal), toNamespacedPath(childJournal));
      }
    }
    await activate(second.agent("主代理"), isMobile);
    await chooseAgent(second.agents, secondFirst, isMobile);
    await expect(second.line(childReply)).toBeVisible();
    await expect(second.childInput).toBeEditable();
    await second.childInput.fill(followupPrompt, { timeout: 5_000 });
    await activate(second.sendChild, isMobile);
    await expect.poll(() => lost?.status).toBe("accepted");
    await expect(
      second.main.getByText("发送结果待确认，草稿已保留。", { exact: true }),
    ).toBeVisible();
    await expect(second.childInput).toHaveText(followupPrompt);
    const check = second.main.getByRole("button", { name: "核对发送回执", exact: true });
    await expect(check).toBeDisabled();
    await expect(second.sendChild).toBeHidden();
    await expect(sessionStatusTrigger(second.main)).toBeHidden();
    expect(sent).toHaveLength(1);
    reconnect.resolve();
    await expect(check).toBeEnabled({ timeout: 10_000 });
    expect(sent).toHaveLength(1);
    expect(lookups).toHaveLength(0);
    const input = sent[0]!;
    const { workspacePath, workspaceIdentity, sessionId, agentId, commandId } = input;
    const target = { workspacePath, workspaceIdentity, sessionId };
    const key = { sessionId, commandId };
    await activate(check, isMobile);
    await expect(second.childInput).toBeEmpty({ timeout: 5_000 });
    expect(lookups).toEqual([
      { request: { workspacePath, workspaceIdentity, commands: [key] }, reconnected: true },
    ]);
    expect(lookupReply).toEqual({ results: [{ key, result: lost }] });
    await expect(second.line(followupReply)).toBeVisible({ timeout: 20_000 });
    await expect(second.line(followupPrompt)).toHaveCount(1);
    await expect(sessionStatusTrigger(second.main)).toBeHidden();
    expect(await readFile(join(workspace, "child-followup-agent-output.txt"), "utf8")).toBe(
      "E2E_CHILD_FOLLOWUP_WROTE\n",
    );
    expect(sent).toHaveLength(1);
    await activate(second.agent("主代理"), isMobile);
    await expect(second.line(parentReply)).toBeVisible();
    await expect(second.line(followupPrompt)).toBeHidden();
    await expectSessionStatus(alternate, second.main, isMobile, {
      context: "known",
      model: defaultModel,
    });
    // A keeps the native parent alive through B's reconnect and receipt lookup.
    await openRecent(page, isMobile);
    await activate(page.getByRole("button", { name: "新建会话", exact: true }), isMobile);
    await chooseWorkspace(page, isMobile, workspace);
    await original.sendParent(otherPrompt);
    await expect(original.line(otherReply)).toBeVisible();
    await expect(original.line(otherPrompt)).toBeVisible();
    await expect(original.agents).toBeHidden();
    await expect(original.line(followupReply)).toBeHidden();

    const protocol = await openTaskProtocol(clientId, lifetime.signal);
    // Repeating the actual authenticated command identity returns the same decision, not a new SDK prompt.
    const duplicate = await protocol.sendConversationSubagentTextV4(input);
    expect(duplicate).toEqual(lost);
    const roster = await protocol.listConversationSubagentsV4(target);
    expect(roster).toHaveLength(2);
    expect(roster.find(({ id }) => id === agentId)).toMatchObject({
      name: child,
      status: "success",
    });

    const reader = await openTaskProtocol(randomUUID(), lifetime.signal);
    await expect(
      reader.queryConversationCommandsV4({
        workspacePath,
        workspaceIdentity,
        commands: [key],
      }),
    ).resolves.toEqual({ results: [{ key, result: "unknown" }] });
    const recent = (await reader.listRecentChatSessions!()).flatMap(({ sessions }) => sessions);
    const other = recent.find(
      (session) => session.title === otherPrompt && !relative(workspace, session.workspacePath),
    );
    expect(other, "The separate conversation must exist in the same workspace").toBeDefined();

    lateTopic = `conversation/${sessionId}`;
    await original.reopen(parentPrompt);
    await expect
      .poll(() => lateSnapshot && [lateSnapshot.model, lateSnapshot.cacheRead])
      .toEqual([defaultModel, 0]);
    await original.reopen(otherPrompt);
    await expect(original.line(otherReply)).toBeVisible();
    lateSnapshot!.release();
    await expectSessionStatus(page, original.main, isMobile, {
      context: "known",
      model: defaultModel,
      cache: "5.26%",
    });
    await expect(original.line(parentReply)).toBeHidden();
    await expect(original.agents).toBeHidden();
    const wrongParent = { ...target, sessionId: other!.sessionId };
    const wrong = {
      agentId,
      text: "This message must not enter any native child.",
      commandId: randomUUID(),
    };
    const wrongEntry = await openTaskProtocol(randomUUID(), lifetime.signal, "aireq");
    for (const [connection, scope] of [
      [reader, wrongParent],
      [wrongEntry, target],
    ] as const) {
      await expect(
        connection.conversationSubagentRowsRangeV4({ ...scope, agentId, limit: 5 }),
      ).rejects.toThrow(/会话不存在或当前无法访问/);
      await expect(
        connection.sendConversationSubagentTextV4({ ...scope, ...wrong }),
      ).resolves.toMatchObject({
        status: "rejected",
        reasonCode: "fault.conversation.subagentUnavailable",
      });
    }

    // OMP journals can put format metadata before the session header.
    const nativeChildSessionId = (await journalEntries(childJournal)).find(
      (entry) => entry.type === "session",
    )?.id;
    const transcript = await protocol.conversationSubagentRowsRangeV4({
      ...target,
      agentId,
      limit: 60,
    });
    expect(nativeChildSessionId).toEqual(expect.any(String));
    const publicData = JSON.stringify({ roster, transcript, duplicate });
    expect(publicData).not.toContain(nativeChildSessionId!);
    expect(publicData).not.toContain(basename(childJournal));
    expect(publicData).not.toMatch(/sessionFile|rootSessionId|permissions?Token/i);
    expect(
      (await journalMessages(childJournal)).filter(
        ({ role, text }) => role === "user" && text === followupPrompt,
      ),
    ).toHaveLength(1);
    expect((await journalMessages(childJournal)).some(({ text }) => text === rejectedDraft)).toBe(
      false,
    );
    expect((await journalMessages(childJournal)).some(({ text }) => text === wrong.text)).toBe(
      false,
    );

    // Use the same public cursor as the UI with small windows so the real short fixture crosses a page.
    const tail = await protocol.conversationSubagentRowsRangeV4({ ...target, agentId, limit: 3 });
    expect(tail).toMatchObject({ hasMore: true, rows: expect.any(Array) });
    const older = await protocol.conversationSubagentRowsRangeV4({
      ...target,
      agentId,
      limit: 60,
      beforeRowId: tail!.rows[0]!.rowId,
    });
    expect(older).toMatchObject({ atLogEpoch: tail!.atLogEpoch, hasMore: false });
    expect([...older!.rows, ...tail!.rows]).toEqual(transcript!.rows);
    expect(older!.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "userInput",
          text: expect.stringContaining("E2E child assignment."),
        }),
      ]),
    );

    const parentTail = await protocol.conversationRowsRangeV4({ ...target, limit: 3 });
    const parentOlder = await protocol.conversationRowsRangeV4({
      ...target,
      limit: 60,
      beforeRowId: parentTail.rows[0]!.rowId,
    });
    const parentRows = [...parentOlder.rows, ...parentTail.rows];
    expect(parentTail.hasMore).toBe(true);
    expect(parentOlder).toMatchObject({ atLogEpoch: parentTail.atLogEpoch, hasMore: false });
    expect(parentRows.filter((row) => row.kind === "subagent")).toEqual([
      expect.objectContaining({
        parentToolCallId: "e2e-agent-task",
        status: "success",
        summaryText: childReply,
      }),
      expect.objectContaining({
        parentToolCallId: "e2e-agent-second-task",
        status: "success",
        summaryText: secondReply,
      }),
    ]);
    for (const id of ["e2e-agent-task", "e2e-agent-second-task"]) {
      const tool = parentRows.findIndex((row) => row.kind === "toolCall" && row.toolCallId === id);
      const summary = parentRows.findIndex(
        (row) => row.kind === "subagent" && row.parentToolCallId === id,
      );
      expect(tool).toBeGreaterThanOrEqual(0);
      expect(summary).toBeGreaterThan(tool);
    }
    expect((await journalMessages(parentJournal)).filter(({ role }) => role === "user")).toEqual([
      { role: "user", text: parentPrompt },
    ]);
    expect(await journalMessages(siblingJournal)).toEqual(originalSibling);

    await original.reopen(parentPrompt);
    await chooseAgent(original.agents, originalFirst, isMobile);
    await expect(sessionStatusTrigger(original.main)).toBeHidden();
    await expect(original.line(childReply)).toBeVisible();
    await expect(original.line(followupReply)).toBeVisible();
    await expect(original.childInput).toHaveText(unsent);
    await activate(original.agent("主代理"), isMobile);
    await expectSessionStatus(page, original.main, isMobile, {
      context: "known",
      model: defaultModel,
    });
    await expect(original.line(parentReply)).toBeVisible();
    await expect(original.line(followupPrompt)).toBeHidden();
    await expect(original.line(followupReply)).toBeHidden();
    await expect(original.stop).toBeHidden();
    await original.sendParent("E2E delegate to another child.");
    await expect(original.line("VidaiMock E2E next agent turn finished.")).toBeVisible({
      timeout: 30_000,
    });
    await openAgents(original.agents, isMobile);
    await expect(original.agent("task 3 · 已执行")).toBeVisible();
    expect(await readFile(join(workspace, "child-next-agent-output.txt"), "utf8")).toBe(
      "E2E_NEXT_CHILD_WROTE\n",
    );
    expect(await readFile(join(workspace, "parent-agent-output.txt"), "utf8")).toBe(
      "E2E_PARENT_AGENT_NEXT_WROTE\n",
    );
    await chooseAgent(original.agents, original.agent("task 3 · 已执行"), isMobile);
    await expect(original.line("VidaiMock E2E next child finished.")).toBeVisible();
    await expect(original.line(followupReply)).toBeHidden();
  } finally {
    reconnect.resolve();
    lifetime.abort();
    await independent.close();
  }
});

test("失败分配没有独立执行记录时保留失败状态且不引用同组模型 @desktop-chat-layout", async ({
  page,
  isMobile,
}) => {
  const paths = e2ePaths("yellow");
  const workspace = await createTaskWorkspace(paths.workspace);
  await seedPagedTask(workspace, "End of outcomes.", undefined, outcomesPrompt);
  const parent = await findParentJournal(paths.agentSessions, workspace);
  const file = await childJournalForResult(parent, "e2e-agent-recover-failed-task");
  // 保留真实失败分配，只让首次读取时没有可核实的子日志；不修改或伪造 SDK 帧。
  const offline = file + ".offline";
  await rename(toNamespacedPath(file), toNamespacedPath(offline));
  try {
    const chat = taskChat(page, isMobile, workspace);
    await page.goto("/chat");
    await chat.reopen(outcomesPrompt);
    await expect(chat.agent("task 1 · 执行失败")).toContainText("未确认");
    await expect(chat.agent("task 2 · 已停止")).toContainText(childModel);
    await chat.agent("task 1 · 执行失败").click();
    await expect(
      chat.line("子代理返回的结果不符合任务要求。请核对输出格式后重新分配。"),
    ).toBeVisible();
    await expect(chat.line("此子代理的对话记录不可用。")).toBeVisible();
  } finally {
    await rename(toNamespacedPath(offline), toNamespacedPath(file));
  }
});

test("模型记录缺失时不猜测，恢复和原生换模后按独立记录更新 @desktop-chat-layout", async ({
  page,
  isMobile,
}) => {
  test.setTimeout(75000);
  const paths = e2ePaths("yellow");
  const workspace = await createTaskWorkspace(paths.workspace);
  await seedPagedTask(workspace, "End of the parent history.");
  const parent = await findParentJournal(paths.agentSessions, workspace);
  const file = await childJournalForResult(parent, "e2e-agent-task");
  expect(assistantModels(await journalEntries(file))).toEqual(new Set([childModel]));
  const offline = file + ".offline";
  const chat = taskChat(page, isMobile, workspace);
  const first = chat.agent("task 1 · 已执行");
  const second = chat.agent("task 2 · 已执行");
  const reopen = async () => {
    await page.goto("/chat");
    await chat.reopen(parentPrompt);
    await expect(second).toContainText(childModel);
  };
  await rename(toNamespacedPath(file), toNamespacedPath(offline));
  try {
    await reopen();
    await expect(first).toContainText("未确认");
  } finally {
    await rename(toNamespacedPath(offline), toNamespacedPath(file));
  }
  await reopen();
  await expect(first).toContainText(childModel);
  await page.goto("about:blank");
  await seedPagedTask(workspace, "Report your current progress.", file);
  expect(assistantModels(await journalEntries(file))).toEqual(new Set([childModel, defaultModel]));
  await reopen();
  await expect(first).toContainText(defaultModel);
  await expect(second).toContainText(childModel);
});

test("长原生日志向上翻页后保留首轮 Task、配对结果和独立子对话", async ({ page, isMobile }) => {
  test.setTimeout(75_000);
  const workspace = await createTaskWorkspace(e2ePaths("yellow").workspace);
  const tail = "Last saved native journal input.";
  await seedPagedTask(workspace, tail);
  await expectTaskOutputs(workspace);
  const chat = taskChat(page, isMobile, workspace);
  const cursors: number[] = [];
  await page.routeWebSocket(
    (url) => url.pathname === "/ws/chat",
    (socket) => {
      const server = socket.connectToServer();
      socket.onMessage((message) => {
        const frame = rpcFrame(message);
        if (frame?.tag === RequestType.Promise && frame.method === "conversationRowsRangeV4") {
          const [request] = deserialize(frame.reader) as [{ beforeRowId?: number }];
          if (request.beforeRowId !== undefined) cursors.push(request.beforeRowId);
        }
        server.send(message);
      });
    },
  );
  await page.goto("/chat");
  await chat.reopen(parentPrompt);
  await expect(chat.line(tail)).toBeInViewport();
  const count = async () => Number(await chat.timeline.getAttribute("data-window-row-count"));
  const tailCount = await count();
  await expect(chat.line(parentPrompt)).toBeHidden();
  expect(cursors).toHaveLength(0);

  const box = await chat.timeline.boundingBox();
  if (!box) throw new Error("The native history is not visible.");
  const x = Math.round(box.x + box.width / 2);
  const y = Math.round(box.y + box.height / 4);
  const distance = Math.floor(box.height / 2);
  const top = () => chat.timeline.evaluate((element) => element.scrollTop);
  const cdp = isMobile ? await page.context().newCDPSession(page) : undefined;
  const scrollUpUntil = async (done: () => boolean) => {
    for (let gesture = 0; gesture < 64 && !done(); gesture++) {
      const previous = await top();
      if (previous < 2) return;
      if (cdp) {
        // Wait for the recent-session drawer to stop covering the swipe origin.
        await expect
          .poll(() =>
            chat.timeline.evaluate(
              (element, { x, y }) => element.contains(document.elementFromPoint(x, y)),
              { x, y },
            ),
          )
          .toBe(true);
        const began = Date.now() / 1000 - 1;
        await cdp.send("Input.dispatchTouchEvent", {
          type: "touchStart",
          timestamp: began,
          touchPoints: [{ x, y }],
        });
        try {
          for (let step = 1; step <= 5; step++) {
            await cdp.send("Input.dispatchTouchEvent", {
              type: "touchMove",
              timestamp: began + step * 0.05,
              touchPoints: [{ x, y: y + (distance * step) / 5 }],
            });
          }
        } finally {
          await cdp.send("Input.dispatchTouchEvent", {
            type: "touchEnd",
            timestamp: began + 0.45,
            touchPoints: [],
          });
        }
      } else {
        await page.mouse.move(x, y);
        await page.mouse.wheel(0, -distance);
      }
      await expect.poll(async () => done() || (await top()) < previous).toBe(true);
    }
  };
  try {
    await scrollUpUntil(() => cursors.length > 0);
    await expect.poll(() => cursors.length).toBe(1);
    await expect.poll(count).toBeGreaterThan(tailCount);
    await expect(chat.timeline).toHaveAttribute("data-loading-older", "false");
    // Prepending preserves the current reading position rather than jumping to the new head.
    await expect(chat.line(parentPrompt)).not.toBeInViewport();
    await scrollUpUntil(() => false);
  } finally {
    await cdp?.detach();
  }
  await expect(chat.line(parentPrompt)).toBeInViewport();
  await expect(chat.line(parentReply)).toBeVisible();
  expect(cursors).toHaveLength(1);
  expect(
    await chat.timeline
      .getByText(/^E2E delegate to child\.$|^VidaiMock E2E agent finished\.$/)
      .allTextContents(),
  ).toEqual([parentPrompt, parentReply]);
  await activateInScroll(
    chat.timeline,
    chat.timeline.getByRole("button", { name: /^工作过程(?: · |$)/ }),
    isMobile,
  );
  await expandAssignments(chat.timeline, isMobile);
  const task = chat.timeline.getByTestId("chat-tool-call-block-e2e-agent-task").locator("..");
  await expect(task.getByText("Task", { exact: true })).toBeVisible();
  await expect(pairedTaskStatus(task, "已执行")).toHaveCount(1);
  await expect(pairedTaskResult(task, childReply)).toBeVisible();
  const composerShell = chat.main.locator("[data-composer-shell]:visible");
  const parentHeight = (await composerShell.boundingBox())!.height;
  await chooseAgent(chat.agents, chat.agent("task 1 · 已执行"), isMobile);
  await expect(chat.line(childReply)).toBeVisible();
  await expect(chat.line(parentReply)).toBeHidden();
  await expect(chat.childInput).not.toBeEditable();
  await expect(
    chat.main.getByText("此子代理当前不接收消息，仍可查看对话。", { exact: true }),
  ).toBeVisible();
  await expect.poll(async () => (await composerShell.boundingBox())?.height).toBe(parentHeight);
});

test("正在执行的子代理输入在父 Task 停止后由 OMP 交付一次，重开保留停止与续写记录", async ({
  page,
  isMobile,
}) => {
  test.setTimeout(60_000);
  const paths = e2ePaths("yellow");
  const workspace = await createTaskWorkspace(paths.workspace);
  const chat = taskChat(page, isMobile, workspace);
  const stopPrompt = "E2E delegate to child and stop.";
  const stopAssignment = `${secondAssignment} Wait for the operator to stop the parent.`;
  const queued = "E2E child input drained after parent stop.";
  const continuedReply = "VidaiMock E2E stopped-child steer processed.";
  const historyLine = (text: string) =>
    chat.timeline.locator("[data-v4-turn-unit]").getByText(text, { exact: true });
  let submissions = 0;
  let request: ChildInput | undefined;
  let receipt: WebCommandAck | undefined;
  await page.routeWebSocket(
    (url) => url.pathname === "/ws/chat",
    (socket) => {
      const server = socket.connectToServer();
      let submitId: number | undefined;
      socket.onMessage((message) => {
        const frame = rpcFrame(message);
        if (
          frame?.tag === RequestType.Promise &&
          frame.method === "sendConversationSubagentTextV4"
        ) {
          submissions++;
          submitId = frame.id;
          [request] = deserialize(frame.reader) as [ChildInput];
        }
        server.send(message);
      });
      server.onMessage((message) => {
        const frame = rpcFrame(message);
        if (frame?.tag === ResponseType.PromiseSuccess && frame.id === submitId)
          receipt = webCommandAckSchema.parse(deserialize(frame.reader));
        socket.send(message);
      });
    },
  );
  await page.goto("/chat");
  await chooseWorkspace(page, isMobile, workspace);
  await chat.sendParent(stopPrompt);
  const parent = chat.agent("主代理");
  const running = chat.agent("task 2 · 执行中");
  const second = agentButton(chat.agents, /^task 2 · /u);
  const first = chat.agent("task 1 · 已执行");
  const stoppedTask = chat.timeline
    .getByTestId("chat-tool-call-block-e2e-agent-second-task")
    .locator("..");
  const pairedStop = pairedTaskStatus(stoppedTask, "已停止");
  if (isMobile) {
    await expect(chat.agents.getByRole("button").last()).toHaveAccessibleName("子代理 2", {
      timeout: 35000,
    });
    await openAgents(chat.agents, true);
  }
  await expect(running).toBeVisible({ timeout: 35_000 });
  if (isMobile) await page.keyboard.press("Escape");
  const parentJournal = await findParentJournal(paths.agentSessions, workspace, stopPrompt);
  const thinking = (await journalEntries(parentJournal)).findLast(
    ({ type }) => type === "thinking_level_change",
  )?.thinkingLevel;
  expect(thinking).toBe("high");
  const ring = sessionStatusTrigger(chat.main);
  await expect(ring).toHaveAccessibleName(/^当前会话状态：上下文已用 [1-9][\d,]* \/ 总量 32,768$/);
  if (isMobile) await ring.tap();
  else await ring.hover();
  const panel = page.locator('[data-slot="hover-card-content"]').filter({
    has: page.getByText("上下文容量", { exact: true }),
  });
  const detail = (name: string) =>
    panel.getByText(name, { exact: true }).locator("xpath=following-sibling::*[1]");
  await expect(detail("模型")).toHaveText(defaultModel);
  await expect(detail("思考档位")).toHaveText("高");
  await expect(detail("运行中的子代理")).toHaveText("1");
  await expect(panel.getByText("工作模式", { exact: true })).toBeHidden();
  await expect(panel.getByText("缓存命中率", { exact: true })).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  const secondJournal = await childJournalForAssignment(parentJournal, stopAssignment);
  const firstJournal = await childJournalForResult(parentJournal, "e2e-agent-task");
  // Once the final read settles, the provider holds the last chunk. No early tool boundary
  // can consume the input while the operator switches back to the parent to stop the Task.
  await expect
    .poll(async () =>
      (await journalEntries(secondJournal)).some(
        ({ message }) =>
          message?.role === "toolResult" && message.toolCallId === "e2e-child-second-verify",
      ),
    )
    .toBe(true);
  await chat.parentInput.fill(parentDraft);
  await chooseAgent(chat.agents, running, isMobile);
  await expect(childAssignment(chat.timeline, stopAssignment)).toBeVisible();
  await expect(chat.childInput).toBeEditable();
  await chat.childInput.fill(queued);
  await activate(chat.sendChild, isMobile);
  await expect.poll(() => request?.text).toBe(queued);
  await expect(chat.main.getByRole("status").getByText("正在发送…", { exact: true })).toBeVisible();
  await expect(historyLine(queued)).toHaveCount(0);
  expect(receipt).toBeUndefined();
  expect(submissions).toBe(1);
  expect((await readFile(toNamespacedPath(secondJournal))).includes(queued)).toBe(false);
  await activate(parent, isMobile);
  await expect(chat.parentInput).toHaveText(parentDraft);
  await chat.parentInput.press("ControlOrMeta+a");
  await chat.parentInput.press("Backspace");
  await expect(chat.parentInput).toHaveText("");
  await activate(chat.stop, isMobile);
  await expect(chat.stop).toBeHidden();
  await openAgents(chat.agents, isMobile);
  await expect(first).toBeVisible();
  await expandAssignments(chat.timeline, isMobile, /^2 个子代理 · 1 个已停止 · 1 个已完成$/);
  await expect(pairedStop).toBeVisible();
  await expect(chat.parentInput).toBeEmpty();
  await expect(historyLine(queued)).toHaveCount(0);
  await expect(historyLine(continuedReply)).toHaveCount(0);
  await expect
    .poll(() => receipt)
    .toMatchObject({
      commandId: request!.commandId,
      status: "accepted",
    });
  await chooseAgent(chat.agents, second, isMobile);
  await expect(chat.childInput).toBeEmpty();
  await expect(
    chat.main.getByRole("status").getByText("消息未发送，草稿已保留。", { exact: true }),
  ).toHaveCount(0);
  await expect(chat.main.getByRole("button", { name: "核对发送回执", exact: true })).toBeHidden();
  await expect(historyLine(queued)).toBeVisible();
  await expect(historyLine(queued)).toHaveCount(1);
  await expect(historyLine(continuedReply)).toBeVisible({ timeout: 15_000 });
  await expect(historyLine(secondReply)).toBeHidden();
  await expect(second).toHaveAccessibleName(/^task 2 · 已停止/);
  await activate(parent, isMobile);
  await expect(chat.parentInput).toBeEmpty();
  if (isMobile) await ring.tap();
  else await ring.hover();
  await expect(panel).toBeVisible();
  await expect(panel.getByText("运行中的子代理", { exact: true })).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await chooseAgent(chat.agents, first, isMobile);
  await expect(historyLine(childReply)).toBeVisible();
  await expect(historyLine(queued)).toHaveCount(0);
  await expect(historyLine(continuedReply)).toHaveCount(0);
  await expect(chat.childInput).toBeEmpty();

  await page.reload();
  await chat.reopen(stopPrompt);
  // 最近列表先恢复，原生子代理条稍后载入；手机端必须等两个代理进入折叠菜单再打开。
  await expect(chat.agents).toBeVisible();
  if (isMobile) await expect(chat.agents.getByRole("button").last()).toHaveAccessibleName("子代理 2");
  await openAgents(chat.agents, isMobile);
  await expect(first).toBeVisible();
  await expect(second).toHaveAccessibleName(/^task 2 · 已停止/);
  await expect(
    chat.timeline.locator("[data-v4-turn-unit]").getByText("已停止", { exact: true }),
  ).toBeVisible();
  await expandAssignments(chat.timeline, isMobile, /^2 个子代理 · 1 个已停止 · 1 个已完成$/);
  await expect(stoppedTask.getByText("已停止", { exact: true })).toBeVisible();
  await expect(pairedStop).toHaveCount(1);
  await chooseAgent(chat.agents, second, isMobile);
  await expect(childAssignment(chat.timeline, stopAssignment)).toBeVisible();
  await expect(historyLine(queued)).toBeVisible();
  await expect(historyLine(queued)).toHaveCount(1);
  await expect(historyLine(continuedReply)).toBeVisible();
  await expect(chat.childInput).toBeEmpty();
  const nativeEntries = await journalEntries(secondJournal);
  const aborted = nativeEntries.findIndex(
    ({ message }) => message?.role === "assistant" && message.stopReason === "aborted",
  );
  const deliveries = nativeEntries.filter(
    ({ message }) => message?.role === "user" && journalText(message.content) === queued,
  );
  expect(aborted).toBeGreaterThanOrEqual(0);
  expect(deliveries).toHaveLength(1);
  expect(deliveries[0]!.message?.attribution).toBe("user");
  const delivered = nativeEntries.indexOf(deliveries[0]!);
  expect(delivered).toBeGreaterThan(aborted);
  const finalEntry = nativeEntries.findLast(({ message }) => message?.role === "assistant");
  expect(finalEntry?.message?.stopReason).toBe("stop");
  expect(journalText(finalEntry!.message!.content).trimEnd()).toBe(continuedReply);
  for (const file of [parentJournal, firstJournal]) {
    const text = await readFile(toNamespacedPath(file), "utf8");
    expect(text).not.toContain(queued);
    expect(text).not.toContain(continuedReply);
  }
  expect(submissions).toBe(1);
});

test("后台 Task 在父回复完成、浏览器刷新并离开后继续，重开恢复唯一终态", async ({
  page,
  context,
  isMobile,
}) => {
  test.setTimeout(60_000);
  const paths = e2ePaths("yellow");
  const workspace = await realpath(join(paths.workspace, "background-task"));
  const prompt = `E2E delegate to background child. ${randomUUID().slice(0, 8)}`;
  const dispatched = "VidaiMock E2E background Task dispatched.";
  const acknowledged = "VidaiMock E2E background Task result received.";
  const childReply = "VidaiMock E2E detached child finished.";
  const assignment = "E2E detached background assignment.";
  const completed = "task · 已执行";
  const running = "task · 执行中";
  const chat = taskChat(page, isMobile, workspace);

  await page.goto("/chat");
  await chooseWorkspace(page, isMobile, workspace);
  await chat.sendParent(prompt);
  await expect(chat.line(dispatched)).toBeVisible({ timeout: 20_000 });
  await expect(chat.stop).toBeHidden();
  await expect(chat.agent("主代理")).toHaveAccessibleDescription("1 个子代理在后台运行");
  await openAgents(chat.agents, isMobile);
  await expect(chat.agent(running)).toBeVisible();
  if (await agentMenu(chat.agents).isVisible()) await page.keyboard.press("Escape");
  const journal = await findParentJournal(paths.agentSessions, workspace, prompt);

  // 最后一个浏览器订阅消失时，父回合已结束，但真实后台子任务尚未交付。
  await page.reload();
  await page.close();
  const receivedResults = async () =>
    (await journalMessages(journal)).filter(
      ({ role, text }) => role === "assistant" && text.trim() === acknowledged,
    ).length;
  expect(await receivedResults()).toBe(0);
  await expect.poll(receivedResults, { timeout: 30_000 }).toBe(1);

  const reopenedPage = await context.newPage();
  await reopenedPage.goto("/chat");
  const reopened = taskChat(reopenedPage, isMobile, workspace);
  await reopened.reopen(prompt);
  await expect(reopened.line(dispatched)).toHaveCount(1);
  await expect(reopened.line(acknowledged)).toBeVisible();
  await expect(reopened.line(acknowledged)).toHaveCount(1);
  await expect(reopened.agents.getByRole("button")).toHaveCount(2);
  await openAgents(reopened.agents, isMobile);
  await expect(reopened.agent(running)).toHaveCount(0);
  await expect(reopened.agent(completed)).toBeVisible();
  await expect(reopened.agent("主代理")).not.toHaveAccessibleDescription("1 个子代理在后台运行");
  if (await agentMenu(reopened.agents).isVisible()) await reopenedPage.keyboard.press("Escape");
  await activateInScroll(
    reopened.timeline,
    reopened.timeline.getByRole("button", { name: /^工作过程(?: · |$)/ }).first(),
    isMobile,
  );
  const task = reopened.timeline.getByTestId("chat-tool-call-block-e2e-agent-detached-task");
  await expect(task).toBeVisible();
  await expect(pairedTaskStatus(task.locator(".."), "已执行")).toHaveCount(1);

  await chooseAgent(reopened.agents, reopened.agent(completed), isMobile);
  await expect(childAssignment(reopened.timeline, assignment)).toBeVisible();
  await expect(reopened.line(childReply)).toBeVisible();
  await expect(reopened.line(childReply)).toHaveCount(1);
  await expect(reopened.line(dispatched)).toHaveCount(0);
  await expect(reopened.line(acknowledged)).toHaveCount(0);
});

test("停止主回复并断开最后一个浏览器，已派出的后台子代理仍能完成", async ({
  page,
  context,
  isMobile,
}) => {
  test.setTimeout(60_000);
  const paths = e2ePaths("yellow");
  const workspace = await realpath(join(paths.workspace, "background-task"));
  const prompt = `E2E delegate to background child. ${randomUUID().slice(0, 8)}`;
  const childReply = "VidaiMock E2E detached child finished.";
  const assignment = "E2E detached background assignment.";
  const chat = taskChat(page, isMobile, workspace);
  await page.goto("/chat");
  await chooseWorkspace(page, isMobile, workspace);
  await chat.sendParent(prompt);
  await expect(chat.line("VidaiMock E2E background Task dispatched.")).toBeVisible();
  await expect(chat.stop).toBeHidden();
  const journal = await findParentJournal(paths.agentSessions, workspace, prompt);
  const childJournal = await childJournalForAssignment(journal, assignment);

  await chat.sendParent("Chat E2E controls slow turn");
  await expect(chat.line("Chat controls partial reply.")).toBeVisible();
  await openAgents(chat.agents, isMobile);
  await expect(chat.agent("task · 执行中")).toBeVisible();
  if (isMobile) await page.keyboard.press("Escape");
  await activate(chat.stop, isMobile);
  await expect(chat.stop).toBeHidden();
  await expect(chat.timeline.locator("[data-v4-turn-unit]").getByText("已停止", { exact: true })).toBeVisible();
  await page.close();

  const childResults = async () =>
    (await journalMessages(childJournal)).filter(({ role, text }) =>
      role === "assistant" && text.trim() === childReply,
    ).length;
  await expect.poll(childResults, { timeout: 20_000 }).toBe(1);

  const reopenedPage = await context.newPage();
  await reopenedPage.goto("/chat");
  const reopened = taskChat(reopenedPage, isMobile, workspace);
  await reopened.reopen(prompt);
  await expect(reopened.line("Chat controls terminal reply.")).toHaveCount(0);
  await expect(reopened.agents.getByRole("button")).toHaveCount(2);
  await openAgents(reopened.agents, isMobile);
  // 停止后的后台交付可能只写入原生上下文；不要求 Web 在缺少父任务结果时推断终态。
  const background = agentButton(reopened.agents, /^task · /u);
  await expect(background).not.toHaveAccessibleName(/已停止/);
  await chooseAgent(reopened.agents, background, isMobile);
  await expect(reopened.line(childReply)).toHaveCount(1);
});

test("真实 Eval Workpool 的并行代理可切换、汇总速率并在刷新后保留 @desktop-chat-layout", async ({
  page,
}) => {
  test.setTimeout(55_000);
  const paths = e2ePaths("yellow");
  const workspace = await realpath(await mkdtemp(join(paths.workspace, "workpool-")));
  const colors = ["amber", "violet"] as const;
  const prompt = "E2E dispatch two workpool items.";
  const parentReply = "Workpool dispatch accepted.";
  const aggregateReply = "Both workpool results received.";
  const workpoolModel = "zcode-workpool";
  const workerReply = (color: string) => `Workpool worker reading ${color}.`;
  await Promise.all(
    colors.map((color) =>
      Bun.write(join(workspace, `${color}.txt`), `${color.toUpperCase()}_WORKPOOL_PROOF\n`),
    ),
  );

  await page.goto("/chat");
  await chooseWorkspace(page, false, workspace);
  await selectModel(page, false, workpoolModel);
  const taskModel = await openSessionModelRow(page, false, "task");
  await pickModel(taskModel, false, workpoolModel);
  await closeSessionModelRow(taskModel, false);

  const chat = taskChat(page, false, workspace);
  await expect(chat.agents).toBeHidden();
  await chat.sendParent(prompt);
  await expect(chat.line(parentReply)).toBeVisible({ timeout: 20_000 });
  const running = chat.agents.getByRole("button", {
    name: /^task [12] · 执行中 · e2e-pool-[12] · zcode-workpool$/,
  });
  await expect(running).toHaveCount(2, { timeout: 10_000 });

  // The first request in each real worker has finished with metered usage; the second
  // request stays open. OMP TUI adds those two rates to the last foreground request.
  const journal = await findParentJournal(paths.agentSessions, workspace, prompt);
  async function rate(file: string, replies: readonly string[]) {
    const message = (await journalEntries(file))
      .map((entry) => entry.message)
      .find(
        (item) => item?.role === "assistant" && replies.includes(journalText(item.content).trim()),
      );
    return message?.duration && message.usage
      ? (message.usage.output * 1000) / message.duration
      : 0;
  }
  let ownRate = 0;
  await expect.poll(async () => (ownRate = await rate(journal, [parentReply]))).toBeGreaterThan(0);
  const workerReplies = colors.map(workerReply);
  const directory = childJournalDirectory(journal);
  let workerRates: number[] = [];
  await expect
    .poll(async () => {
      const files = (await readdir(toNamespacedPath(directory))).filter((file) =>
        file.endsWith(".jsonl"),
      );
      workerRates = await Promise.all(
        files.map((file) => rate(join(directory, file), workerReplies)),
      );
      return workerRates.filter((value) => value > 0).length;
    })
    .toBe(2);
  const expectedRate = workerRates.reduce((sum, value) => sum + value, ownRate);
  const panel = page.locator('[data-slot="hover-card-content"]').filter({
    has: page.getByText("上下文容量", { exact: true }),
  });
  const detail = (name: string) =>
    panel.getByText(name, { exact: true }).locator("xpath=following-sibling::*[1]");
  const ring = sessionStatusTrigger(chat.main);
  await ring.hover();
  await expect(detail("运行中的子代理")).toHaveText("2");
  const formatted = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 1 }).format(
    expectedRate,
  );
  await expect(detail("生成速率")).toHaveText(`${formatted} token/秒`);
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();

  async function checkWorker(index: number, status: "执行中" | "已执行") {
    const worker = chat.agent(`task ${index} · ${status}`);
    await chooseAgent(chat.agents, worker, false);
    await expect(worker).toHaveAttribute("aria-pressed", "true");
    const reply = chat.timeline.getByText(/^Workpool worker reading (amber|violet)\.$/);
    const work = chat.timeline.getByRole("button", { name: /^工作过程(?: · |$)/ });
    if (await work.and(chat.timeline.locator('button[aria-expanded="false"]')).isVisible())
      await work.click();
    await expect(reply).toBeVisible();
    const text = (await reply.textContent())?.trim();
    const color = colors.find((candidate) => workerReply(candidate) === text);
    expect(color).toBeDefined();
    await expect(
      chat.timeline
        .locator("[data-v4-user-input-bubble]")
        .getByText(`Read the ${color} workpool proof.`, { exact: false }),
    ).toBeVisible();
    await expect(chat.line(prompt)).toBeHidden();
    return color;
  }
  const first = await checkWorker(1, "执行中");
  const second = await checkWorker(2, "执行中");
  expect(new Set([first, second])).toEqual(new Set(colors));
  await chooseAgent(chat.agents, chat.agent("主代理"), false);
  await expect(chat.line(parentReply)).toBeVisible();

  const complete = chat.agents.getByRole("button", {
    name: /^task [12] · 已执行 · e2e-pool-[12] · zcode-workpool$/,
  });
  await expect(complete).toHaveCount(2, { timeout: 20_000 });
  await expect(chat.line(aggregateReply)).toBeVisible();
  await expect(chat.stop).toBeHidden();
  await expect(chat.line(aggregateReply)).toHaveCount(1);
  await ring.hover();
  await expect(panel).toBeVisible();
  await expect(detail("运行中的子代理")).toBeHidden();
  await page.keyboard.press("Escape");

  async function checkDispatch() {
    const turn = chat.timeline.locator("[data-v4-turn-unit]").filter({
      has: page.getByText(prompt, { exact: true }),
    });
    const history = turn.getByRole("button", { name: /^工作过程(?: · |$)/ });
    if ((await history.getAttribute("aria-expanded")) !== "true") await history.click();
    await expect(chat.line(parentReply)).toBeVisible();
    const dispatch = turn.getByTestId("chat-tool-call-block-e2e-workpool-dispatch");
    await expect(dispatch.getByText("Dispatch two workpool items", { exact: true })).toBeVisible();
    const toggle = dispatch.getByRole("button", { name: /^(?:展开|收起)工具详情$/ });
    if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
    const result = dispatch.locator("[data-fallback-details]");
    await expect(result).toContainText("e2e-pool#1");
    await expect(result).toContainText("e2e-pool#2");
  }
  await checkDispatch();

  await page.reload();
  await chat.reopen(prompt);
  await expect(chat.line(aggregateReply)).toBeVisible();
  await expect(chat.line(aggregateReply)).toHaveCount(1);
  await checkDispatch();
  await expect(complete).toHaveCount(2);
  await expect(running).toHaveCount(0);
  expect(await checkWorker(1, "已执行")).toBe(first);
  expect(await checkWorker(2, "已执行")).toBe(second);
});

test("手机输入区上方只有普通聊天或真实代理栏，桌面新会话保留项目选择", async ({
  page,
  isMobile,
  viewport,
}) => {
  test.setTimeout(75_000);
  const workspace = await createTaskWorkspace(e2ePaths("yellow").workspace);
  if (!viewport) throw new Error("The Chat project must provide its initial viewport.");
  await page.goto("/chat");

  const chat = page.getByRole("main");
  const newChat = chat.getByRole("heading", { name: "新会话", exact: true });
  const modelPicker = chat.getByRole("button", { name: "模型", exact: true });
  const send = chat.getByRole("button", { name: "发送消息", exact: true });
  const stop = chat.getByRole("button", { name: "停止当前任务", exact: true });
  const dock = chat.locator("[data-v4-composer-dock]");
  const composer = dock.getByRole("textbox", { name: "消息内容", exact: true });
  const timeline = chat.getByTestId("v4-timeline");
  const checkSend = async () => {
    if (!isMobile) return;
    await expect(composer).toBeInViewport({ ratio: 1 });
    await expect(send).toBeInViewport({ ratio: 1 });
  };
  const line = (text: string) => timeline.getByText(text, { exact: true });
  const projectPicker = { name: /^选择项目(?:：|$)/, includeHidden: true };
  const strip = chat.getByRole("group", { name: "代理对话", exact: true, includeHidden: true });
  const parent = strip.getByRole("button", { name: "主代理", exact: true });
  const first = strip.getByRole("button", { name: /^task 1 · 已执行 ·/ });
  const second = strip.getByRole("button", { name: /^task 2 · 已执行 ·/ });
  const expectNoChatProjectPicker = async () => {
    await expect(dock.getByRole("button", projectPicker)).toHaveCount(0);
    await expect(chat.getByRole("button", projectPicker)).toHaveCount(0);
  };
  const controlsAboveComposer = async () => {
    const editor = await composer.boundingBox();
    if (!editor) throw new Error("The Chat composer is not visible.");
    return dock.getByRole("button").evaluateAll(
      (buttons, top) =>
        buttons
          .filter((button) => {
            const rect = button.getBoundingClientRect();
            return rect.width > 0 && rect.height > 0 && rect.bottom <= top;
          })
          .map((button) => button.getAttribute("aria-label") ?? button.textContent?.trim()),
      editor.y,
    );
  };

  await expect(newChat).toBeVisible();
  await expect(modelPicker).toBeVisible();
  await expect(composer).toBeInViewport({ ratio: 1 });
  await expect(strip).toHaveCount(0);
  if (isMobile) {
    await expectNoChatProjectPicker();
    await expect.poll(controlsAboveComposer).toEqual([]);

    const sidebar = page.getByRole("complementary", { name: "会话列表", exact: true });
    const draftBeforeBack = "这条草稿留在聊天里。";
    await composer.fill(draftBeforeBack);
    await openRecent(page, isMobile);
    await expect(sidebar.getByRole("button", { name: "选择项目", exact: true })).toBeInViewport({
      ratio: 1,
    });
    await page.keyboard.press("Escape");
    await expect(sidebar).toBeHidden();
    await expect(composer).toHaveText(draftBeforeBack);

    const plainPrompt = "Phone layout: ordinary chat before delegation.";
    const plainReply = "VidaiMock E2E response.";
    await activate(composer, isMobile);
    await composer.fill(plainPrompt);
    await checkSend();
    await activate(send, isMobile);
    await expect(line(plainPrompt)).toBeInViewport({ ratio: 1 });
    await expect(line(plainReply)).toBeInViewport({ ratio: 1, timeout: 30_000 });
    await expect(stop).toBeHidden();
    await expectNoChatProjectPicker();
    await expect(strip).toHaveCount(0);
    await expect.poll(controlsAboveComposer).toEqual([]);

    await openRecent(page, isMobile);
    await activate(sidebar.getByRole("button", { name: "新建会话", exact: true }), isMobile);
    await expect(newChat).toBeVisible();
    await expect(modelPicker).toBeVisible();
    await expect(line(plainReply)).toBeHidden();
    await expectNoChatProjectPicker();
    await expect(strip).toHaveCount(0);
  } else {
    await expect(dock.getByRole("button", { name: "选择项目", exact: true })).toBeInViewport({
      ratio: 1,
    });
  }
  await chooseWorkspace(page, isMobile, workspace);
  if (isMobile) {
    await expectNoChatProjectPicker();
  } else {
    await expect(
      dock.getByRole("button", { name: `选择项目：${workspace}`, exact: true }),
    ).toBeVisible();
  }

  await activate(composer, isMobile);
  await composer.fill(parentPrompt);
  await checkSend();
  await activate(send, isMobile);
  await expect(line(parentReply)).toBeVisible({ timeout: 45_000 });
  await expect(stop).toBeHidden();
  await expectTaskOutputs(workspace);
  await expect(modelPicker).toContainText(defaultModel);

  await expect(strip.getByRole("button")).toHaveCount(isMobile ? 2 : 3);
  await expect(strip.getByRole("button").first()).toHaveAccessibleName("主代理");
  await expect(parent).toHaveAttribute("aria-pressed", "true");
  for (const button of isMobile ? [parent] : [parent, first, second]) {
    await expect(button).toBeInViewport({ ratio: 1 });
  }
  const stripBox = await strip.boundingBox();
  const composerBox = await composer.boundingBox();
  expect(stripBox).not.toBeNull();
  expect(composerBox).not.toBeNull();
  expect(stripBox!.y + stripBox!.height).toBeLessThanOrEqual(composerBox!.y);
  await expectNoChatProjectPicker();
  if (isMobile) {
    expect(await page.evaluate(() => visualViewport?.scale)).toBe(1);
    await expect
      .poll(async () => {
        const row = await strip.boundingBox();
        const input = await dock.locator("[data-composer-shell]").boundingBox();
        return row && input ? input.y - row.y - row.height : Infinity;
      })
      .toBeLessThanOrEqual(1);
    await expect.poll(controlsAboveComposer).toEqual(["主代理", "子代理 2"]);
  }
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
    .toBeLessThanOrEqual(viewport.width);

  for (const [button, reply, ordinal] of [
    [first, childReply, 1],
    [second, secondReply, 2],
  ] as const) {
    if (isMobile) {
      const trigger = strip.getByRole("button").last();
      await activate(trigger, true, 48);
      const menu = page.getByRole("dialog", { name: "代理对话" });
      const options = menu.getByRole("button");
      await expect(options).toHaveCount(2);
      for (const option of await options.all()) {
        await expect(option).not.toContainText("未确认");
        await expect(option).toHaveCSS("white-space", "nowrap");
      }
      await activate(options.nth(ordinal - 1), true, 48);
      await expect(menu).toBeHidden();
    } else await activate(button, false);
    await expect(button).toHaveAttribute("aria-pressed", "true");
    await expect(line(reply)).toBeVisible();
    await expect(line(parentReply)).toBeHidden();
  }
  if (isMobile) {
    await revealByTouch(strip, parent, "horizontal");
  }
  await activate(parent, isMobile, 48);
  await expect(parent).toHaveAttribute("aria-pressed", "true");
  await expect(line(parentReply)).toBeVisible();
  await expect(line(childReply)).toBeHidden();
  await expect(line(secondReply)).toBeHidden();
});
