import { connectViaWebSocket } from "@zcode/client/aireq";
import { expect, test } from "@playwright/test";
import type { WebAIReqAgent } from "@zcode/services/zcode-agent";
import { BufferReader, deserialize, ProtocolMessageType, VSBuffer } from "@zcode/rpc";
import {
  conversationTopicWireFrameSchema,
  type WebCommandAck,
  type WebCommandsQueryResult,
  webCommandAckSchema,
  webCommandsQueryResultSchema,
} from "@zcode/shared/zcode-protocol-v4";
import { RequestType, ResponseType } from "../../packages/rpc/src/channels.shared.ts";
import { HEADER_SIZE } from "../../packages/rpc/src/protocol.ts";
import {
  configureDiscussionWorkspace,
  openDiscussion,
  openProject,
  signIn,
  startDiscussionProject,
  yellowEmployee,
} from "./aireq-discussion-browser.ts";
import { e2eWebOrigin } from "./runtime.ts";

const project = "协作平台开发";
const original = { id: "IR20990101000005", title: "批量汇总时序违例" };
const other = { id: "IR20990101000007", title: "记录 STA 运行参数" };
const sent = "断线前提交的讨论内容只应执行一次。";
type Send = Parameters<WebAIReqAgent["sendConversationCommandV4"]>[0];
type Lookup = Parameters<WebAIReqAgent["queryConversationCommandsV4"]>[0];

async function openReceiptClient(
  zone: "yellow" | "red",
  employee: string,
  clientId: string,
  signal: AbortSignal,
) {
  const url = new URL("/ws", e2eWebOrigin(zone));
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.searchParams.set("employeeId", employee);
  url.searchParams.set("clientId", clientId);
  const { zcodeAgentService: agent } = await connectViaWebSocket(url.href, { signal });
  const hello = await agent.helloConversationV4();
  await agent.initializeConversationV4({
    kind: "clientHello",
    protocolVersion: hello.protocolVersion,
    clientId,
  });
  return agent;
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
  const [tag, id, , method] = deserialize(reader) as [number, number, string?, string?];
  return { tag, id, method, reader };
}

for (const [zone, agent, employee] of [
  ["yellow", "需求", "a00000001"],
  ["red", "方案", "g00000000"],
] as const) {
  test(`${zone} ${agent}讨论：返回原 IR 后才收到拒绝，恢复原文但不覆盖后来编辑`, async ({ page }) => {
    test.setTimeout(90_000);
    const prompt = "/skill:e2e-not-installed 请核对";
    let gate: PromiseWithResolvers<void> | undefined;
    let rejection: WebCommandAck | undefined;
    let sends = 0;
    await page.routeWebSocket(
      (url) => url.pathname === "/ws",
      (client) => {
        const server = client.connectToServer();
        const delayed = new Map<number, boolean>();
        client.onMessage((message) => {
          const frame = rpcFrame(message);
          if (frame?.tag === RequestType.Promise && frame.method === "sendConversationCommandV4") {
            const [request] = deserialize(frame.reader) as [Send];
            const payload = request.envelope.payload;
            if (payload && typeof payload === "object" && "text" in payload && payload.text === prompt) {
              sends++;
              delayed.set(frame.id, true);
            }
          } else if (frame?.tag === RequestType.Promise && frame.method === "queryConversationCommandsV4") {
            delayed.set(frame.id, false);
          }
          server.send(message);
        });
        server.onMessage((message) => {
          const frame = rpcFrame(message);
          if (gate && frame?.tag === ResponseType.PromiseSuccess && delayed.has(frame.id)) {
            // 只推迟真实拒绝及重订阅时的查询结果，不伪造命令或回执。
            if (delayed.get(frame.id)) rejection = webCommandAckSchema.parse(deserialize(frame.reader));
            delayed.delete(frame.id);
            void gate.promise.then(() => client.send(message));
            return;
          }
          client.send(message);
        });
      },
    );
    await startDiscussionProject(page, zone, project, {
      requirements: zone === "red" ? [original, other] : undefined,
    });
    const a = await openDiscussion(page, agent, original);
    for (const replacement of ["", "重新进入讨论后写的新稿"]) {
      rejection = undefined;
      gate = Promise.withResolvers<void>();
      try {
        await a.composer.fill(prompt);
        await a.send.click();
        await expect.poll(() => rejection?.status).toBe("rejected");
        await a.back.click();
        const b = await openDiscussion(page, agent, other);
        await b.composer.fill("另一个讨论的草稿");
        await b.back.click();
        await openDiscussion(page, agent, original);
        await expect(a.composer).toBeEmpty();
        if (replacement) await a.composer.fill(replacement);
      } finally {
        gate.resolve();
        gate = undefined;
      }
      await expect(a.send).toBeEnabled();
      await expect(a.composer).toHaveText(replacement || prompt);
      await a.back.click();
      const b = await openDiscussion(page, agent, other);
      await expect(b.composer).toHaveText("另一个讨论的草稿");
      await b.back.click();
      await openDiscussion(page, agent, original);
      await expect(a.composer).toHaveText(replacement || prompt);
    }
    expect(sends).toBe(2);
  });

  test(`${zone} ${agent}讨论：断线后只核对原命令；迟到回执不重发、不清除更新草稿或污染其他 IR`, async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const sends: Send[] = [];
    const queries: Lookup[] = [];
    let held: { result: WebCommandsQueryResult; deliver: () => void } | undefined;
    let heldGate = true;
    const reconnect = Promise.withResolvers<void>();
    const submitted = Promise.withResolvers<void>();
    const lifetime = new AbortController();

    await page.routeWebSocket(
      (url) => url.pathname === "/ws",
      async (client) => {
        if (sends.length) await reconnect.promise;
        const server = client.connectToServer();
        const lookups = new Set<number>();
        const heldEvents: (string | Buffer)[] = [];
        client.onMessage((message) => {
          const frame = rpcFrame(message);
          if (frame?.tag === RequestType.Promise && frame.method === "sendConversationCommandV4") {
            const [request] = deserialize(frame.reader) as [Send];
            if (
              request.envelope.type === "sendText" &&
              (request.envelope.payload as { text?: string }).text === sent
            ) {
              sends.push(request);
              if (sends.length === 1) {
                // 断开原链路，让当前订阅先以未投递的历史重连；原命令随后仅送达一次。
                void client.close();
                void server.close();
                return;
              }
            }
          } else if (
            frame?.tag === RequestType.Promise &&
            frame.method === "queryConversationCommandsV4"
          ) {
            const [request] = deserialize(frame.reader) as [Lookup];
            if (
              request.commands.some(({ commandId }) => commandId === sends[0]?.envelope.commandId)
            ) {
              queries.push(request);
              lookups.add(frame.id);
              void submitted.promise.then(() => {
                if (!lifetime.signal.aborted) server.send(message);
              });
              return;
            }
          }
          server.send(message);
        });
        server.onMessage((message) => {
          const frame = rpcFrame(message);
          if (frame?.tag === ResponseType.EventFire && heldGate && queries.length > 0) {
            const wire = conversationTopicWireFrameSchema.safeParse(deserialize(frame.reader));
            if (wire.success && wire.data.topic === `conversation/${sends[0]?.envelope.sessionId}`) {
              // 只暂缓原会话的真实投影，让迟到的查询回执先收口；另一 IR 可正常加载。
              heldEvents.push(message);
              return;
            }
          }
          if (
            frame?.tag === ResponseType.PromiseSuccess &&
            lookups.delete(frame.id) &&
            heldGate &&
            !held
          ) {
            held = {
              result: webCommandsQueryResultSchema.parse(deserialize(frame.reader)),
              deliver: () => {
                heldGate = false;
                client.send(message);
                for (const event of heldEvents) client.send(event);
                heldEvents.length = 0;
              },
            };
            return;
          }
          client.send(message);
        });
      },
    );

    await startDiscussionProject(page, zone, project, {
      requirements: zone === "red" ? [original, other] : undefined,
    });
    const a = await openDiscussion(page, agent, original);
    const check = a.workspace.getByRole("button", { name: "核对发送结果", exact: true });
    const posted = a.timeline.locator("[data-v4-user-input-bubble]").getByText(sent, { exact: true });
    const draftA = "A：在核对旧回执时新写的草稿。";
    const draftB = "B：不应受到 A 迟到回执影响的草稿。";
    try {
      await a.composer.fill(sent);
      await a.send.click();
      await expect(a.composer).toHaveText(sent);
      await expect(check).toBeVisible();
      await expect(a.send).toBeDisabled();
      expect(sends).toHaveLength(1);
      const { commandId, sessionId } = sends[0]!.envelope;
      if (sessionId === null) throw new Error("Expected an existing AIReq parent session");
      const key = { commandId, sessionId };
      reconnect.resolve();
      await expect(check).toBeEnabled({ timeout: 20_000 });
      await check.click();
      await expect.poll(() => queries.length).toBeGreaterThan(0);
      const delivery = await openReceiptClient(
        zone,
        employee,
        sends[0]!.envelope.clientId,
        lifetime.signal,
      );
      const originalAck = webCommandAckSchema.parse(
        await delivery.sendConversationCommandV4(sends[0]!),
      );
      expect(originalAck.status).toBe("accepted");
      submitted.resolve();
      await expect
        .poll(() => held?.result)
        .toMatchObject({ results: [{ key, result: originalAck }] });
      expect(queries[0]).toMatchObject({ workspacePath: sends[0]!.workspacePath, commands: [key] });
      await a.composer.fill(draftA);
      await a.back.click();
      const b = await openDiscussion(page, agent, other);
      await b.composer.fill(draftB);
      held!.deliver();
      await expect(b.composer).toHaveText(draftB);
      await expect(check).toHaveCount(0);
      await expect(b.timeline.getByText(sent, { exact: true })).toHaveCount(0);
      await b.back.click();
      await openDiscussion(page, agent, original);
      await expect(a.composer).toHaveText(draftA);
      await expect(check).toBeHidden();
      // 草稿不是迟到回执里的原文，但原命令已接纳，仍须能在原会话用方向键找回。
      await a.composer.fill("");
      await a.composer.press("ArrowUp");
      await expect(a.composer).toHaveText(sent);
      expect(sends).toHaveLength(1);
      expect(
        queries.every(({ commands }) =>
          commands.some(
            (command) => command.commandId === commandId && command.sessionId === sessionId,
          ),
        ),
      ).toBe(true);

      await expect(posted).toHaveCount(1);
    } finally {
      reconnect.resolve();
      if (heldGate) held?.deliver();
      lifetime.abort();
      submitted.resolve();
    }
  });
}

for (const [zone, agent, employee] of [
  ["yellow", "需求", "a00000001"],
  ["red", "方案", "g00000000"],
] as const) {
  test(`${zone} ${agent}讨论：普通消息回执丢失时当前页保留正文，刷新只恢复已发送历史`, async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const prompt = "确认原始发送只显示一次。";
    const sends: Send[] = [];
    const queries: Lookup[] = [];
    const reconnect = Promise.withResolvers<void>();
    const lifetime = new AbortController();
    let accepted: WebCommandAck | undefined;
    await page.routeWebSocket(
      (url) => url.pathname === "/ws",
      async (client) => {
        if (accepted) await reconnect.promise;
        const server = client.connectToServer();
        let sending: number | undefined;
        client.onMessage((message) => {
          const frame = rpcFrame(message);
          if (frame?.tag === RequestType.Promise && frame.method === "sendConversationCommandV4") {
            const [request] = deserialize(frame.reader) as [Send];
            if (
              request.envelope.type === "sendText" &&
              (request.envelope.payload as { text?: string }).text === prompt
            ) {
              sends.push(request);
              if (!accepted) sending = frame.id;
            }
          } else if (
            frame?.tag === RequestType.Promise &&
            frame.method === "queryConversationCommandsV4"
          ) {
            const [request] = deserialize(frame.reader) as [Lookup];
            queries.push(request);
          }
          server.send(message);
        });
        server.onMessage((message) => {
          const frame = rpcFrame(message);
          if (sending !== undefined) {
            // Lose in-flight projections as well as the ACK so the sender has no other admission proof.
            if (frame?.tag === ResponseType.EventFire) return;
            if (frame?.tag === ResponseType.PromiseSuccess && frame.id === sending) {
              const ack = webCommandAckSchema.parse(deserialize(frame.reader));
              if (ack.status === "accepted") {
                accepted = ack;
                void client.close();
                void server.close();
                return;
              }
            }
          }
          client.send(message);
        });
      },
    );

    await startDiscussionProject(page, zone, project, {
      requirements: zone === "red" ? [original] : undefined,
    });
    const chat = await openDiscussion(page, agent, original);
    const check = chat.workspace.getByRole("button", { name: "核对发送结果", exact: true });
    const posted = chat.timeline
      .locator("[data-v4-user-input-bubble]")
      .getByText(prompt, { exact: true });
    try {
      await chat.composer.fill(prompt);
      await chat.send.click();
      await expect.poll(() => accepted?.status).toBe("accepted");
      await expect(check).toBeVisible();
      await expect(chat.composer).toHaveText(prompt);
      await expect(posted).toHaveCount(0);
      expect(sends).toHaveLength(1);

      const { envelope, workspacePath, workspaceIdentity } = sends[0]!;
      const key = { commandId: envelope.commandId, sessionId: envelope.sessionId };
      const params = { workspacePath, workspaceIdentity, commands: [key] };
      // 保留原客户端和回执键，只切换连接工号，验证回执按工号隔离。
      for (const [identity, result] of [
        [employee, accepted],
        ["a00000002", "unknown"],
      ] as const) {
        const protocol = await openReceiptClient(
          zone,
          identity,
          envelope.clientId,
          lifetime.signal,
        );
        await expect(
          protocol.queryConversationCommandsV4(params),
          `核对工号 ${identity} 的回执`,
        ).resolves.toEqual({ results: [{ key, result }] });
      }

      // 在旧页面仍待查时刷新，避免把同页回执收口误当成跨刷新不持久化。
      await page.reload({ waitUntil: "domcontentloaded" });
      reconnect.resolve();
      await expect(posted).toHaveCount(1);
      await expect(chat.composer).toBeEditable();
      await expect(chat.composer).toBeEmpty();
      await expect(check).toHaveCount(0);
      await expect(chat.stop).toBeHidden();
      expect(sends).toHaveLength(1);
      expect(queries.flatMap(({ commands }) => commands)).not.toContainEqual(key);
    } finally {
      reconnect.resolve();
      lifetime.abort();
    }
  });
}

test("需求讨论：同一连接跨项目逐笔核对回执，不泄露其他会话或提交者的结果", async ({ page }) => {
  test.setTimeout(90_000);
  const targets = [
    { project, ir: original, command: "核对第一个项目这条消息的发送结果。" },
    {
      project: "工作台开发",
      ir: { id: "IR20990101000009", title: "LVS 差异归类" },
      command: "核对第二个项目这条消息的发送结果。",
    },
  ];
  const sends = new Map<string, Send>();
  await page.routeWebSocket(
    (url) => url.pathname === "/ws",
    (socket) => {
      const server = socket.connectToServer();
      socket.onMessage((message) => {
        const frame = rpcFrame(message);
        if (frame?.tag === RequestType.Promise && frame.method === "sendConversationCommandV4") {
          const [request] = deserialize(frame.reader) as [Send];
          const text = (request.envelope.payload as { text?: string }).text;
          if (text && targets.some(({ command }) => command === text)) sends.set(text, request);
        }
        server.send(message);
      });
    },
  );

  await page.goto("/");
  await signIn(page, yellowEmployee);
  for (const target of targets) {
    await configureDiscussionWorkspace(page, "yellow", target.project);
  }
  for (const target of targets) {
    await page.getByRole("button", { name: "项目总览", exact: true }).click();
    await openProject(page, target.project);
    const chat = await openDiscussion(page, "需求", target.ir);
    await chat.composer.fill(target.command);
    await chat.send.click();
    const posted = chat.timeline.locator("[data-v4-user-input-bubble]");
    await expect(posted.getByText(target.command, { exact: true })).toHaveCount(1);
    await expect(chat.stop).toBeHidden();
  }
  const receiptTarget = (command: string) => {
    const { envelope, workspacePath, workspaceIdentity } = sends.get(command)!;
    return {
      workspace: { workspacePath, workspaceIdentity },
      key: { sessionId: envelope.sessionId, commandId: envelope.commandId },
      clientId: envelope.clientId,
    };
  };
  const first = receiptTarget(targets[0]!.command);
  const second = receiptTarget(targets[1]!.command);
  const lifetime = new AbortController();
  try {
    // 同一经过握手的实际连接，先读第一项目，再读第二项目并混入错误会话键。
    const own = await openReceiptClient("yellow", yellowEmployee, first.clientId, lifetime.signal);
    await expect(
      own.queryConversationCommandsV4({ ...first.workspace, commands: [first.key] }),
    ).resolves.toMatchObject({
      results: [{ key: first.key, result: { status: "accepted" } }],
    });
    const wrongSession = { ...second.key, sessionId: first.key.sessionId };
    await expect(
      own.queryConversationCommandsV4({
        ...second.workspace,
        commands: [first.key, wrongSession, second.key],
      }),
    ).resolves.toMatchObject({
      results: [
        { key: first.key, result: "unknown" },
        { key: wrongSession, result: "unknown" },
        { key: second.key, result: { status: "accepted" } },
      ],
    });
    const peer = await openReceiptClient("yellow", "a00000002", first.clientId, lifetime.signal);
    await expect(
      peer.queryConversationCommandsV4({ ...second.workspace, commands: [second.key] }),
    ).resolves.toEqual({ results: [{ key: second.key, result: "unknown" }] });
  } finally {
    lifetime.abort();
  }
});

// #57：只让本浏览器上下文对本条正文的提示历史写盘抛配额错误，不改产品接口、不伪造回执。
// 计数证明本次历史写确实遇故障；同一轮的用户消息和真实回复证明发送未被中断。
test("需求讨论：本条历史写遇配额故障时仍完成真实发送并收到回复", async ({ page }) => {
  test.setTimeout(90_000);
  const historyPrompt = "AIReq E2E 再确认一次范围";
  const historyReply = "请继续核对需求范围。";
  await page.setViewportSize({ width: 1100, height: 700 });
  await startDiscussionProject(page, "yellow", project);
  const chat = await openDiscussion(page, "需求", original);
  await page.evaluate((text) => {
    const write = Storage.prototype.setItem;
    const scope = globalThis as typeof globalThis & { historyQuotaWrites?: number };
    scope.historyQuotaWrites = 0;
    Storage.prototype.setItem = function (key, value) {
      if (key.startsWith("zcode-chat-prompt-history:") && String(value).includes(text)) {
        scope.historyQuotaWrites += 1;
        throw new DOMException("QuotaExceededError", "QuotaExceededError");
      }
      return write.call(this, key, value);
    };
  }, historyPrompt);

  await chat.composer.fill(historyPrompt);
  await chat.send.click();
  const turn = chat.timeline.locator("[data-v4-turn-unit]").filter({ hasText: historyPrompt });
  await expect(turn).toHaveCount(1);
  await expect(
    turn.locator("[data-v4-user-input-bubble]").filter({ hasText: historyPrompt }),
  ).toHaveCount(1);
  await expect(turn.getByText(historyReply, { exact: true })).toHaveCount(1);
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (globalThis as typeof globalThis & { historyQuotaWrites?: number }).historyQuotaWrites ??
          0,
      ),
    )
    .toBe(1);
  await expect(chat.stop).toBeHidden();
});
