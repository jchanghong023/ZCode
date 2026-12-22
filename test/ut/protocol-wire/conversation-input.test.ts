import { expect, it } from "bun:test";
import {
  isAutomationCreateLimitError,
  parseAutomationRunId,
} from "../../../packages/shared/src/automation-types.js";
import { genUiReferenceSchema } from "../../../packages/shared/src/gen-ui/contract.js";
import { commandPayloadSchemas } from "../../../packages/shared/src/zcode-protocol-v4/command.js";

const send = commandPayloadSchemas.sendText;
const botMessage = {
  messageId: "m-2",
  senderId: "author",
  senderName: "Editor",
  text: "Latest",
  attachmentIndexes: [0],
};
const contextMessage = {
  id: "m-1",
  chatId: "chat-1",
  threadId: "thread-1",
  senderId: "author",
  senderType: "user",
  text: "Previous",
  createdAt: 1,
  kind: "text",
};
const botGroupSource = {
  provider: "feishu",
  botId: "bot-1",
  chatId: "chat-1",
  threadId: "thread-1",
  senderId: "author",
  senderName: "Editor",
  messageId: "m-2",
  messages: [{ ...botMessage, messageId: "m-1", attachmentIndexes: [] }, botMessage],
  topicHistory: {
    checkpoint: "m-2",
    hasGap: true,
    messageCount: 1,
    resourceMessages: [{ messageId: "m-1", count: 1 }],
  },
  topicContext: { checkpoint: "m-2", hasGap: false, messages: [contextMessage] },
};

it("retains scoped Bot history and normalizes the automation delivery recipient", () => {
  const botDeliveryTarget = {
    provider: "weixin",
    chatType: "private",
    botId: " bot-2 ",
    providerUserId: " recipient ",
  };
  const payload = send.parse({ text: "Reply", botGroupSource, botDeliveryTarget });
  expect(payload.botGroupSource).toEqual<typeof botGroupSource>(botGroupSource);
  expect(payload.botDeliveryTarget).toEqual<unknown>({
    ...botDeliveryTarget,
    botId: "bot-2",
    providerUserId: "recipient",
  });
  expect(
    send.safeParse({
      text: "Reply",
      botDeliveryTarget: { ...botDeliveryTarget, providerUserId: " " },
    }).error?.issues[0]?.path,
  ).toEqual(["botDeliveryTarget", "providerUserId"]);
  expect(
    send.safeParse({ text: "Reply", botGroupSource: { ...botGroupSource, provider: "weixin" } })
      .error?.issues[0]?.path,
  ).toEqual(["botGroupSource", "provider"]);
});

it.each([
  ["missing thread", { threadId: undefined }, ["messages", "topicHistory", "topicContext"]],
  [
    "wrong final batched message",
    { messages: [{ ...botMessage, messageId: "m-3" }] },
    ["messages"],
  ],
  ["duplicate batched message", { messages: [botMessage, botMessage] }, ["messages"]],
  [
    "stale history",
    { topicHistory: { ...botGroupSource.topicHistory, checkpoint: "m-1" } },
    ["topicHistory"],
  ],
  [
    "stale context",
    { topicContext: { ...botGroupSource.topicContext, checkpoint: "m-1" } },
    ["topicContext"],
  ],
  [
    "cross-chat context",
    {
      topicContext: {
        ...botGroupSource.topicContext,
        messages: [{ ...contextMessage, chatId: "chat-2" }],
      },
    },
    ["topicContext"],
  ],
  [
    "cross-thread context",
    {
      topicContext: {
        ...botGroupSource.topicContext,
        messages: [{ ...contextMessage, threadId: "thread-2" }],
      },
    },
    ["topicContext"],
  ],
] as const)("does not submit Bot input with %s", (_, change, expectedFields) => {
  const result = send.safeParse({
    text: "Reply",
    botGroupSource: { ...botGroupSource, ...change },
  });
  expect(result.error?.issues.map((issue) => issue.path)).toEqual(
    expectedFields.map((field) => ["botGroupSource", field]),
  );
});

it("preserves JSON widget state in input from absolute executor paths", () => {
  const state = { selected: [1, null, false], caption: "账户" };
  const entries = [
    { path: "/widgets/billing-chart.html", state },
    { path: "C:\\widgets\\revenue-table.html", state: false },
    { path: "\\\\executor\\widgets\\overview.html", state: null },
  ];
  const result = send.parse({ text: "Explain the selection", genUiContext: entries });
  state.selected.push(5);
  expect(result.genUiContext).toEqual<unknown>([
    { path: "/widgets/billing-chart.html", state: { selected: [1, null, false], caption: "账户" } },
    entries[1],
    entries[2],
  ]);
  for (const path of [
    "billing-chart.html",
    "C:widgets\\billing-chart.html",
    "/widgets/../billing-chart.html",
    "/widgets/Billing_chart.html",
    "/widgets/chart.htm",
    "/widgets\n/chart.html",
    "/widgets\0/chart.html",
  ]) {
    expect(genUiReferenceSchema.safeParse({ path }).error?.issues[0]?.path).toEqual(["path"]);
  }
});

it("rejects widget state that would change meaning during JSON serialization", () => {
  const path = "/widgets/overview.html";
  const cyclic: { self?: unknown } = {};
  cyclic.self = cyclic;
  for (const state of [
    undefined,
    { dropped: undefined },
    [NaN],
    Infinity,
    { count: 1n },
    Symbol("hidden"),
    () => 1,
    cyclic,
  ]) {
    expect(
      send.safeParse({ text: "Explain", genUiContext: [{ path, state }] }).error?.issues[0]?.path,
    ).toEqual(["genUiContext"]);
  }
});

it("enforces both per-widget UTF-8 and aggregate context budgets", () => {
  const entry = { path: "/widgets/overview.html", state: "界".repeat(5460) };
  expect(send.parse({ text: "Explain", genUiContext: [entry] }).genUiContext).toEqual([entry]);
  const over = [{ ...entry, state: `${entry.state}界` }];
  const aggregate = Array.from({ length: 4 }, (_, i) => ({
    ...entry,
    path: `/widgets/view-${i}.html`,
  }));
  const tooMany = Array.from({ length: 101 }, (_, i) => ({
    path: `/widgets/view-${i}.html`,
    state: null,
  }));
  for (const genUiContext of [over, aggregate, tooMany]) {
    expect(send.safeParse({ text: "Explain", genUiContext }).error?.issues[0]?.path).toEqual([
      "genUiContext",
    ]);
  }
});

it("distinguishes scheduled and manual automation rows without treating ordinary command IDs as runs", () => {
  expect(parseAutomationRunId("daily:1742320800000")).toEqual({
    automationId: "daily",
    trigger: "schedule",
    scheduledAt: 1742320800000,
  });
  expect(parseAutomationRunId("daily:manual:3c37275a-6ee2-4661-abe8-d2f8f6b23022")).toEqual({
    automationId: "daily",
    trigger: "manual",
  });
  for (const id of [
    "",
    "command-12",
    ":1",
    "daily:",
    "daily:manual:",
    "daily:0",
    "daily:-1",
    "daily:1.5",
    "daily:9007199254740992",
    "daily:unknown:1",
  ]) {
    expect(parseAutomationRunId(id)).toBeNull();
  }
});

it("recognizes the automation creation limit from service errors without classifying unrelated failures", () => {
  const wireError = "Create failed: AUTOMATION_CREATE_LIMIT_REACHED";
  expect(isAutomationCreateLimitError(wireError)).toBe(true);
  expect(isAutomationCreateLimitError(new Error(wireError))).toBe(true);
  for (const unrelated of [undefined, { message: wireError }, new Error("storage unavailable")]) {
    expect(isAutomationCreateLimitError(unrelated)).toBe(false);
  }
});
