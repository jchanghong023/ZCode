import { expect, test, type Page } from "@playwright/test";
import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import type { WebChatAgent } from "@zcode/client/agent";
import {
  BufferReader,
  BufferWriter,
  deserialize,
  ProtocolMessage,
  ProtocolMessageType,
  serialize,
  VSBuffer,
} from "@zcode/rpc";
import { IZCodeAgentService } from "@zcode/services/zcode-agent";
import {
  type WebCommandAck,
  type WebCommandsQueryResult,
  webCommandAckSchema,
  webCommandsQueryResultSchema,
} from "@zcode/shared/zcode-protocol-v4";
import { RequestType, ResponseType } from "../../packages/rpc/src/channels.shared.ts";
import { HEADER_SIZE, writeProtocolMessage } from "../../packages/rpc/src/protocol.ts";
import {
  activate,
  activateProjectOption,
  closeRecent,
  newChatContext,
  openRecent,
  projectPicker,
  selectModel,
} from "./chat-browser.ts";
import { e2ePaths } from "./runtime.ts";

const firstText = "Chat E2E receipt reconnect original first send";
type CreateRequest = Parameters<WebChatAgent["sendConversationCommandV4"]>[0];
type LookupRequest = Parameters<WebChatAgent["queryConversationCommandsV4"]>[0];

async function selectReceiptWorkspace(page: Page, isMobile: boolean) {
  const workspace = await mkdtemp(join(e2ePaths("yellow").workspace, "receipt-"));
  await openRecent(page, isMobile);
  const project = projectPicker(page, isMobile);
  await activate(project, isMobile);
  const dialog = page.getByRole("dialog", { name: "选择项目", exact: true });
  await activateProjectOption(
    dialog,
    dialog.getByRole("button", { name: "选择其他目录…", exact: true }),
    isMobile,
  );
  await dialog.getByRole("textbox", { name: "工作目录路径", exact: true }).fill(workspace);
  await activate(dialog.getByRole("button", { name: "应用", exact: true }), isMobile);
  await expect(project).toHaveAccessibleName(`选择项目：${workspace}`);
  await closeRecent(page, isMobile);
  return workspace;
}

function receiptSession(page: Page, workspace: string, title: RegExp) {
  return page
    .getByRole("navigation", { name: "最近会话", exact: true })
    .locator("section")
    .filter({ has: page.getByRole("heading", { level: 3, name: workspace, exact: true }) })
    .getByRole("button", { name: title });
}

// /ws/chat writes one complete SocketProtocol frame per WebSocket message.
// Decode only to track the RPCs and select which real reply to interrupt.
function rpcMessage(message: string | Buffer) {
  if (
    typeof message === "string" ||
    message.length <= HEADER_SIZE ||
    message[0] !== ProtocolMessageType.Regular ||
    message.readUInt32BE(9) !== message.length - HEADER_SIZE
  )
    return;
  const reader = new BufferReader(VSBuffer.wrap(message.subarray(HEADER_SIZE)));
  const header = deserialize(reader) as [
    tag: number,
    rpcId: number,
    channel?: string,
    method?: string,
  ];
  return { header, reader };
}

test("首发回执断线后查询原命令；核对中断保留草稿，恢复后历史只有一条原消息", async ({
  page,
  isMobile,
}) => {
  test.setTimeout(60_000);
  const mutations: Array<{ connection: number; request: CreateRequest }> = [];
  const lookups: Array<{ connection: number; request: LookupRequest }> = [];
  let connectionCount = 0;
  let firstAck: WebCommandAck | undefined;
  let interruptedLookup: WebCommandsQueryResult | undefined;
  const reconnect = Promise.withResolvers<void>();

  await page.routeWebSocket(
    (url) => url.pathname === "/ws/chat",
    async (browserSocket) => {
      const connection = ++connectionCount;
      // Keep the next reconnect from clearing the uncertain state before we can read it.
      if (interruptedLookup) await reconnect.promise;
      const serverSocket = browserSocket.connectToServer();
      let createRpc: number | undefined;
      let lookupRpc: number | undefined;
      let closing = false;

      function disconnect() {
        closing = true;
        void browserSocket.close();
        void serverSocket.close();
      }

      browserSocket.onMessage((message) => {
        if (closing) return;
        const frame = rpcMessage(message);
        if (frame?.header[0] === RequestType.Promise) {
          const [, rpcId, , method] = frame.header;
          if (method === "sendConversationCommandV4") {
            const [request] = deserialize(frame.reader) as [CreateRequest];
            mutations.push({ connection, request });
            if (!firstAck && request.envelope.type === "createSession") createRpc = rpcId;
          } else if (method === "queryConversationCommandsV4") {
            const [request] = deserialize(frame.reader) as [LookupRequest];
            lookups.push({ connection, request });
            if (
              !interruptedLookup &&
              request.commands.some(
                ({ commandId, sessionId }) =>
                  commandId === firstAck?.commandId && sessionId === null,
              )
            )
              lookupRpc = rpcId;
          }
        }
        serverSocket.send(message);
      });

      serverSocket.onMessage((message) => {
        if (closing) return;
        const frame = rpcMessage(message);
        if (frame?.header[0] === ResponseType.PromiseSuccess) {
          const [, rpcId] = frame.header;
          if (rpcId === createRpc) {
            const ack = webCommandAckSchema.safeParse(deserialize(frame.reader));
            if (ack.success && ack.data.status === "accepted") {
              firstAck = ack.data;
              disconnect();
              return;
            }
          } else if (rpcId === lookupRpc) {
            const lookup = webCommandsQueryResultSchema.safeParse(deserialize(frame.reader));
            if (lookup.success) {
              interruptedLookup = lookup.data;
              disconnect();
              return;
            }
          }
        }
        browserSocket.send(message);
      });
    },
  );

  await page.goto("/chat");
  const workspace = await selectReceiptWorkspace(page, isMobile);
  const chat = page.getByRole("main");
  const newChat = chat.getByRole("heading", { name: "新会话", exact: true });
  const composer = chat.getByRole("textbox", { name: "消息内容", exact: true });
  const send = chat.getByRole("button", { name: "发送消息", exact: true });
  const check = chat.getByRole("button", { name: "核对发送回执", exact: true });
  const uncertain = chat.getByRole("status").filter({ hasText: "发送结果待确认，已保留草稿。" });
  const session = receiptSession(page, workspace, /^Chat E2E receipt reconn/);
  const timeline = chat.getByTestId("v4-timeline");
  const userMessage = timeline.getByText(firstText, { exact: true });
  const response = timeline.getByText("VidaiMock E2E response.", { exact: true });

  await expect(newChat).toBeVisible();
  await selectModel(page, isMobile, "zcode-chat");

  await composer.fill(firstText);
  let original: LookupRequest;
  try {
    await activate(send, isMobile);
    await expect.poll(() => firstAck).toMatchObject({ result: { type: "createSession" } });
    expect(mutations).toHaveLength(1);
    const { commandId, sessionId, type } = mutations[0]!.request.envelope;
    expect(type).toBe("createSession");
    expect(sessionId).toBeNull();
    const key = { commandId, sessionId };
    original = { workspacePath: mutations[0]!.request.workspacePath, commands: [key] };
    expect(firstAck).toMatchObject({ commandId });
    // This decision came from the real backend, but never reached the browser.
    await expect
      .poll(() => interruptedLookup)
      .toMatchObject({
        results: [{ key, result: firstAck }],
      });
    expect(lookups.map(({ request }) => request)).toEqual([original]);
    expect(lookups[0]!.connection).not.toBe(mutations[0]!.connection);

    await expect(newChat).toBeVisible();
    await expect(uncertain).toBeVisible();
    await expect(composer).toHaveText(firstText);
    await expect(check).toBeVisible();
    await expect(send).toBeHidden();
    expect(mutations).toHaveLength(1);
  } finally {
    reconnect.resolve();
  }

  await openRecent(page, isMobile);
  await expect(session).toHaveAttribute("aria-current", "true", { timeout: 10_000 });
  await closeRecent(page, isMobile);
  await expect(uncertain).toBeHidden();
  await expect(composer).toBeEmpty();
  expect(lookups.map(({ request }) => request)).toEqual([original, original]);
  expect(lookups[1]!.connection).not.toBe(lookups[0]!.connection);
  await expect(response).toBeVisible({ timeout: 30_000 });

  await page.reload();
  await openRecent(page, isMobile);
  await expect(session).toHaveCount(1);
  await activate(session, isMobile);
  await expect(chat).toBeVisible();
  await expect(response).toBeVisible();
  await expect(userMessage).toHaveCount(1);
  await expect(userMessage).toBeVisible();
  expect(mutations).toHaveLength(1);
});

for (const editDraft of [false, true]) {
  test(`紧凑视口切换目录后核对原首发回执${editDraft ? "保留新草稿及附件" : "清除已发草稿"}`, async ({
    page,
    isMobile,
  }) => {
    test.setTimeout(60_000);
    const sent = "Receipt manual compact: Chat E2E restore anonymous conversation 01";
    const edited = "New draft edited while the original receipt is being checked";
    const mutations: CreateRequest[] = [];
    const lookups: LookupRequest[] = [];
    let ack: WebCommandAck | undefined;
    let heldLookup: { result: WebCommandsQueryResult; deliver: () => void } | undefined;

    await page.routeWebSocket(
      (url) => url.pathname === "/ws/chat",
      (browserSocket) => {
        const serverSocket = browserSocket.connectToServer();
        let createRpc: number | undefined;
        let lookupRpc: number | undefined;

        browserSocket.onMessage((message) => {
          const frame = rpcMessage(message);
          if (frame?.header[0] === RequestType.Promise) {
            const [, rpcId, , method] = frame.header;
            if (method === "sendConversationCommandV4") {
              const [request] = deserialize(frame.reader) as [CreateRequest];
              mutations.push(request);
              if (mutations.length === 1 && request.envelope.type === "createSession")
                createRpc = rpcId;
            } else if (method === "queryConversationCommandsV4") {
              const [request] = deserialize(frame.reader) as [LookupRequest];
              lookups.push(request);
              if (lookups.length === 1) lookupRpc = rpcId;
            }
          }
          serverSocket.send(message);
        });

        serverSocket.onMessage((message) => {
          const frame = rpcMessage(message);
          if (frame?.header[0] === ResponseType.PromiseSuccess) {
            const [, rpcId] = frame.header;
            if (rpcId === createRpc) {
              ack = webCommandAckSchema.parse(deserialize(frame.reader));
              // Leave the socket connected so no reconnect query can substitute for the tap.
              return;
            }
            if (rpcId === lookupRpc) {
              heldLookup = {
                result: webCommandsQueryResultSchema.parse(deserialize(frame.reader)),
                deliver: () => browserSocket.send(message),
              };
              return;
            }
          }
          browserSocket.send(message);
        });
      },
    );

    await page.goto("/chat");
    const initialViewport = page.viewportSize()!;
    const workspace = await selectReceiptWorkspace(page, isMobile);
    const chat = page.getByRole("main");
    const composer = chat.getByRole("textbox", { name: "消息内容", exact: true });
    const send = chat.getByRole("button", { name: "发送消息", exact: true });
    const check = chat.getByRole("button", { name: "核对发送回执", exact: true });
    const checking = chat.getByRole("status").filter({ hasText: "正在核对发送回执…" });
    const model = chat.getByRole("button", { name: "模型", exact: true });
    await expect(model).toContainText("zcode-chat");
    await page.setViewportSize(
      isMobile ? { width: 390, height: 200 } : { width: 1100, height: 320 },
    );
    await composer.fill(sent);
    await expect(send).toBeInViewport({ ratio: 1 });
    await activate(send, isMobile);

    await expect
      .poll(() => ack)
      .toMatchObject({ status: "accepted", result: { type: "createSession" } });
    await expect(check).toBeEnabled({ timeout: 15_000 });
    await expect(check).toBeInViewport({ ratio: 1 });
    await expect(composer).toHaveText(sent);
    await expect(send).toBeHidden();
    expect(mutations).toHaveLength(1);
    expect(lookups).toEqual([]);
    const [{ workspacePath, envelope }] = mutations as [CreateRequest];
    const key = { commandId: envelope.commandId, sessionId: null };
    expect(ack).toMatchObject({ commandId: key.commandId });
    expect(envelope).toMatchObject({
      type: "createSession",
      sessionId: null,
      payload: { firstInput: { text: sent } },
    });

    if (isMobile) {
      await expect
        .poll(() =>
          check.evaluate((element) => {
            const { left, top, width, height } = element.getBoundingClientRect();
            const center = document.elementFromPoint(left + width / 2, top + height / 2);
            return { wide: width >= 48, tall: height >= 48, centerHit: element.contains(center) };
          }),
        )
        .toEqual({ wide: true, tall: true, centerHit: true });
    }
    await activate(check, isMobile);
    await expect.poll(() => heldLookup?.result).toMatchObject({ results: [{ key, result: ack }] });
    await expect(check).toBeHidden();
    await expect(checking).toBeVisible();
    await expect(composer).toHaveText(sent);
    await page.setViewportSize(initialViewport);
    const newWorkspace = await selectReceiptWorkspace(page, isMobile);
    await expect(composer).toHaveText(sent);
    const newFile = chat.getByRole("button", { name: "移除附件：later.txt", exact: true });
    if (editDraft) {
      await activate(composer, isMobile);
      await expect(composer).toBeFocused();
      await composer.fill(edited);
      await activate(chat.getByRole("button", { name: "添加", exact: true }), isMobile);
      const [chooser] = await Promise.all([
        page.waitForEvent("filechooser"),
        activate(page.getByRole("button", { name: "上传文件", exact: true }), isMobile),
      ]);
      await chooser.setFiles({
        name: "later.txt",
        mimeType: "text/plain",
        buffer: Buffer.from("After the original send"),
      });
      await expect(newFile).toBeVisible();
    }
    await expect(composer).toHaveText(editDraft ? edited : sent);
    expect(mutations).toHaveLength(1);
    heldLookup!.deliver();

    await expect(checking).toBeHidden();
    await expect(chat.getByRole("heading", { name: "新会话", exact: true })).toBeVisible();
    await expect(composer).toHaveText(editDraft ? edited : "");
    if (editDraft) {
      await expect(newFile).toBeVisible();
      await expect(send).toBeEnabled();
    } else {
      await expect(send).toBeDisabled();
    }

    await openRecent(page, isMobile);
    await expect(projectPicker(page, isMobile)).toHaveAccessibleName(`选择项目：${newWorkspace}`);
    const session = receiptSession(page, workspace, /^Receipt manual compact:/);
    await expect(session).toHaveCount(1);
    await activate(session, isMobile);
    await expect(chat).toBeVisible();
    const timeline = chat.getByTestId("v4-timeline");
    await expect(timeline.getByText("VidaiMock E2E response.", { exact: true })).toBeVisible({
      timeout: 30_000,
    });
    await expect(timeline.getByText(sent, { exact: true })).toHaveCount(1);
    await expect(timeline.getByText(edited, { exact: true })).toHaveCount(0);
    expect(mutations).toHaveLength(1);
    expect(lookups).toEqual([{ workspacePath, commands: [key] }]);
  });
}

test("后续发送回执未知时仍能停止；原提交者可查询，另一匿名浏览器查不到", async ({
  page,
  browser,
  isMobile,
}, testInfo) => {
  test.setTimeout(60_000);
  const seed = "Chat later receipt original";
  const later = "Chat E2E later receipt slow turn";
  const mutations: CreateRequest[] = [];
  const lookups: LookupRequest[] = [];
  let accepted: WebCommandAck | undefined;
  let ownerResult: WebCommandsQueryResult | undefined;
  let stopAck: WebCommandAck | undefined;
  await page.routeWebSocket(
    (url) => url.pathname === "/ws/chat",
    (ownSocket) => {
      const server = ownSocket.connectToServer();
      let sendRpc: number | undefined;
      let lookupRpc: number | undefined;
      let stopRpc: number | undefined;
      ownSocket.onMessage((message) => {
        const frame = rpcMessage(message);
        if (frame?.header[0] === RequestType.Promise) {
          const [, rpcId, , method] = frame.header;
          if (method === "sendConversationCommandV4") {
            const [request] = deserialize(frame.reader) as [CreateRequest];
            mutations.push(request);
            if (request.envelope.type === "sendText") sendRpc = rpcId;
            if (request.envelope.type === "stop") stopRpc = rpcId;
          } else if (method === "queryConversationCommandsV4") {
            const [request] = deserialize(frame.reader) as [LookupRequest];
            lookups.push(request);
            lookupRpc = rpcId;
          }
        }
        server.send(message);
      });
      server.onMessage((message) => {
        const frame = rpcMessage(message);
        if (frame?.header[0] === ResponseType.PromiseSuccess) {
          const [, rpcId] = frame.header;
          if (rpcId === sendRpc) {
            accepted = webCommandAckSchema.parse(deserialize(frame.reader));
            // Lose only the genuine send ACK, without masking the live turn or stop action.
            return;
          }
          if (rpcId === lookupRpc)
            ownerResult = webCommandsQueryResultSchema.parse(deserialize(frame.reader));
          if (rpcId === stopRpc) stopAck = webCommandAckSchema.parse(deserialize(frame.reader));
        }
        ownSocket.send(message);
      });
    },
  );

  await page.goto("/chat");
  const workspace = await selectReceiptWorkspace(page, isMobile);
  await selectModel(page, isMobile, "zcode-chat");
  const main = page.getByRole("main");
  const composer = main.getByRole("textbox", { name: "消息内容", exact: true });
  const send = main.getByRole("button", { name: "发送消息", exact: true });
  const stop = main.getByRole("button", { name: "停止当前任务", exact: true });
  const check = main.getByRole("button", { name: "核对发送回执", exact: true });
  const timeline = main.getByTestId("v4-timeline");
  await composer.fill(seed);
  await activate(send, isMobile);
  await expect(timeline.getByText("VidaiMock E2E response.", { exact: true })).toBeVisible();
  await expect(stop).toBeHidden();

  const independent = await newChatContext(browser, testInfo);
  try {
    const other = await independent.newPage();
    const foreignResult = Promise.withResolvers<WebCommandsQueryResult>();
    let queryAsOther: ((request: LookupRequest) => void) | undefined;
    let otherClientId: string | null = null;
    await other.routeWebSocket(
      (url) => url.pathname === "/ws/chat",
      (otherSocket) => {
        const server = otherSocket.connectToServer();
        const probeId = 1_000_000_000;
        otherClientId = new URL(otherSocket.url()).searchParams.get("clientId");
        queryAsOther = (request) => {
          // No UI offers a foreign receipt key. Use the other browser's initialized,
          // real anonymous socket to ask the public RPC, without changing its UI traffic.
          const writer = new BufferWriter();
          serialize(writer, [
            RequestType.Promise,
            probeId,
            IZCodeAgentService.channelName,
            "queryConversationCommandsV4",
          ]);
          serialize(writer, [request]);
          server.send(
            Buffer.from(
              writeProtocolMessage(
                new ProtocolMessage(ProtocolMessageType.Regular, 0, 0, writer.buffer),
              ).buffer,
            ),
          );
        };
        server.onMessage((message) => {
          const frame = rpcMessage(message);
          if (frame?.header[1] === probeId) {
            if (frame.header[0] !== ResponseType.PromiseSuccess) {
              foreignResult.reject(new Error("Unexpected foreign receipt RPC error"));
            } else {
              foreignResult.resolve(webCommandsQueryResultSchema.parse(deserialize(frame.reader)));
            }
            return;
          }
          otherSocket.send(message);
        });
      },
    );
    await other.goto("/chat");
    await openRecent(other, isMobile);
    await activate(receiptSession(other, workspace, /^Chat later receipt original$/), isMobile);
    await expect(other.getByTestId("v4-timeline").getByText(seed, { exact: true })).toBeVisible();

    await composer.fill(later);
    await activate(send, isMobile);
    await expect.poll(() => accepted?.status).toBe("accepted");
    await expect(timeline.getByText(/^Chat controls(?:\s|$)/)).toBeVisible();
    const request = mutations.find(({ envelope }) => envelope.type === "sendText")!;
    const { commandId, sessionId, clientId } = request.envelope;
    expect(sessionId).toBeTruthy();
    expect(otherClientId).toBeTruthy();
    expect(otherClientId).not.toBe(clientId);
    const key = { commandId, sessionId };
    const lookup = {
      workspacePath: request.workspacePath,
      workspaceIdentity: request.workspaceIdentity,
      commands: [key],
    };
    expect(accepted).toMatchObject({ commandId });
    queryAsOther!(lookup);
    expect(await foreignResult.promise).toEqual({ results: [{ key, result: "unknown" }] });
    await expect(check).toBeEnabled({ timeout: 15_000 });
    await expect(check).toBeInViewport({ ratio: 1 });
    await expect(composer).toHaveText(later);
    await expect(stop).toBeEnabled();
    await expect(stop).toBeInViewport({ ratio: 1 });
    await activate(stop, isMobile);
    await expect.poll(() => stopAck?.status).toBe("accepted");
    expect(mutations.find(({ envelope }) => envelope.type === "stop")?.envelope).toMatchObject({
      sessionId,
      commandId: stopAck?.commandId,
      payload: { expectedForegroundExecutionId: expect.any(String) },
    });
    await expect(stop).toBeHidden();
    await expect(timeline.getByText("Chat controls terminal reply.", { exact: true })).toHaveCount(
      0,
    );

    await activate(check, isMobile);
    await expect.poll(() => ownerResult).toEqual({ results: [{ key, result: accepted }] });
    expect(lookups).toEqual([lookup]);
    expect(mutations.map(({ envelope }) => envelope.type)).toEqual([
      "createSession",
      "sendText",
      "stop",
    ]);
    await expect(composer).toBeEmpty();
    await page.reload();
    await openRecent(page, isMobile);
    await activate(receiptSession(page, workspace, /^Chat later receipt original$/), isMobile);
    await expect(timeline.getByText(seed, { exact: true })).toHaveCount(1);
    await expect(timeline.getByText(later, { exact: true })).toHaveCount(1);
    await expect(timeline.getByText("Chat controls terminal reply.", { exact: true })).toHaveCount(
      0,
    );
  } finally {
    await independent.close();
  }
});
