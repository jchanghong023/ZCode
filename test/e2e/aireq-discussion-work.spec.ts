import { expect, test, type Locator } from "@playwright/test";
import { BufferReader, deserialize, ProtocolMessageType, VSBuffer } from "@zcode/rpc";
import {
  conversationTopicWireFrameSchema,
  type SessionUsageState,
} from "@zcode/shared/zcode-protocol-v4";
import { RequestType, ResponseType } from "../../packages/rpc/src/channels.shared.ts";
import { HEADER_SIZE } from "../../packages/rpc/src/protocol.ts";
import {
  openDiscussion,
  requirementsModelId,
  startDiscussionProject,
} from "./aireq-discussion-browser.ts";
import { expectSessionStatus, sessionStatusTrigger } from "./session-status-browser.ts";

const project = "工作台开发";
const todoIR = { id: "IR20990101000009", title: "LVS 差异归类" };
const otherIR = { id: "IR20990101000004", title: "展示最近访问的项目" };
const prompt = "AIReq E2E native Todo updates";
const reply = "AIReq Todo verification finished.";
const item = "Verify isolated requirements workspace";

async function expectSameColumn(top: Locator, bottom: Locator) {
  await expect
    .poll(async () => {
      const [a, b] = await Promise.all([top.boundingBox(), bottom.boundingBox()]);
      return a && b ? Math.abs(a.x + a.width / 2 - b.x - b.width / 2) : Infinity;
    })
    .toBeLessThanOrEqual(2);
}

function rpcFrame(message: string | Buffer) {
  if (
    typeof message === "string" ||
    message.length <= HEADER_SIZE ||
    message[0] !== ProtocolMessageType.Regular ||
    message.readUInt32BE(9) !== message.length - HEADER_SIZE
  )
    return;
  const reader = new BufferReader(VSBuffer.wrap(message.subarray(HEADER_SIZE)));
  const [tag, , , method] = deserialize(reader) as [number, number, string?, string?];
  return { tag, method, reader };
}

for (const [zone, agent] of [
  ["yellow", "需求"],
  ["red", "方案"],
] as const) {
  test(`${zone} ${agent}讨论：原生思考和 Todo 在分栏中更新，状态圆环保留低缓存命中率且不串 IR`, async ({
    page,
  }, testInfo) => {
    test.setTimeout(90_000);
    await page.emulateMedia({ reducedMotion: "reduce" });
    const mode = zone === "red" ? "solution" : "requirements";
    let oldUsage: SessionUsageState | undefined;
    let oldTopic: string | undefined;
    let holdOldUsage = false;
    let releaseOldUsage: (() => void) | undefined;
    await page.routeWebSocket(
      (url) => url.pathname === "/ws",
      (client) => {
        const server = client.connectToServer();
        client.onMessage((message) => {
          const rpc = rpcFrame(message);
          if (rpc?.tag === RequestType.Promise && rpc.method === "sendConversationCommandV4") {
            const [{ envelope }] = deserialize(rpc.reader) as [
              { envelope: { type: string; sessionId: string | null; payload?: { text?: string } } },
            ];
            if (
              envelope.type === "sendText" &&
              envelope.sessionId &&
              envelope.payload?.text === prompt
            ) {
              oldTopic = `conversation/${envelope.sessionId}`;
            }
          }
          server.send(message);
        });
        server.onMessage((message) => {
          const rpc = oldTopic ? rpcFrame(message) : undefined;
          if (rpc?.tag === ResponseType.EventFire) {
            const parsed = conversationTopicWireFrameSchema.safeParse(deserialize(rpc.reader));
            if (
              parsed.success &&
              parsed.data.kind === "complete" &&
              parsed.data.topic === oldTopic
            ) {
              const { payload } = parsed.data.frame;
              if (payload.kind === "snapshot") {
                oldUsage = payload.snapshot.usage;
              } else {
                if (
                  holdOldUsage &&
                  !releaseOldUsage &&
                  parsed.data.deliveryKind === "online" &&
                  payload.deltas.some(
                    (delta) =>
                      delta.op === "state.updated" &&
                      delta.patch.control === undefined &&
                      delta.patch.usage?.activeModel?.modelId === requirementsModelId &&
                      delta.patch.usage.activeMode === mode &&
                      delta.patch.usage.cumulative.cacheReadTokens > 0,
                  )
                ) {
                  // 只扣留原始帧；后续原生帧仍可触发正常恢复。
                  releaseOldUsage = () => client.send(message);
                  return;
                }
                for (const delta of payload.deltas) {
                  if (delta.op === "state.updated" && delta.patch.usage)
                    oldUsage = delta.patch.usage;
                }
              }
            }
          }
          client.send(message);
        });
      },
    );

    await page.setViewportSize({ width: 1440, height: 900 });
    await startDiscussionProject(page, zone, project, {
      requirements: zone === "red" ? [todoIR, otherIR] : undefined,
    });
    const chat = await openDiscussion(page, agent, todoIR);
    // 浏览器上下文隔离不清除已共享的 IR 讨论；用产品入口从空历史开始验证未知用量。
    const clear = chat.composerGroup.getByRole("button", { name: "清空聊天记录", exact: true });
    if (await clear.isEnabled()) {
      await clear.click();
      await page
        .getByRole("alertdialog", { name: "清空这场讨论的聊天记录？", exact: true })
        .getByRole("button", { name: "清空聊天记录", exact: true })
        .click();
      await expect(clear).toBeDisabled();
      await expect(chat.composer).toBeEditable();
    }
    const ring = sessionStatusTrigger(chat.composerGroup);
    const panel = page
      .locator('[data-slot="hover-card-content"]')
      .filter({ hasText: "上下文容量" });
    const side = page.getByRole("complementary", { name: "右侧工作区", exact: true });
    const source = chat.workspace.getByRole("button", { name: "查看云龙原文", exact: true });
    const summary = chat.workspace.getByRole("complementary", { name: "状态", exact: true });
    const turn = chat.timeline.locator("[data-v4-turn-unit]").filter({ hasText: prompt });
    const thought = turn.getByRole("button", { name: /^(?:正在思考|思考 持续了)/ });
    const draft = "核对待办时保留这份未发送草稿。";
    await expect(ring).toHaveAccessibleName(/^当前会话状态：.*未知/);
    await ring.hover();
    await expect(panel).toBeVisible();
    await expect(panel.getByRole("progressbar")).toHaveCount(0);
    await expect(panel.getByText("缓存命中率", { exact: true })).toHaveCount(0);
    await expect(panel.getByText("生成速率", { exact: true })).toHaveCount(0);
    await page.keyboard.press("Escape");

    await chat.composer.fill(prompt);
    await chat.send.click();
    const work = turn.getByRole("button", { name: /^工作过程(?: · |$)/ });
    const streamingThought = turn.getByRole("button", { name: /^正在思考/ });
    await expect(streamingThought.or(work).first()).toBeVisible({ timeout: 30_000 });
    const foldedWork = work.and(turn.locator('button[aria-expanded="false"]'));
    if (await foldedWork.isVisible()) await foldedWork.click();
    const runningLabel = streamingThought.locator("[data-reasoning-label] .animated-gradient-text");
    await expect(runningLabel).toHaveText("正在思考");
    await expect(runningLabel).toHaveCSS("animation-name", "none");
    await expect(runningLabel).toHaveCSS("background-image", "none");
    expect(
      await runningLabel.evaluate((element) => {
        const css = getComputedStyle(element);
        return (
          css.webkitTextFillColor === css.color &&
          css.color !== "transparent" &&
          css.color !== "rgba(0, 0, 0, 0)"
        );
      }),
    ).toBe(true);
    // 用真实 Tab 导航触发键盘焦点样式，再通过原生按钮的 Space 激活折叠。
    await streamingThought.focus();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Shift+Tab");
    await expect(streamingThought).toBeFocused();
    await expect(streamingThought).not.toHaveCSS("box-shadow", "none");
    await testInfo.attach("reduced-motion-reasoning-focus", {
      body: await streamingThought.locator("..").screenshot(),
      contentType: "image/png",
    });
    await page.keyboard.press("Space");
    if (await foldedWork.isVisible()) await foldedWork.click();
    await expect(thought).toHaveAttribute("aria-expanded", "true");
    await expect(
      turn.getByText("I will track the isolated AIReq work.", { exact: true }),
    ).toBeVisible();
    const expectSummaryAboveHistory = async () => {
      await expect
        .poll(async () => {
          const [progress, history] = await Promise.all([
            summary.boundingBox(),
            chat.timeline.boundingBox(),
          ]);
          return progress && history ? progress.y + progress.height - history.y : Infinity;
        })
        .toBeLessThanOrEqual(1);
    };
    const expand = summary.getByRole("button", { name: "展开状态", exact: true });
    await expect(expand).toBeVisible({ timeout: 30_000 });
    await expect(summary).toHaveAttribute("data-state", "collapsed");
    await expectSummaryAboveHistory();
    await expand.click();
    // 状态面板直接渲染 V4 的 inProgress，不使用原生工具输入的 in_progress。
    const activeTodos = summary.locator('[data-plan-status="inProgress"]');
    await expect(activeTodos.getByText(item, { exact: true })).toBeVisible();
    await expect(summary.getByText("0/1", { exact: true })).toBeVisible();
    await summary.getByRole("button", { name: "收起为胶囊", exact: true }).press("Escape");
    await expect(summary).toHaveAttribute("data-state", "collapsed");
    await expect(expand).toBeFocused();
    await expect(chat.stop).toBeVisible();
    await expand.click();
    holdOldUsage = true;
    await expectSummaryAboveHistory();
    await expect(chat.stop).toBeVisible();
    await expect(turn.getByText(reply, { exact: true })).toBeVisible({ timeout: 30_000 });
    await expect(chat.stop).toBeHidden();
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"], {
      origin: new URL(page.url()).origin,
    });
    await turn.getByRole("button", { name: "复制", exact: true }).last().click();
    await expect(turn.getByRole("status").filter({ hasText: "已复制" })).toHaveText("已复制");
    await expect
      .poll(() => page.evaluate(async () => (await navigator.clipboard.readText()).trim()))
      .toBe(reply);
    await expect.poll(() => releaseOldUsage).toBeDefined();
    if (await foldedWork.isVisible()) await foldedWork.click();
    // Completion may replace the streaming summary with a collapsed finished row.
    if ((await thought.getAttribute("aria-expanded")) !== "true") await thought.click();
    await expect(thought).toHaveAttribute("aria-expanded", "true");
    await expect(
      turn.getByText("I will track the isolated AIReq work.", { exact: true }),
    ).toBeVisible();
    await expect(activeTodos).toHaveCount(0);
    await expect(summary.getByText("1/1", { exact: true })).toBeVisible();
    await expect(turn.getByText(item, { exact: true }).first()).toBeVisible();
    async function expectOriginalStatus(send?: Locator) {
      if (!oldUsage) throw new Error("未捕获原讨论的真实用量状态。");
      // OMP 累计值还包含有用量的标题请求，不能只按三次 Todo 主请求计算。
      const { inputTokens, cacheReadTokens, cacheWriteTokens } = oldUsage.cumulative;
      expect(cacheReadTokens).toBeGreaterThan(0);
      const rate = (100 * cacheReadTokens) / (inputTokens + cacheReadTokens + cacheWriteTokens);
      expect(rate).toBeLessThan(78);
      await expectSessionStatus(
        page,
        chat.composerGroup,
        false,
        { context: "known", model: requirementsModelId, mode, cache: `${rate.toFixed(2)}%` },
        send,
      );
    }
    await expectOriginalStatus(chat.send);
    await ring.focus();
    await expect(panel).toBeVisible();
    await expect(panel.getByText("思考档位", { exact: true })).toBeVisible();
    await expect(panel.getByText("运行中的子代理", { exact: true })).toHaveCount(0);
    await page.keyboard.press("Escape");

    await chat.composer.fill(draft);
    for (const size of [
      { width: 1440, height: 900 },
      { width: 1100, height: 700 },
    ]) {
      await page.setViewportSize(size);
      await source.click();
      await expect(
        side.getByRole("tab", { name: `${todoIR.title} · 云龙原文`, exact: true }),
      ).toBeVisible();
      const bubble = turn.locator("[data-v4-user-input-bubble]");
      await expect(bubble).toBeVisible();
      await expectSameColumn(turn, chat.composerGroup);
      await expectSummaryAboveHistory();
      await side.getByRole("button", { name: "收起文档", exact: true }).click();
      await expect(side).toBeHidden();
      await expectSameColumn(turn, chat.composerGroup);
      await expect(chat.composer).toHaveText(draft);
    }

    await chat.back.click();
    const other = await openDiscussion(page, agent, otherIR);
    await expect(other.timeline.getByText(reply, { exact: true })).toHaveCount(0);
    const otherRing = sessionStatusTrigger(other.composerGroup);
    await expect(otherRing).toBeVisible();
    const otherContext = await otherRing.getAttribute("aria-label");
    expect(otherContext).toBeTruthy();
    releaseOldUsage!();
    await otherRing.hover();
    await expect(panel).toBeVisible();
    await expect(panel.getByText("缓存命中率", { exact: true })).toHaveCount(0);
    await expect(otherRing).toHaveAccessibleName(otherContext!);
    await expect(other.timeline.getByText(reply, { exact: true })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await other.back.click();
    await openDiscussion(page, agent, todoIR);
    await expect(chat.composer).toHaveText(draft);
    await expectOriginalStatus();
    await page.reload();
    await expect(turn.getByText(reply, { exact: true })).toBeVisible();
    await expect(chat.composer).toBeEditable();
    await expect(chat.composer).toBeEmpty();
    await expectOriginalStatus();
  });
}
