import { expect, test } from "@playwright/test";
import { BufferReader, deserialize, ProtocolMessageType, VSBuffer } from "@zcode/rpc";
import {
  conversationTopicWireFrameSchema,
  type SessionUsageState,
} from "@zcode/shared/zcode-protocol-v4";
import { RequestType, ResponseType } from "../../packages/rpc/src/channels.shared.ts";
import { HEADER_SIZE } from "../../packages/rpc/src/protocol.ts";
import {
  discussionControls,
  openDiscussion,
  requirementsModelId,
  startDiscussionProject,
} from "./aireq-discussion-browser.ts";
import { expectSessionStatus, sessionStatusTrigger } from "./session-status-browser.ts";

const project = "工作台开发";
// IR09 已由讨论工作记录用例运行同一 Todo 场景；这里不要消费它的旧回复或重用其工具 ID。
const originalIR = { id: "IR20990101000008", title: "导出 DRC 分类摘要" };
const otherIR = { id: "IR20990101000004", title: "展示最近访问的项目" };
const prompt = "AIReq E2E native Todo updates";
const reply = "AIReq Todo verification finished.";

type HeldStatusFrame = {
  topic: string;
  usage: SessionUsageState;
  release(): void;
};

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

function cacheLabel(usage: SessionUsageState) {
  const cache = usage.contextWindow?.cache;
  if (!cache || cache.cacheReadTokens === 0) return undefined;
  // 三次 Todo 调用各读 1/19，原生标题请求也可贡献未命中的输入；累计时不计输出。
  const { inputTokens, cacheReadTokens, cacheWriteTokens } = usage.cumulative;
  expect(cache).toMatchObject({ inputTokens, cacheReadTokens, cacheWriteTokens });
  const rate = cacheReadTokens / (inputTokens + cacheReadTokens + cacheWriteTokens);
  expect(cache.hitRate).toBeCloseTo(rate, 12);
  return new Intl.NumberFormat("en-US", {
    style: "percent",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(rate);
}

test("yellow 需求讨论：迟到状态快照只属于原会话，切换 IR 后不污染其他会话且原会话恢复自身状态", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1440, height: 900 });

  let subscribedTopic: string | undefined;
  const usageByTopic = new Map<string, SessionUsageState>();
  let lateTopic: string | undefined;
  let held: HeldStatusFrame | undefined;

  await page.routeWebSocket(
    (url) => url.pathname === "/ws",
    (client) => {
      const server = client.connectToServer();
      client.onMessage((message) => {
        const rpc = rpcFrame(message);
        if (rpc?.tag === RequestType.Promise && rpc.method === "subscribeConversationV4") {
          const [params] = deserialize(rpc.reader) as [{ sessionId?: string }];
          if (typeof params?.sessionId === "string")
            subscribedTopic = `conversation/${params.sessionId}`;
        }
        server.send(message);
      });
      server.onMessage((message) => {
        const rpc = rpcFrame(message);
        if (rpc?.tag === ResponseType.EventFire) {
          const wire = conversationTopicWireFrameSchema.safeParse(deserialize(rpc.reader));
          // Hold one genuine initial snapshot for the original native session; never rewrite its payload.
          if (
            wire.success &&
            wire.data.kind === "complete" &&
            wire.data.deliveryKind === "initial" &&
            wire.data.frame.payload.kind === "snapshot" &&
            lateTopic !== undefined &&
            wire.data.topic === lateTopic &&
            held === undefined
          ) {
            const { usage } = wire.data.frame.payload.snapshot;
            held = {
              topic: wire.data.topic,
              usage,
              release() {
                client.send(message);
              },
            };
            return;
          }
          if (wire.success && wire.data.kind === "complete") {
            const { topic, frame } = wire.data;
            const payload = frame.payload;
            if (payload.kind === "snapshot") usageByTopic.set(topic, payload.snapshot.usage);
            else {
              for (const delta of payload.deltas) {
                if (delta.op === "state.updated" && delta.patch.usage)
                  usageByTopic.set(topic, delta.patch.usage);
              }
            }
          }
        }
        client.send(message);
      });
    },
  );

  await startDiscussionProject(page, "yellow", project);
  const chat = await openDiscussion(page, "需求", originalIR);
  const originalTopic = subscribedTopic;
  if (!originalTopic) throw new Error("未捕获原讨论的真实订阅。");
  const previousCacheReads = usageByTopic.get(originalTopic)?.cumulative.cacheReadTokens ?? 0;
  const finished = chat.timeline.getByText(reply, { exact: true });
  await expect(finished).toHaveCount(0);
  await chat.composer.fill(prompt);
  await chat.send.click();
  await expect(finished).toHaveCount(1, { timeout: 30_000 });
  await expect(chat.stop).toBeHidden();
  await expect
    .poll(() => usageByTopic.get(originalTopic)?.cumulative.cacheReadTokens ?? 0)
    .toBeGreaterThan(previousCacheReads);
  const originalCache = cacheLabel(usageByTopic.get(originalTopic)!);
  expect(originalCache).toBeDefined();
  await expectSessionStatus(
    page,
    chat.composerGroup,
    false,
    {
      context: "known",
      model: requirementsModelId,
      mode: "requirements",
      cache: originalCache,
    },
    chat.send,
  );

  await chat.back.click();
  await openDiscussion(page, "需求", originalIR);
  // 返回后会复用浏览器内保温的订阅。刷新该 IR 才会真正重新请求原生初始状态。
  lateTopic = originalTopic;
  subscribedTopic = undefined;
  await page.reload();
  const reopened = discussionControls(page, "需求");
  await expect(
    reopened.workspace.getByRole("heading", { name: originalIR.title, exact: true }),
  ).toBeVisible();
  await expect.poll(() => subscribedTopic).toBe(originalTopic);
  await expect.poll(() => held).toBeDefined();
  const delayed = held!;
  expect(delayed.usage.contextWindow?.usedTokens).toBeGreaterThan(0);
  expect(delayed.topic).toBe(lateTopic);
  expect(delayed.usage.activeModel?.modelId).toBe(requirementsModelId);
  expect(delayed.usage.activeMode).toBe("requirements");
  const ownCache = cacheLabel(delayed.usage);
  expect(ownCache).toBe(originalCache);

  await reopened.back.click();
  const other = await openDiscussion(page, "需求", otherIR);
  await expect(other.timeline.getByText(reply, { exact: true })).toHaveCount(0);
  // 其他用例也可能讨论过此 IR，校验它自己的原生状态，不能把有历史当成串会话。
  await expect
    .poll(() => subscribedTopic !== undefined && subscribedTopic !== originalTopic)
    .toBe(true);
  const otherTopic = subscribedTopic!;
  await expect.poll(() => usageByTopic.has(otherTopic)).toBe(true);
  const otherUsage = usageByTopic.get(otherTopic)!;
  const otherCache = cacheLabel(otherUsage);
  const otherPanel = page
    .locator('[data-slot="hover-card-content"]')
    .filter({ has: page.getByText("上下文容量", { exact: true }) });
  async function expectOtherStatus() {
    // Escape 关闭浮层但不移开指针或焦点；再次检查须重新进入触发器。
    const heading = other.workspace.getByRole("heading", { name: otherIR.title, exact: true });
    await heading.hover();
    await heading.focus();
    const context = otherUsage.contextWindow;
    if (context?.usedTokens != null && context.maxTokens != null) {
      const tokens = new Intl.NumberFormat("zh-CN");
      await expect(sessionStatusTrigger(other.composerGroup)).toHaveAccessibleName(
        `当前会话状态：上下文已用 ${tokens.format(context.usedTokens)} / 总量 ${tokens.format(context.maxTokens)}`,
      );
      await expectSessionStatus(
        page,
        other.composerGroup,
        false,
        {
          context: "known",
          model: otherUsage.activeModel?.modelId ?? requirementsModelId,
          mode: otherUsage.activeMode,
          cache: otherCache,
        },
        other.send,
      );
      return;
    }
    await expect(sessionStatusTrigger(other.composerGroup)).toHaveAccessibleName(
      /^当前会话状态：.*未知/,
    );
    await sessionStatusTrigger(other.composerGroup).focus();
    await expect(otherPanel).toBeVisible();
    await expect(otherPanel.getByRole("progressbar")).toHaveCount(0);
    if (ownCache) await expect(otherPanel.getByText(ownCache, { exact: true })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(otherPanel).toBeHidden();
  }
  await expectOtherStatus();

  delayed.release();
  await expectOtherStatus();

  // 恢复同一订阅的原讨论，确认刚投递的快照可用、另一讨论仍不受影响。
  await other.back.click();
  const recovered = await openDiscussion(page, "需求", originalIR);
  await expect(recovered.timeline.getByText(reply, { exact: true })).toHaveCount(1);
  // 再打开命中同一保温投影，不能用发起另一笔订阅来掩盖迟到帧未被处理。
  expect(subscribedTopic).toBe(otherTopic);
  await expectSessionStatus(
    page,
    recovered.composerGroup,
    false,
    {
      context: "known",
      model: requirementsModelId,
      mode: "requirements",
      cache: ownCache,
    },
    recovered.send,
  );

  await recovered.back.click();
  const otherAgain = await openDiscussion(page, "需求", otherIR);
  await expect(otherAgain.timeline.getByText(reply, { exact: true })).toHaveCount(0);
  await expect.poll(() => subscribedTopic).toBe(otherTopic);
  await expectOtherStatus();
});

test("red 方案讨论：迟到状态快照只属于原会话，切换 IR 后不污染其他会话且原会话恢复自身状态", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1440, height: 900 });

  let subscribedTopic: string | undefined;
  const usageByTopic = new Map<string, SessionUsageState>();
  let lateTopic: string | undefined;
  let held: HeldStatusFrame | undefined;

  await page.routeWebSocket(
    (url) => url.pathname === "/ws",
    (client) => {
      const server = client.connectToServer();
      client.onMessage((message) => {
        const rpc = rpcFrame(message);
        if (rpc?.tag === RequestType.Promise && rpc.method === "subscribeConversationV4") {
          const [params] = deserialize(rpc.reader) as [{ sessionId?: string }];
          if (typeof params?.sessionId === "string")
            subscribedTopic = `conversation/${params.sessionId}`;
        }
        server.send(message);
      });
      server.onMessage((message) => {
        const rpc = rpcFrame(message);
        if (rpc?.tag === ResponseType.EventFire) {
          const wire = conversationTopicWireFrameSchema.safeParse(deserialize(rpc.reader));
          // Hold one genuine initial snapshot for the original native 方案 session; never rewrite its payload.
          if (
            wire.success &&
            wire.data.kind === "complete" &&
            wire.data.deliveryKind === "initial" &&
            wire.data.frame.payload.kind === "snapshot" &&
            lateTopic !== undefined &&
            wire.data.topic === lateTopic &&
            held === undefined
          ) {
            const { usage } = wire.data.frame.payload.snapshot;
            held = {
              topic: wire.data.topic,
              usage,
              release() {
                client.send(message);
              },
            };
            return;
          }
          if (wire.success && wire.data.kind === "complete") {
            const { topic, frame } = wire.data;
            const payload = frame.payload;
            if (payload.kind === "snapshot") usageByTopic.set(topic, payload.snapshot.usage);
            else {
              for (const delta of payload.deltas) {
                if (delta.op === "state.updated" && delta.patch.usage)
                  usageByTopic.set(topic, delta.patch.usage);
              }
            }
          }
        }
        client.send(message);
      });
    },
  );

  await startDiscussionProject(page, "red", project);
  const chat = await openDiscussion(page, "方案", originalIR);
  const originalTopic = subscribedTopic;
  if (!originalTopic) throw new Error("未捕获原讨论的真实订阅。");
  const previousCacheReads = usageByTopic.get(originalTopic)?.cumulative.cacheReadTokens ?? 0;
  const finished = chat.timeline.getByText(reply, { exact: true });
  await expect(finished).toHaveCount(0);
  await chat.composer.fill(prompt);
  await chat.send.click();
  await expect(finished).toHaveCount(1, { timeout: 30_000 });
  await expect(chat.stop).toBeHidden();
  await expect
    .poll(() => usageByTopic.get(originalTopic)?.cumulative.cacheReadTokens ?? 0)
    .toBeGreaterThan(previousCacheReads);
  const originalCache = cacheLabel(usageByTopic.get(originalTopic)!);
  expect(originalCache).toBeDefined();
  await expectSessionStatus(
    page,
    chat.composerGroup,
    false,
    {
      context: "known",
      model: requirementsModelId,
      mode: "solution",
      cache: originalCache,
    },
    chat.send,
  );

  await chat.back.click();
  await openDiscussion(page, "方案", originalIR);
  // 返回后会复用浏览器内保温的订阅。刷新该 IR 才会真正重新请求原生初始状态。
  lateTopic = originalTopic;
  subscribedTopic = undefined;
  await page.reload();
  const reopened = discussionControls(page, "方案");
  await expect(
    reopened.workspace.getByRole("heading", { name: originalIR.title, exact: true }),
  ).toBeVisible();
  await expect.poll(() => subscribedTopic).toBe(originalTopic);
  await expect.poll(() => held).toBeDefined();
  const delayed = held!;
  expect(delayed.usage.contextWindow?.usedTokens).toBeGreaterThan(0);
  expect(delayed.topic).toBe(lateTopic);
  expect(delayed.usage.activeModel?.modelId).toBe(requirementsModelId);
  expect(delayed.usage.activeMode).toBe("solution");
  const ownCache = cacheLabel(delayed.usage);
  expect(ownCache).toBe(originalCache);

  await reopened.back.click();
  const other = await openDiscussion(page, "方案", otherIR);
  await expect(other.timeline.getByText(reply, { exact: true })).toHaveCount(0);
  // 其他用例也可能讨论过此 IR，校验它自己的原生状态，不能把有历史当成串会话。
  await expect
    .poll(() => subscribedTopic !== undefined && subscribedTopic !== originalTopic)
    .toBe(true);
  const otherTopic = subscribedTopic!;
  await expect.poll(() => usageByTopic.has(otherTopic)).toBe(true);
  const otherUsage = usageByTopic.get(otherTopic)!;
  const otherCache = cacheLabel(otherUsage);
  const otherPanel = page
    .locator('[data-slot="hover-card-content"]')
    .filter({ has: page.getByText("上下文容量", { exact: true }) });
  async function expectOtherStatus() {
    // Escape 关闭浮层但不移开指针或焦点；再次检查须重新进入触发器。
    const heading = other.workspace.getByRole("heading", { name: otherIR.title, exact: true });
    await heading.hover();
    await heading.focus();
    const context = otherUsage.contextWindow;
    if (context?.usedTokens != null && context.maxTokens != null) {
      const tokens = new Intl.NumberFormat("zh-CN");
      await expect(sessionStatusTrigger(other.composerGroup)).toHaveAccessibleName(
        `当前会话状态：上下文已用 ${tokens.format(context.usedTokens)} / 总量 ${tokens.format(context.maxTokens)}`,
      );
      await expectSessionStatus(
        page,
        other.composerGroup,
        false,
        {
          context: "known",
          model: otherUsage.activeModel?.modelId ?? requirementsModelId,
          mode: otherUsage.activeMode,
          cache: otherCache,
        },
        other.send,
      );
      return;
    }
    await expect(sessionStatusTrigger(other.composerGroup)).toHaveAccessibleName(
      /^当前会话状态：.*未知/,
    );
    await sessionStatusTrigger(other.composerGroup).focus();
    await expect(otherPanel).toBeVisible();
    await expect(otherPanel.getByRole("progressbar")).toHaveCount(0);
    if (ownCache) await expect(otherPanel.getByText(ownCache, { exact: true })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(otherPanel).toBeHidden();
  }
  await expectOtherStatus();

  delayed.release();
  await expectOtherStatus();

  // 恢复同一订阅的原讨论，确认刚投递的快照可用、另一讨论仍不受影响。
  await other.back.click();
  const recovered = await openDiscussion(page, "方案", originalIR);
  await expect(recovered.timeline.getByText(reply, { exact: true })).toHaveCount(1);
  // 再打开命中同一保温投影，不能用发起另一笔订阅来掩盖迟到帧未被处理。
  expect(subscribedTopic).toBe(otherTopic);
  await expectSessionStatus(
    page,
    recovered.composerGroup,
    false,
    {
      context: "known",
      model: requirementsModelId,
      mode: "solution",
      cache: ownCache,
    },
    recovered.send,
  );

  await recovered.back.click();
  const otherAgain = await openDiscussion(page, "方案", otherIR);
  await expect(otherAgain.timeline.getByText(reply, { exact: true })).toHaveCount(0);
  await expect.poll(() => subscribedTopic).toBe(otherTopic);
  await expectOtherStatus();
});
