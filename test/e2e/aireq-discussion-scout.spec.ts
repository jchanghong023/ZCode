import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { connectFreeDiscussion, connectViaWebSocket } from "@zcode/client/aireq";
import {
  BufferReader,
  BufferWriter,
  deserialize,
  ProtocolMessageType,
  serialize,
  VSBuffer,
} from "@zcode/rpc";
import type { WebAIReqAgent } from "@zcode/services/zcode-agent";
import {
  TID_CHAT_ASSISTANT_HISTORY_TRIGGER,
  TID_CHAT_LOADING,
  TID_TOOL_SUMMARY_TRIGGER,
  testId,
} from "@zcode/shared/test-ids";
import { PROTOCOL_V4_LIMITS } from "@zcode/shared/zcode-protocol-v4";
import { RequestType, ResponseType } from "../../packages/rpc/src/channels.shared.ts";
import { HEADER_SIZE } from "../../packages/rpc/src/protocol.ts";
import {
  discussionModels,
  discussionWorkDirectory,
  openDiscussion,
  showAllProjectRequirements,
  startDiscussionProject,
} from "./aireq-discussion-browser.ts";
import { sessionStatusTrigger } from "./session-status-browser.ts";

const project = "协作平台开发";
const ir = { id: "IR20990101000006", title: "比较不同工艺角的时序报告" };
const redScoutIR = { id: "IR20990101000002", title: "统一需求列表的空状态提示" };
const layoutIR = { id: "IR20990101000003", title: "明确需求延期的通知范围" };
const otherIR = { id: "IR20990101000005", title: "批量汇总时序违例" };
const inheritedSmol = "zcode-agent";
const scoutRoleConfig = `modelRoles:\n  smol: vidaimock-e2e/${inheritedSmol}\n`;

type E2ETarget = "yellow" | "red";

function scenario(zone: E2ETarget) {
  const subagent = zone === "yellow" ? "scan" : "scout";
  const Agent = subagent === "scan" ? "Scan" : "Scout";
  return {
    subagent,
    Agent,
    prompt: `AIReq E2E native ${Agent} inspection`,
    dispatch: "AIReq Scout dispatch verified.",
    firstReport: "AIReq Scout inspection verified.",
    firstAssignment: /AIReq E2E first Scout assignment/,
    secondAssignment: /AIReq E2E second Scout assignment/,
    secondReport: "AIReq second Scout inspection verified.",
    proof: "AIREQ_SCOUT_INITIAL_PROOF\n",
    proofFile: "e2e-aireq-scout-proof.txt",
    secondProofFile: "e2e-aireq-scout-second-proof.txt",
    longPrompt: `AIReq E2E ${Agent} long inspection`,
    backgroundPrompt: `AIReq E2E ${Agent} background inspection`,
    lifecyclePrompt: "AIReq E2E Scout tool lifecycle",
    secondReasoning: "I am checking the second Scout evidence before replying.",
    // VidaiMock's shared SSE fixtures keep the original report wording.
    volumeReportStart: "Scout 长报告开始",
    volumeReportEnd: "Scout 长报告结束",
  };
}

async function holdLinuxRead(path: string) {
  if (process.platform !== "linux") return;
  // Linux 文件租约会阻塞另一进程打开真实文件，直到浏览器已观察到工具执行中。
  const lease = Bun.spawn(
    [
      "python3",
      "-u",
      "-c",
      `
import fcntl, signal, sys
signal.signal(signal.SIGIO, signal.SIG_IGN)
with open(sys.argv[1], "r+b") as file:
    fcntl.fcntl(file, fcntl.F_SETLEASE, fcntl.F_WRLCK)
    print("ready")
    sys.stdin.read()
`,
      path,
    ],
    { stdin: "pipe", stdout: "pipe", stderr: "inherit" },
  );
  let held = true;
  const release = () => {
    if (!held) return;
    held = false;
    lease.stdin.end();
  };
  const ready = await lease.stdout.getReader().read();
  if (!ready.value || new TextDecoder().decode(ready.value).trim() !== "ready") {
    release();
    throw new Error("未能取得子代理测试文件的 Linux 租约。");
  }
  return { release, exited: lease.exited, [Symbol.dispose]: release };
}

type ChildRead = Parameters<WebAIReqAgent["conversationSubagentRowsRangeV4"]>[0];
type ChildPage = NonNullable<Awaited<ReturnType<WebAIReqAgent["conversationSubagentRowsRangeV4"]>>>;
type Subscribe = Parameters<WebAIReqAgent["subscribeConversationV4"]>[0];

function rpcFrame(message: string | Buffer) {
  if (
    typeof message === "string" ||
    message.length <= HEADER_SIZE ||
    message[0] !== ProtocolMessageType.Regular ||
    message.readUInt32BE(9) !== message.length - HEADER_SIZE
  )
    return;
  const reader = new BufferReader(VSBuffer.wrap(message.subarray(HEADER_SIZE)));
  const header = deserialize(reader) as [number, number, string?, string?];
  const [tag, id, , method] = header;
  return { tag, id, method, header, reader };
}

async function initializeConversation(
  agent: Pick<WebAIReqAgent, "helloConversationV4" | "initializeConversationV4">,
  clientId: string,
) {
  // 独立连接也要完成 v4 握手，避免把握手拒绝误当成会话隔离。
  const hello = await agent.helloConversationV4();
  await agent.initializeConversationV4({
    kind: "clientHello",
    protocolVersion: hello.protocolVersion,
    clientId,
  });
}

async function openBusinessConversation(url: URL, signal: AbortSignal) {
  const clientId = url.searchParams.get("clientId");
  if (!clientId) throw new Error("原生连接缺少客户端身份。");
  url.searchParams.delete("pageId");
  const { zcodeAgentService } = await connectViaWebSocket(url.href, { signal });
  await initializeConversation(zcodeAgentService, clientId);
  return zcodeAgentService;
}

function hasRead(page: ChildPage | undefined, callId: string) {
  return (
    page?.rows.some(
      (row) =>
        row.kind === "toolCall" &&
        row.toolCallId.replace(/_dup\d+$/, "") === callId &&
        row.status === "success",
    ) ?? false
  );
}

for (const [zone, agent] of [
  ["yellow", "需求"],
  ["red", "方案"],
] as const) {
  const s = scenario(zone);
  const targetIR = zone === "red" ? redScoutIR : ir;
  const {
    subagent,
    Agent,
    prompt,
    dispatch,
    firstReport,
    firstAssignment,
    secondAssignment,
    secondReport,
    proof,
    proofFile,
    secondProofFile,
    secondReasoning,
  } = s;
  test(`${zone} ${agent}讨论：代理栏随分栏宽度收放并保留模型和草稿`, async ({ page }) => {
    test.setTimeout(60000);
    await page.setViewportSize({ width: 1280, height: 800 });
    const cwd = join(discussionWorkDirectory(zone, project), "scout-layout");
    await mkdir(join(cwd, ".omp"), { recursive: true });
    await writeFile(join(cwd, ".omp", "config.yml"), scoutRoleConfig);
    await startDiscussionProject(page, zone, project, {
      workDirectory: cwd,
      requirements: zone === "red" ? [layoutIR] : undefined,
    });
    await writeFile(join(cwd, proofFile), proof);
    await writeFile(join(cwd, secondProofFile), proof);
    const chat = await openDiscussion(page, agent, layoutIR);
    const models = discussionModels(page, chat.composerGroup);
    await models.trigger.click();
    await expect(models.row("smol")).toContainText(inheritedSmol);
    await models.choose("smol", "zcode-child");
    await models.close();
    await chat.workspace.getByRole("button", { name: "查看云龙原文", exact: true }).click();
    const strip = chat.workspace.getByRole("group", { name: "代理对话" });
    await expect(strip).toHaveCount(0);
    await chat.composer.fill(prompt);
    await chat.send.click();
    const buttons = strip.getByRole("button");
    const selected = strip.getByRole("button", { name: new RegExp("^" + subagent + " 2 ·") });
    await expect(selected).toContainText("zcode-child", { timeout: 30000 });
    await expect(buttons.nth(1)).toHaveAccessibleName(new RegExp("^" + subagent + " 2 · 执行中"));
    await expect(buttons.nth(2)).toContainText("zcode-child");
    await expect(chat.timeline.getByText(dispatch, { exact: true })).toBeVisible({
      timeout: 30000,
    });
    await chat.composer.fill("主对话草稿");
    await selected.click();
    await expect(chat.timeline.getByText(secondReport, { exact: true })).toBeVisible();
    const divider = page.locator('[data-aireq-split="chat"]').getByRole("separator");
    const moveTo = async (width: number) => {
      const handle = (await divider.boundingBox())!;
      const y = handle.y + handle.height / 2;
      const x = handle.x + handle.width / 2;
      const current = (await strip.boundingBox())!.width;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + width - current, y, { steps: 6 });
      await page.mouse.up();
      await expect(selected).toHaveAttribute("aria-pressed", "true");
      await expect(selected).toContainText("zcode-child");
      expect(
        await strip.evaluate(
          (el) =>
            el.scrollWidth <= el.clientWidth &&
            new Set(
              [...el.querySelectorAll(":scope > button")].map((b) => b.getBoundingClientRect().top),
            ).size === 1,
        ),
      ).toBe(true);
    };
    await moveTo(340);
    await expect(buttons.last()).toHaveAccessibleName("其余 1 个");
    const menu = page.getByRole("dialog", { name: "代理对话" });
    await buttons.last().click();
    await expect(menu.getByRole("button")).toHaveCount(1);
    await expect(menu.getByRole("button")).toContainText("zcode-child");
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await moveTo(245);
    await expect(buttons).toHaveCount(2);
    await selected.click();
    await expect(menu.getByRole("button")).toHaveCount(2);
    await expect(menu.getByRole("button").first()).toHaveAttribute("aria-pressed", "true");
    await menu.getByRole("button").last().click();
    await expect(chat.timeline.getByText(firstReport, { exact: true })).toBeVisible();
    {
      const handle = (await divider.boundingBox())!;
      await page.mouse.move(handle.x + handle.width / 2, handle.y + 40);
      await page.mouse.down();
      await page.mouse.move(handle.x + 380, handle.y + 40, { steps: 6 });
      await page.mouse.up();
      await expect(buttons).toHaveCount(3);
      await expect(buttons.nth(1)).toHaveAttribute("aria-pressed", "true");
      await buttons.first().click();
      await expect(chat.composer).toHaveText("主对话草稿");
    }
  });

  test(`${zone} ${agent}讨论：原生 ${Agent} 运行中与结束后只读、独立历史及边界恢复`, async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width: 1100, height: 700 });
    const childPages = new Map<string, { request: ChildRead; transcript: ChildPage }>();
    let connection: string | undefined;
    let watchOther = false;
    let otherTarget: Subscribe | undefined;
    await page.routeWebSocket(
      (url) => url.pathname === "/ws",
      (client) => {
        const server = client.connectToServer();
        const pending = new Map<number, ChildRead>();
        client.onMessage((message) => {
          const rpc = rpcFrame(message);
          if (rpc?.tag === RequestType.Promise) {
            if (rpc.method === "conversationSubagentRowsRangeV4") {
              const [request] = deserialize(rpc.reader) as [ChildRead];
              pending.set(rpc.id, request);
              connection ??= client.url();
            } else if (rpc.method === "subscribeConversationV4" && watchOther) {
              [otherTarget] = deserialize(rpc.reader) as [Subscribe];
            }
          }
          server.send(message);
        });
        server.onMessage((message) => {
          const rpc = rpcFrame(message);
          if (
            rpc?.tag === ResponseType.PromiseSuccess ||
            rpc?.tag === ResponseType.PromiseError ||
            rpc?.tag === ResponseType.PromiseErrorObj
          ) {
            const request = pending.get(rpc.id);
            pending.delete(rpc.id);
            if (request && rpc.tag === ResponseType.PromiseSuccess) {
              const transcript = deserialize(rpc.reader) as ChildPage | null;
              if (transcript) childPages.set(request.agentId, { request, transcript });
            }
          }
          client.send(message);
        });
      },
    );

    const cwd = join(discussionWorkDirectory(zone, project), "agent-history");
    await mkdir(join(cwd, ".omp"), { recursive: true });
    await writeFile(join(cwd, ".omp", "config.yml"), scoutRoleConfig);
    await startDiscussionProject(page, zone, project, {
      workDirectory: cwd,
      requirements: zone === "red" ? [targetIR, otherIR] : undefined,
    });
    // 原生研究子代理继承已配置的项目工作目录；只有真实读到证据，首个子代理才会触发第二个。
    await writeFile(join(cwd, proofFile), proof);
    const secondProof = join(cwd, secondProofFile);
    await writeFile(secondProof, proof);
    using pendingProof = await holdLinuxRead(secondProof);
    // 文件租约只有 Linux 可用；非 Linux 时下面的工具执行中读取断言整段不执行，标注出来避免绿灯被当成已覆盖。
    if (!pendingProof)
      test.info().annotations.push({
        type: "platform-skip",
        description: `仅 Linux 覆盖 ${subagent} 工具执行中的读取状态`,
      });
    const chat = await openDiscussion(page, agent, targetIR);
    const models = discussionModels(page, chat.composerGroup);
    await models.trigger.click();
    await expect(models.row("smol")).toContainText(inheritedSmol);
    await models.choose("smol", "zcode-child");
    await models.close();
    const strip = chat.workspace.getByRole("group", { name: "代理对话", exact: true });
    const chip = (name: string) =>
      strip.getByRole("button", { name: new RegExp("^" + name + "(?: ·|$)") });
    const main = chip("主代理");
    const first = chip(`${subagent} 1 · 已执行`);
    const secondRunning = chip(`${subagent} 2 · 执行中`);
    const secondDone = chip(`${subagent} 2 · 已执行`);
    const line = (text: string) => chat.timeline.getByText(text, { exact: true });
    const userLine = (text: string) =>
      chat.timeline.locator("[data-v4-user-input-bubble]").getByText(text, { exact: true });
    const expectOrder = async (names: string[]) => {
      const chips = strip.getByRole("button");
      await expect(chips).toHaveCount(names.length);
      for (const [index, name] of names.entries())
        await expect(chips.nth(index)).toHaveAccessibleName(new RegExp("^" + name + "(?: ·|$)"));
    };
    const expectReadOnly = async () => {
      await expect(chat.workspace.getByRole("textbox")).toHaveCount(0);
      await expect(chat.workspace.getByRole("button", { name: /^发送(?:给|$)/ })).toHaveCount(0);
      await expect(
        chat.workspace.getByRole("button", { name: "核对发送结果", exact: true }),
      ).toHaveCount(0);
      await expect(chat.workspace.getByRole("button", { name: "添加", exact: true })).toHaveCount(0);
      await expect(models.trigger).toHaveCount(0);
      await expect(chat.stop).toBeHidden();
      await expect(sessionStatusTrigger(chat.workspace)).toBeHidden();
    };
    const findChild = (callId: string) =>
      [...childPages.values()].find(({ transcript }) => hasRead(transcript, callId));

    await expect(strip).toHaveCount(0);
    const dock = chat.workspace.locator("[data-v4-composer-dock]");
    await expect
      .poll(async () => {
        const [outer, composer] = await Promise.all([
          dock.boundingBox(),
          chat.composerGroup.boundingBox(),
        ]);
        return outer && composer ? Math.abs(composer.y - outer.y) : Infinity;
      })
      .toBeLessThanOrEqual(2);
    await chat.workspace.getByRole("button", { name: "查看云龙原文", exact: true }).click();
    const originalDocument = page
      .getByRole("complementary", { name: "右侧工作区", exact: true })
      .getByRole("tab", { name: `${targetIR.title} · 云龙原文`, exact: true });
    await expect(originalDocument).toHaveAttribute("aria-selected", "true");

    await chat.composer.fill(prompt);
    await chat.send.click();
    await expect(secondRunning).toBeVisible({ timeout: 45_000 });
    expect(await strip.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await expect
      .poll(async () => {
        const [history, agents] = await Promise.all([
          chat.timeline.boundingBox(),
          strip.boundingBox(),
        ]);
        return history && agents ? history.y + history.height - agents.y : Infinity;
      })
      .toBeLessThanOrEqual(1);
    await expectOrder(["主代理", `${subagent} 2 · 执行中`, `${subagent} 1 · 已执行`]);
    await expect(main).toHaveAttribute("aria-pressed", "true");
    const statusPanel = page.locator('[data-slot="hover-card-content"]').filter({
      hasText: "上下文容量",
    });
    const runningScouts = statusPanel.getByText("运行中的子代理", { exact: true });
    await sessionStatusTrigger(chat.composerGroup).hover();
    await expect(statusPanel).toBeVisible();
    await expect(runningScouts.locator("xpath=following-sibling::*[1]")).toHaveText("1");
    await page.keyboard.press("Escape");
    await secondRunning.click();
    await expectReadOnly();
    await expect(chat.timeline.getByText(secondAssignment)).toBeVisible();
    if (pendingProof) {
      const read = chat.timeline.locator('[data-tool-call-id="e2e-scout-read-second"]');
      try {
        const explore = chat.timeline.getByRole("button", { name: /查阅 1 项/ });
        await expect(explore).toBeVisible();
        if ((await explore.getAttribute("aria-expanded")) === "false") await explore.click();
        await expect(read).toHaveAttribute("data-status", "in_progress");
        await expect(read.getByText(secondProofFile)).toBeVisible();
        await expect(secondRunning).toHaveAttribute("aria-pressed", "true");
      } finally {
        pendingProof.release();
        expect(await pendingProof.exited).toBe(0);
      }
      await expect(read).toHaveAttribute("data-status", "completed");
    }
    // 查阅和思考属于同一折叠组；没有 Linux 文件租约时，前面的读取步骤并未展开它。
    const evidence = chat.timeline.getByRole("button", { name: /^(?:已)?查阅 1 项/ });
    await expect(evidence).toBeVisible();
    if ((await evidence.getAttribute("aria-expanded")) === "false") await evidence.click();
    await expect(
      chat.timeline.locator("[data-reasoning-streaming-text]").filter({
        hasText: secondReasoning,
      }),
    ).toBeVisible();
    await expect(secondRunning).toHaveAttribute("aria-pressed", "true");
    await expect(chat.timeline.getByText("已停止", { exact: true })).toHaveCount(0);
    await expect.poll(() => findChild("e2e-scout-read-second")).toBeDefined();
    const initialSecond = findChild("e2e-scout-read-second")!;
    await expect(line(firstReport)).toHaveCount(0);
    await expect(userLine(prompt)).toHaveCount(0);
    await expect(line(secondReport)).toHaveCount(1, { timeout: 30_000 });
    await expect(secondDone).toHaveAttribute("aria-pressed", "true");
    await expectOrder(["主代理", `${subagent} 2 · 已执行`, `${subagent} 1 · 已执行`]);
    await expectReadOnly();

    await main.click();
    // 恢复父会话的 smol 不应改写已分配原生会话记录中的模型。
    await models.trigger.click();
    await models.restore("smol", inheritedSmol);
    await models.close();
    await expect(secondDone).toContainText("zcode-child");
    await expect(line(dispatch)).toHaveCount(1, { timeout: 30_000 });
    await expect(chat.stop).toBeHidden();
    const history = chat.timeline.getByTestId(new RegExp(`^${TID_CHAT_ASSISTANT_HISTORY_TRIGGER}`));
    const mainHistory = history.last();
    if ((await mainHistory.getAttribute("data-history-open")) === "false")
      await mainHistory.click();
    const spawn = chat.timeline.locator('[data-tool-call-id="e2e-scout-spawn"]');
    await expect(spawn.getByText("分配子代理", { exact: true })).toBeVisible();
    await expect(spawn.getByText("已分配", { exact: true })).toBeVisible();
    const wait = chat.timeline.locator('[data-tool-call-id="e2e-scout-wait"]');
    await expect(wait.getByText("等待子代理", { exact: true })).toBeVisible();
    const waitSummary = wait.getByTestId(testId(TID_TOOL_SUMMARY_TRIGGER, "e2e-scout-wait"));
    if ((await waitSummary.getAttribute("aria-expanded")) === "false") await waitSummary.click();
    await expect(wait.getByText(firstReport, { exact: false })).toBeVisible();
    await expect(wait.getByText(/ · 已完成$/)).toBeVisible();
    await expect(line(secondReport)).toHaveCount(0);
    await sessionStatusTrigger(chat.composerGroup).hover();
    await expect(statusPanel).toBeVisible();
    await expect(runningScouts).toHaveCount(0);
    await page.keyboard.press("Escape");
    const draft = "这份草稿只属于当前讨论主代理。";
    await chat.composer.fill(draft);
    await first.click();
    await expect(chat.timeline.getByText(firstAssignment)).toBeVisible();
    await expect(line(firstReport)).toHaveCount(1);
    const readHistory = chat.timeline
      .getByTestId(new RegExp(`^${TID_CHAT_ASSISTANT_HISTORY_TRIGGER}`))
      .last();
    if ((await readHistory.getAttribute("data-history-open")) === "false")
      await readHistory.click();
    const readGroup = chat.timeline.getByRole("button", { name: /已查阅 1 项/ });
    if ((await readGroup.getAttribute("aria-expanded")) === "false") await readGroup.click();
    const firstRead = chat.timeline.locator('[data-tool-call-id="e2e-scout-read"]');
    await expect(firstRead.getByText(proofFile)).toBeVisible();
    const readSummary = firstRead.getByTestId(testId(TID_TOOL_SUMMARY_TRIGGER, "e2e-scout-read"));
    if ((await readSummary.getAttribute("aria-expanded")) === "false") await readSummary.click();
    await expect(firstRead.getByText(proof.trim())).toBeVisible();

    await expectReadOnly();
    await expect(line(secondReport)).toHaveCount(0);
    await expect(line(dispatch)).toHaveCount(0);
    await expect(originalDocument).toHaveAttribute("aria-selected", "true");
    await expect.poll(() => findChild("e2e-scout-read")).toBeDefined();
    const initialFirst = findChild("e2e-scout-read")!;
    await main.click();
    await expect(chat.composer).toBeEditable();
    await expect(chat.composer).toHaveText(draft);
    await expect(sessionStatusTrigger(chat.composerGroup)).toBeVisible();

    await first.click();
    await expectReadOnly();
    await main.click();
    await expect(chat.composer).toHaveText(draft);

    // 刷新重读原生历史，不恢复上一个页面的主草稿。
    await page.reload();
    await expect(main).toHaveAttribute("aria-pressed", "true");
    await expect(line(dispatch)).toHaveCount(1);
    await expect(chat.composer).toBeEditable();
    await expect(chat.composer).toBeEmpty();
    await chat.composer.fill(draft);
    await models.trigger.click();
    await expect(models.row("smol")).toContainText(inheritedSmol);
    await models.choose("smol", "zcode-child");
    await models.close();
    await first.click();
    await expectReadOnly();
    await expect(line(firstReport)).toHaveCount(1);
    await expect(line(secondReport)).toHaveCount(0);
    await secondDone.click();
    await expectReadOnly();
    await expect(chat.timeline.getByText(secondAssignment)).toBeVisible();
    await expect(line(secondReport)).toHaveCount(1);
    await expect(line(firstReport)).toHaveCount(0);
    await main.click();
    await expect(chat.composer).toHaveText(draft);
    await expect(line(dispatch)).toHaveCount(1);
    await expect(line(secondReport)).toHaveCount(0);

    await chat.back.click();
    await showAllProjectRequirements(page);
    watchOther = true;
    const other = await openDiscussion(page, agent, otherIR);
    watchOther = false;
    await models.trigger.click();
    await expect(models.row("smol")).toContainText(inheritedSmol);
    const otherSmol = await models.openRole("smol");
    await expect(
      otherSmol.getByRole("button", { name: "恢复默认模型", exact: true }),
    ).toHaveCount(0);
    await models.back(otherSmol);
    await models.close();
    await expect(strip).toHaveCount(0);
    await expect(other.timeline.getByText(secondReport, { exact: true })).toHaveCount(0);
    if (!otherTarget || !connection) throw new Error("未捕获原生连接或另一真实 IR 的订阅目标。");
    const { agentId, sessionId, workspacePath, workspaceIdentity } = initialSecond.request;
    expect(otherTarget.sessionId).not.toBe(sessionId);
    const target = { sessionId, workspacePath, workspaceIdentity };
    const lifetime = new AbortController();
    try {
      const url = new URL(connection);
      url.searchParams.set("clientId", randomUUID());
      const aiReq = await openBusinessConversation(url, lifetime.signal);
      const firstId = initialFirst.request.agentId;
      expect(firstId).not.toBe(agentId);
      for (const [initial, report, tool] of [
        [initialFirst, firstReport, "e2e-scout-read"],
        [initialSecond, secondReport, "e2e-scout-read-second"],
      ] as const) {
        const transcript = await aiReq.conversationSubagentRowsRangeV4({
          ...target,
          agentId: initial.request.agentId,
          limit: 50,
        });
        expect(transcript?.atLogEpoch).toBe(initial.transcript.atLogEpoch);
        expect(transcript?.status).toBe("success");
        expect(hasRead(transcript ?? undefined, tool)).toBe(true);
        // 进度和最终报告可在同一条已完成回复中。
        expect(transcript?.rows).toContainEqual(
          expect.objectContaining({
            kind: "assistantText",
            state: "complete",
            text: expect.stringContaining(report),
          }),
        );
      }
      const roster = await aiReq.listConversationSubagentsV4(target);
      expect(new Set(roster.map(({ id }) => id))).toEqual(new Set([firstId, agentId]));
      const parent = await aiReq.conversationRowsRangeV4({ ...target, limit: 100 });
      const originalInput = parent.rows.find(
        (row) => row.kind === "userInput" && row.text === prompt,
      );
      if (!originalInput) throw new Error(`未找到发起 ${Agent} 的原生父输入。`);
      expect(
        parent.rows.filter((row) => row.kind === "turnHeader" && row.rowId > originalInput.rowId),
      ).toHaveLength(0);
      const spawns = parent.rows.flatMap((row) =>
        row.kind === "toolCall" && row.toolName === "vibe_spawn" ? [row.toolCallId] : [],
      );
      const assignments = parent.rows.flatMap((row) =>
        row.kind === "subagent" && row.subagentType === subagent ? [row.parentToolCallId] : [],
      );
      expect(spawns).toHaveLength(2);
      const vibeTools = parent.rows.filter(
        (row) => row.kind === "toolCall" && ["vibe_spawn", "vibe_wait"].includes(row.toolName),
      );
      expect(vibeTools).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            toolName: "vibe_spawn",
            status: "success",
            output: expect.objectContaining({
              text: expect.stringContaining(`Spawned ${subagent} session`),
            }),
          }),
          expect.objectContaining({
            toolName: "vibe_wait",
            status: "success",
            output: expect.objectContaining({
              text: expect.stringContaining(firstReport),
            }),
          }),
        ]),
      );
      expect(assignments).toHaveLength(2);
      expect(new Set(assignments)).toEqual(new Set(spawns));

      const wrongIR = {
        sessionId: otherTarget.sessionId,
        workspacePath: otherTarget.workspacePath,
        workspaceIdentity: otherTarget.workspaceIdentity,
        agentId,
      };
      await expect(
        aiReq.conversationSubagentRowsRangeV4({ ...wrongIR, limit: 20 }),
      ).rejects.toThrow(/会话不存在或当前无法访问/);
      // 同一个工号也不能从自由讨论通道读取业务讨论的子对话。
      const discussionUrl = new URL(url);
      const discussionClientId = randomUUID();
      discussionUrl.searchParams.set("clientId", discussionClientId);
      const { agent: freeDiscussion } = await connectFreeDiscussion(discussionUrl.href, { signal: lifetime.signal });
      await initializeConversation(freeDiscussion, discussionClientId);
      await expect(
        freeDiscussion.conversationSubagentRowsRangeV4({ ...target, agentId, limit: 20 }),
      ).rejects.toThrow(/会话不存在或当前无法访问/);
    } finally {
      lifetime.abort();
    }

    await other.back.click();
    await showAllProjectRequirements(page);
    await openDiscussion(page, agent, targetIR);
    await expect(main).toHaveAttribute("aria-pressed", "true");
    await expect(line(dispatch)).toHaveCount(1);
    await expect(chat.composer).toHaveText(draft);
    await first.click();
    await expectReadOnly();
    await expect(line(firstReport)).toHaveCount(1);
    await secondDone.click();
    await expectReadOnly();
    await expect(line(secondReport)).toHaveCount(1);

    // 拖窄时主代理与当前子代理均不离开可视区。
    await page.getByRole("switch", { name: "动效主题", exact: true }).click();
    for (const [width, height] of [
      [1100, 700],
      [1280, 800],
    ] as const) {
      await page.setViewportSize({ width, height });
      await expectReadOnly();
      const status = secondDone.getByText(/zcode-/);
      // 动效主题切换时按钮颜色正在过渡，读取稳定后的可见对比度。
      const contrast = () =>
        status.evaluate((label) => {
          const canvas = document.createElement("canvas");
          const ctx = canvas.getContext("2d")!;
          const surfaces: string[] = [];
          for (let node = label.parentElement; node; node = node.parentElement) {
            surfaces.push(getComputedStyle(node).backgroundColor);
          }
          const luminance = () => {
            const [r, g, b] = [...ctx.getImageData(0, 0, 1, 1).data].map((channel) => {
              const value = channel / 255;
              return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
            });
            return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
          };
          // 选中态是半透明底色，须叠到讨论背景上再计算。
          ctx.fillStyle = "#fff";
          ctx.fillRect(0, 0, 1, 1);
          for (const color of surfaces.reverse()) {
            ctx.fillStyle = color;
            ctx.fillRect(0, 0, 1, 1);
          }
          const bg = luminance();
          ctx.fillStyle = getComputedStyle(label).color;
          ctx.fillRect(0, 0, 1, 1);
          const fg = luminance();
          return (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
        });
      await expect.poll(contrast).toBeGreaterThanOrEqual(4.5);

      const original = chat.workspace.getByRole("button", { name: "查看云龙原文", exact: true });
      const divider = page.locator('[data-aireq-split="chat"]').getByRole("separator");
      if (!(await divider.isVisible())) await original.click();
      await expect(divider).toBeVisible();
      const handle = (await divider.boundingBox())!;
      const x = handle.x + handle.width / 2;
      const y = handle.y + handle.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x - 300, y, { steps: 6 });
      await page.mouse.up();
      await expect(main).toBeInViewport({ ratio: 0.99 });
      await expect(secondDone).toBeInViewport({ ratio: 0.99 });
      await expect(secondDone).toHaveAttribute("aria-pressed", "true");
      await expect(secondDone).toContainText("zcode-");
      expect(await strip.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      const toggle = strip.locator('button[aria-haspopup="dialog"]');
      if (await toggle.isVisible()) {
        await toggle.click();
        const menu = page.getByRole("dialog", { name: "代理对话" });
        await expect(
          menu.getByRole("button", { name: new RegExp("^" + subagent + " 1 ·") }),
        ).toContainText("zcode-");
        await page.keyboard.press("Escape");
        await expect(secondDone).toHaveAttribute("aria-pressed", "true");
      }
    }
  });
}

const timingScenario = scenario("yellow");
test(`黄区需求讨论：${timingScenario.Agent} 计时递增，完整回复替换不相交的尾页`, async ({
  page,
}) => {
  const { Agent, subagent, proof, proofFile, secondProofFile, prompt, dispatch, secondReport } =
    timingScenario;
  test.skip(process.platform !== "linux", `使用 Linux 文件租约保持 ${Agent} 正在读取`);
  test.setTimeout(75_000);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.addInitScript(() => localStorage.setItem("zcode-performance-mode", "true"));
  let shortTail = false;
  await page.routeWebSocket(
    (url) => url.pathname === "/ws",
    (client) => {
      const server = client.connectToServer();
      client.onMessage((message) => {
        const rpc = shortTail && typeof message !== "string" ? rpcFrame(message) : undefined;
        if (
          rpc?.tag !== RequestType.Promise ||
          rpc.method !== "conversationSubagentRowsRangeV4" ||
          typeof message === "string"
        ) {
          server.send(message);
          return;
        }
        // 缩小读取窗口，让真实 OMP 回复生成没有重叠的新尾页，无需硬塞几十条工具记录。
        const [request] = deserialize(rpc.reader) as [ChildRead];
        const writer = new BufferWriter();
        serialize(writer, rpc.header);
        serialize(writer, [{ ...request, limit: 1 }]);
        const payload = writer.buffer.buffer;
        const frame = Buffer.concat([message.subarray(0, HEADER_SIZE), payload]);
        frame.writeUInt32BE(payload.byteLength, 9);
        server.send(frame);
      });
    },
  );
  const zone = "yellow";
  await startDiscussionProject(page, zone, project);
  const cwd = discussionWorkDirectory(zone, project);
  await mkdir(cwd, { recursive: true });
  await writeFile(join(cwd, proofFile), proof);
  const secondProof = join(cwd, secondProofFile);
  await writeFile(secondProof, proof);
  using pendingProof = await holdLinuxRead(secondProof);
  const chat = await openDiscussion(page, "需求", otherIR);
  await chat.composer.fill(prompt);
  await chat.send.click();

  const running = chat.workspace.getByRole("button", {
    name: new RegExp("^" + `${subagent} 2 · 执行中` + " ·"),
  });
  await expect(running).toBeVisible({ timeout: 35_000 });
  await running.click();
  const working = chat.timeline.getByTestId(TID_CHAT_LOADING);
  await expect(working).toBeVisible();
  await expect(working).toContainText(/工作中\s*\d+\s*秒/);
  const loadingDots = working.locator("[data-chat-loading-icon] circle:not([opacity='0'])");
  const dotPositions = () =>
    loadingDots.evaluateAll((dots) =>
      dots.map((dot) => [dot.getAttribute("cx"), dot.getAttribute("cy")]),
    );
  const staticPositions = await dotPositions();
  expect(staticPositions).not.toHaveLength(0);
  const elapsedSeconds = async () =>
    Number(/工作中\s*(\d+)\s*秒/.exec(await working.innerText())?.[1]);
  const previousSeconds = await elapsedSeconds();
  // 标题承诺计时递增：只比对文本变化会让回退或跳变蒙混过关，必须核对秒数确实变大。
  await expect
    .poll(elapsedSeconds, { timeout: 10_000 })
    .toBeGreaterThanOrEqual(previousSeconds + 1);
  // 性能模式只停用点阵旋转，等待状态与真实计时仍会更新。
  expect(await dotPositions()).toEqual(staticPositions);

  shortTail = true;
  pendingProof?.release();
  // Scan 的中间说明由 mock 的 reasoning 提供，文本可能与其他说明同处一个节点。
  const intermediate = chat.timeline.getByText("已读取第二份材料，正在整理证据。").first();
  await expect(intermediate).toBeVisible();
  await expect(chat.timeline.getByText(secondReport, { exact: true })).toBeHidden();
  await expect(chat.timeline.getByText(secondReport, { exact: true })).toBeVisible({
    timeout: 15_000,
  });
  await expect(
    chat.workspace.getByRole("button", { name: new RegExp("^" + `${subagent} 2 · 已执行` + " ·") }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(working).toBeHidden();
  await chat.workspace.getByRole("button", { name: "主代理", exact: true }).click();
  await expect(chat.timeline.getByText(dispatch, { exact: true })).toBeVisible();
});

async function prepareVolumeFiles(cwd: string, proofToken: string) {
  await mkdir(cwd, { recursive: true });
  const fileIds = ["a", "b"].flatMap((batch) =>
    Array.from({ length: 32 }, (_, index) => `scout-volume-${batch}-${index}`),
  );
  await Promise.all(
    fileIds.map((id) => writeFile(join(cwd, `${id}.txt`), `${proofToken} ${id}\n`)),
  );
  return fileIds;
}

const volumeIR = { id: "IR20990101000007", title: "记录 STA 运行参数" };

const volumeYellow = scenario("yellow");
test(`黄区需求讨论：同一个 ${volumeYellow.Agent} 完成多批工具调用和分段长回复`, async ({
  page,
}) => {
  const { subagent, longPrompt, proof, volumeReportStart, volumeReportEnd } = volumeYellow;
  test.setTimeout(45_000);
  let connection: string | undefined;
  let target: Subscribe | undefined;
  await page.routeWebSocket(
    (url) => url.pathname === "/ws",
    (client) => {
      const server = client.connectToServer();
      client.onMessage((message) => {
        const rpc = rpcFrame(message);
        if (rpc?.tag === RequestType.Promise && rpc.method === "subscribeConversationV4") {
          connection = client.url();
          [target] = deserialize(rpc.reader) as [Subscribe];
        }
        server.send(message);
      });
    },
  );

  const zone = "yellow";
  await startDiscussionProject(page, zone, project);
  const toolIds = await prepareVolumeFiles(discussionWorkDirectory(zone, project), proof.trim());
  await page.setViewportSize({ width: 1100, height: 700 });
  const chat = await openDiscussion(page, "需求", volumeIR);
  await chat.workspace.getByRole("button", { name: "查看云龙原文", exact: true }).click();
  await expect(
    chat.workspace.getByRole("button", { name: "插入云龙原文", exact: true }),
  ).toBeVisible();
  await expect(chat.workspace.getByRole("button", { name: "画图", exact: true })).toBeVisible();
  const models = discussionModels(page, chat.composerGroup);
  await models.trigger.click();
  await expect(models.row("default")).toContainText("zcode-chat");
  await models.close();
  const toolbar = chat.workspace.locator("[data-composer-toolbar]:visible");
  await expect
    .poll(() =>
      toolbar.evaluate((element) => {
        const leading = element.querySelector("[data-composer-leading-actions]")!;
        const trailing = element.querySelector("[data-composer-trailing-actions]")!;
        const a = leading.getBoundingClientRect();
        const b = trailing.getBoundingClientRect();
        return (
          (a.right <= b.left || a.bottom <= b.top) &&
          b.right <= element.getBoundingClientRect().right + 1
        );
      }),
    )
    .toBe(true);
  await chat.composer.fill(longPrompt);
  await chat.send.click();

  const strip = chat.workspace.getByRole("group", { name: "代理对话", exact: true });
  const running = strip.getByRole("button", {
    name: new RegExp("^" + `${subagent} · 执行中` + " ·"),
  });
  const completed = strip.getByRole("button", {
    name: new RegExp("^" + `${subagent} · 已执行` + " ·"),
  });
  const main = strip.getByRole("button", { name: "主代理", exact: true });
  const waiting = main.getByText("等待子代理", { exact: true });
  const started = chat.timeline.getByText(volumeReportStart, { exact: true });
  const ended = chat.timeline.getByText(volumeReportEnd, { exact: true });
  await expect(running.getByText("执行中", { exact: true })).toBeVisible({ timeout: 15_000 });
  const shell = chat.workspace.locator("[data-composer-shell]:visible");
  const timelineHeight = async () => (await chat.timeline.boundingBox())?.height ?? 0;
  const parentHeight = await timelineHeight();
  await running.click();
  await expect(shell).toHaveCount(0);
  await expect.poll(timelineHeight).toBeGreaterThan(parentHeight);
  await expect(started).toBeVisible();
  await expect(waiting).toBeVisible();
  await expect(ended).toBeHidden();
  await expect(chat.timeline.getByTestId(TID_CHAT_LOADING)).toBeVisible();
  await main.click();
  await expect(started).toBeHidden();
  await expect(running).toBeVisible();
  await running.click();
  await expect(started).toBeVisible();
  await expect(ended).toBeVisible({ timeout: 12_000 });
  await expect(chat.timeline.getByRole("heading", { name: /材料核对 \d+/ })).toHaveCount(24);
  await expect(completed).toHaveAttribute("aria-pressed", "true");
  await expect(completed.getByText("已执行", { exact: true })).toBeVisible();
  await expect(chat.timeline.getByTestId(TID_CHAT_LOADING)).toBeHidden();
  for (const width of [1100, 1280]) {
    await page.setViewportSize({ width, height: width === 1100 ? 700 : 800 });
    await main.click();
    await expect(shell).toBeVisible();
    const parent = await timelineHeight();
    await completed.click();
    await expect(shell).toHaveCount(0);
    await expect.poll(timelineHeight).toBeGreaterThan(parent);
  }

  if (!connection || !target) throw new Error("未观察到需求讨论的原生订阅。");
  const lifetime = new AbortController();
  try {
    const url = new URL(connection);
    url.searchParams.set("clientId", randomUUID());
    const agent = await openBusinessConversation(url, lifetime.signal);
    const parent = {
      sessionId: target.sessionId,
      workspacePath: target.workspacePath,
      workspaceIdentity: target.workspaceIdentity,
    };
    const children = await agent.listConversationSubagentsV4(parent);
    expect(children).toHaveLength(1);
    const range = {
      ...parent,
      agentId: children[0]!.id,
      limit: PROTOCOL_V4_LIMITS.snapshotTailWindowRows,
    };
    const latest = await agent.conversationSubagentRowsRangeV4(range);
    expect(latest?.hasMore).toBe(true);
    const older = await agent.conversationSubagentRowsRangeV4({
      ...range,
      beforeRowId: latest!.rows[0]!.rowId,
    });
    expect(older?.hasMore).toBe(false);
    const completedReads = [...older!.rows, ...latest!.rows].flatMap((row) =>
      row.kind === "toolCall" && row.toolName === "read" && row.status === "success"
        ? [row.toolCallId]
        : [],
    );
    expect(completedReads.sort()).toEqual(
      toolIds.map((id) => `e2e-${id.replace("volume-", "volume-read-")}`).sort(),
    );
  } finally {
    lifetime.abort();
  }
  await main.click();
  await expect(
    chat.timeline.getByText("主代理收到 Scout 长调研结果。", { exact: true }),
  ).toBeVisible();
  await expect(waiting).toBeHidden();
});

const volumeRed = scenario("red");
test(`红区方案讨论：主代理回复后保持 ${volumeRed.Agent} 后台状态直到结算`, async ({ page }) => {
  const { subagent, backgroundPrompt, proof, volumeReportEnd } = volumeRed;
  test.setTimeout(45_000);
  const zone = "red";
  await startDiscussionProject(page, zone, project, { requirements: [volumeIR] });
  await prepareVolumeFiles(discussionWorkDirectory(zone, project), proof.trim());
  const chat = await openDiscussion(page, "方案", volumeIR);
  await chat.composer.fill(backgroundPrompt);
  await chat.send.click();

  const strip = chat.workspace.getByRole("group", { name: "代理对话", exact: true });
  const main = strip.getByRole("button", { name: "主代理", exact: true });
  const background = "1 个子代理在后台运行";
  await expect(chat.timeline.getByText("已安排 Scout 在后台调研。", { exact: true })).toBeVisible();
  // 有历史代理时，空间不足会把状态文字折叠成图标，但它仍由按钮的无障碍描述公开。
  await expect(main).toHaveAccessibleDescription(background);
  await expect(chat.composer).toBeEditable();
  await expect(chat.stop).toBeHidden();
  await page.getByRole("button", { name: "最近讨论", exact: true }).click();
  const recent = page.getByRole("menu", { name: "最近讨论", exact: true });
  const entry = recent.getByRole("menuitem", { name: /记录 STA 运行参数/ });
  await expect(entry.getByText("正在处理", { exact: true })).toBeVisible();
  await expect(entry.getByText("正在处理", { exact: true })).toBeHidden({ timeout: 18_000 });
  await page.keyboard.press("Escape");
  await expect(main).not.toHaveAccessibleDescription(background);
  const completed = page.getByRole("button", {
    name: new RegExp(`^${subagent} · 已执行 · e2e-scout-volume ·`),
  });
  if (!(await completed.isVisible())) {
    await strip.getByRole("button", { name: /^其余 \d+ 个$/ }).press("Enter");
  }
  await completed.click();
  await expect(chat.timeline.getByText(volumeReportEnd, { exact: true })).toBeVisible();
});

const lifecycle = scenario("yellow");
test(`黄区需求讨论：主代理查看、发消息与停止子代理显示原生工具结果`, async ({ page }) => {
  const { proof, proofFile, lifecyclePrompt } = lifecycle;
  test.setTimeout(90_000);
  const zone = "yellow";
  await startDiscussionProject(page, zone, project);
  const cwd = discussionWorkDirectory(zone, project);
  await mkdir(cwd, { recursive: true });
  await writeFile(join(cwd, proofFile), proof);
  const chat = await openDiscussion(page, "需求", ir);
  await chat.composer.fill(lifecyclePrompt);
  await chat.send.click();
  const verified = "AIReq Scout lifecycle verified.";
  await expect(chat.timeline.getByText(verified)).toBeVisible({ timeout: 35_000 });

  async function openHistory() {
    const history = chat.timeline
      .getByTestId(new RegExp(`^${TID_CHAT_ASSISTANT_HISTORY_TRIGGER}`))
      .last();
    if ((await history.getAttribute("data-history-open")) === "false") await history.click();
  }

  await openHistory();
  for (const [operation, name, result] of [
    ["spawn", "分配子代理", /子代理：e2e-vibe-lifecycle/],
    ["list", "查看子代理", /e2e-vibe-lifecycle · (启动中|执行中|空闲|已退出)/],
    ["send", "向子代理发消息", /子代理：e2e-vibe-lifecycle/],
    ["kill", "停止子代理", /已取消进行中的轮次|已关闭子代理会话/],
  ] as const) {
    const callId = `e2e-scout-lifecycle-${operation}`;
    const card = chat.timeline.locator(`[data-tool-call-id="${callId}"]`);
    await expect(card.getByText(name, { exact: true })).toBeVisible();
    const toggle = card.getByTestId(testId(TID_TOOL_SUMMARY_TRIGGER, callId));
    if ((await toggle.getAttribute("aria-expanded")) === "false") await toggle.click();
    await expect(card.getByText(result)).toBeVisible();
  }
  const send = chat.timeline.locator('[data-tool-call-id="e2e-scout-lifecycle-send"]');
  const message = send.getByText("Inspect the evidence again.", { exact: true });
  await expect(send.getByText("发送内容", { exact: true })).toBeVisible();
  await expect(message).toBeVisible();
  await expect(send.getByText(/投递状态|已启动新一轮|已交给当前轮|已排入下一轮/)).toHaveCount(0);

  await page.reload();
  await expect(chat.timeline.getByText(verified)).toBeVisible();
  await openHistory();
  const toggle = send.getByTestId(testId(TID_TOOL_SUMMARY_TRIGGER, "e2e-scout-lifecycle-send"));
  if ((await toggle.getAttribute("aria-expanded")) === "false") await toggle.click();
  await expect(message).toBeVisible();
  await expect(send.getByText(/投递状态|已启动新一轮|已交给当前轮|已排入下一轮/)).toHaveCount(0);
});

test("黄区需求讨论：子代理分配失败显示安全的重试指引", async ({ page }) => {
  await startDiscussionProject(page, "yellow", project);
  const chat = await openDiscussion(page, "需求", otherIR);
  await chat.composer.fill("AIReq E2E Scan rejected spawn");
  await chat.send.click();
  const reply = chat.timeline.getByText("子代理分配失败，调研尚未开始。", { exact: true });
  const history = chat.timeline
    .getByTestId(new RegExp(`^${TID_CHAT_ASSISTANT_HISTORY_TRIGGER}`))
    .last();
  const card = chat.timeline.locator('[data-tool-call-id="e2e-scout-rejected-spawn"]');
  const failureReason = card.getByRole("button", { name: "查看失败原因", exact: true });
  const recovery = card.getByText("未能启动子代理。请确认所选子代理可用，再重试调研。", {
    exact: true,
  });
  async function openFailedAssignment() {
    await expect(reply).toBeVisible();
    if ((await history.getAttribute("data-history-open")) === "false") await history.click();
    await expect(card.getByText("执行失败", { exact: true })).toBeVisible();
    await expect(failureReason).toBeVisible();
  }

  await openFailedAssignment();
  const details = card.getByTestId(testId(TID_TOOL_SUMMARY_TRIGGER, "e2e-scout-rejected-spawn"));
  await expect(card.getByText(/继续前先核对本次操作/)).toHaveCount(0);
  const toolExpansion = await details.getAttribute("aria-expanded");
  await failureReason.focus();
  await failureReason.press("Enter");
  await expect(failureReason).toHaveAttribute("aria-expanded", "true");
  expect(await details.getAttribute("aria-expanded")).toBe(toolExpansion);
  await expect(recovery).toBeVisible();
  await expect(card.getByText(/e2e-invalid-agent|Validation failed/)).toHaveCount(0);

  await page.reload();
  await openFailedAssignment();
  await failureReason.click();
  await expect(recovery).toBeVisible();
  await expect(card.getByText(/e2e-invalid-agent|Validation failed/)).toHaveCount(0);
});
