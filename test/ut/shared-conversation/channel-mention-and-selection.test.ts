import { describe, expect, it } from "bun:test";
import {
  channelContentPartsSchema,
  channelContentText,
  channelMentionSchema,
  channelReplyHostRequestSchema,
  channelReplyPartsSchema,
  channelReplyResultSchema,
  resolveChannelReplyParts,
  type ChannelContentPart,
} from "../../../packages/shared/src/channel-mention.js";
import {
  buildPromptWithConversationSelections,
  conversationQuoteSchema,
  conversationQuotesSchema,
} from "../../../packages/shared/src/conversationSelection.js";

const mention = {
  type: "channelMention",
  refId: "ref-1",
  name: "Alice",
  channel: "feishu",
  targetId: "ou_abc-123_X",
  idType: "open_id",
  entityType: "user",
} as const;

describe("channelMentionSchema", () => {
  it("accepts well-formed mentions for both channels and entity kinds", () => {
    expect(channelMentionSchema.safeParse(mention).success).toBe(true);
    expect(
      channelMentionSchema.safeParse({ ...mention, channel: "lark", entityType: "bot" }).success,
    ).toBe(true);
    expect(channelMentionSchema.safeParse({ ...mention, entityType: "unknown" }).success).toBe(
      true,
    );
  });

  it("enforces the platform id pattern, literals, lengths and strictness", () => {
    expect(channelMentionSchema.safeParse({ ...mention, targetId: "abc123" }).success).toBe(false);
    expect(channelMentionSchema.safeParse({ ...mention, targetId: "ou_" }).success).toBe(false);
    expect(channelMentionSchema.safeParse({ ...mention, targetId: "ou_has space" }).success).toBe(
      false,
    );
    expect(channelMentionSchema.safeParse({ ...mention, channel: "slack" }).success).toBe(false);
    expect(channelMentionSchema.safeParse({ ...mention, idType: "user_id" }).success).toBe(false);
    expect(channelMentionSchema.safeParse({ ...mention, refId: "" }).success).toBe(false);
    expect(channelMentionSchema.safeParse({ ...mention, name: "x".repeat(201) }).success).toBe(
      false,
    );
    expect(channelMentionSchema.safeParse({ ...mention, extra: 1 }).success).toBe(false);
  });
});

describe("channel content parts", () => {
  it("renders text verbatim and mentions as @name", () => {
    const parts: ChannelContentPart[] = [
      { type: "text", text: "hi " },
      { ...mention },
      { type: "text", text: " and @someone literal" },
    ];
    expect(channelContentText(parts)).toBe("hi @Alice and @someone literal");
    expect(channelContentText([])).toBe("");
  });

  it("bounds the part count and per-part text length", () => {
    const textPart = { type: "text", text: "x" };
    expect(channelContentPartsSchema.safeParse(Array(200).fill(textPart)).success).toBe(true);
    expect(channelContentPartsSchema.safeParse(Array(201).fill(textPart)).success).toBe(false);
    expect(
      channelContentPartsSchema.safeParse([{ type: "text", text: "x".repeat(100_001) }]).success,
    ).toBe(false);
  });
});

describe("resolveChannelReplyParts", () => {
  const source: ChannelContentPart[] = [
    { type: "text", text: "context " },
    { ...mention },
    {
      type: "channelMention",
      refId: "ref-2",
      name: "构建机器人",
      channel: "lark",
      targetId: "ou_bot9",
      idType: "open_id",
      entityType: "bot",
    },
  ];

  it("resolves mention refs to the verified source targets and passes text through", () => {
    const resolved = resolveChannelReplyParts(
      [
        { type: "text", text: "thanks " },
        { type: "mention", refId: "ref-1" },
        { type: "text", text: " & " },
        { type: "mention", refId: "ref-2" },
      ],
      source,
    );
    expect(resolved).toEqual<unknown>([
      { type: "text", text: "thanks " },
      mention,
      { type: "text", text: " & " },
      source[2],
    ]);
    expect(channelContentText(resolved)).toBe("thanks @Alice & @构建机器人");
  });

  it("rejects unresolved mention names outright (Host must resolve them)", () => {
    expect(() =>
      resolveChannelReplyParts([{ type: "mentionName", name: "Alice" }], source),
    ).toThrow("Channel mention name must be resolved by Host");
  });

  it("rejects refs that never appeared in verified source content", () => {
    expect(() => resolveChannelReplyParts([{ type: "mention", refId: "ref-404" }], source)).toThrow(
      "Unknown channel mention reference",
    );
  });

  it("rejects conflicting targets for the same refId even before resolution", () => {
    const conflicting: ChannelContentPart[] = [
      { ...mention },
      { ...mention, targetId: "ou_someone_else" },
    ];
    expect(() => resolveChannelReplyParts([{ type: "text", text: "hi" }], conflicting)).toThrow(
      "Conflicting channel mention reference",
    );
    // The identical target repeated verbatim is fine.
    const repeated: ChannelContentPart[] = [{ ...mention }, { ...mention }];
    expect(resolveChannelReplyParts([{ type: "mention", refId: "ref-1" }], repeated)).toHaveLength(
      1,
    );
  });

  it("validates source mentions through the platform schema", () => {
    const badSource: ChannelContentPart[] = [
      { ...mention, targetId: "not-a-platform-id" },
    ] as ChannelContentPart[];
    expect(() => resolveChannelReplyParts([{ type: "text", text: "hi" }], badSource)).toThrow();
  });

  it("requires 1-2000 rendered characters in the reply", () => {
    expect(() => resolveChannelReplyParts([{ type: "text", text: "   " }], source)).toThrow(
      "Channel reply must contain 1–2000 characters",
    );
    const tooLong = [
      { type: "text", text: "x".repeat(1_500) },
      { type: "text", text: "y".repeat(501) },
    ] as const;
    expect(() => resolveChannelReplyParts([...tooLong], source)).toThrow(
      "Channel reply must contain 1–2000 characters",
    );
    // Exactly 2000 rendered characters passes.
    const exact = [
      { type: "text", text: "x".repeat(1_994) },
      { type: "mention", refId: "ref-1" },
    ] as const;
    expect(resolveChannelReplyParts([...exact], source)).toHaveLength(2);
  });

  it("validates the reply parts schema (bounds and trimming) before resolving", () => {
    expect(() => resolveChannelReplyParts([], source)).toThrow();
    expect(() =>
      resolveChannelReplyParts([{ type: "text", text: "x".repeat(2_001) }], source),
    ).toThrow();
    const trimmed = channelReplyPartsSchema.parse([{ type: "mentionName", name: "  Alice  " }]);
    expect(trimmed).toEqual([{ type: "mentionName", name: "Alice" }]);
  });
});

describe("channel reply result and host request schemas", () => {
  it("accepts delivery results and rejects unknown statuses", () => {
    expect(
      channelReplyResultSchema.safeParse({
        status: "sent",
        deliveryId: "d1",
        providerMessageId: "pm1",
      }).success,
    ).toBe(true);
    expect(
      channelReplyResultSchema.safeParse({ status: "failed", deliveryId: "d1", error: "timeout" })
        .success,
    ).toBe(true);
    expect(channelReplyResultSchema.safeParse({ status: "queued", deliveryId: "d1" }).success).toBe(
      false,
    );
    expect(channelReplyResultSchema.safeParse({ status: "sent" }).success).toBe(false);
  });

  it("accepts clarification results with bounded candidates", () => {
    const clarification = {
      status: "needs_clarification",
      unresolved: [
        {
          name: "Alice",
          reason: "ambiguous",
          candidates: [
            { ref: "r1", name: "Alice A", label: "Alice A (ops)", kind: "user" },
            { ref: "r2", name: "Alice B", label: "Alice B (dev)", kind: "user" },
          ],
          truncated: false,
        },
      ],
    };
    expect(channelReplyResultSchema.safeParse(clarification).success).toBe(true);
    const unresolvedEntry = {
      name: "Alice",
      reason: "ambiguous",
      candidates: [{ ref: "r1", name: "Alice A", label: "Alice A (ops)", kind: "user" }],
      truncated: false,
    };
    expect(
      channelReplyResultSchema.safeParse({
        ...clarification,
        unresolved: [{ ...unresolvedEntry, reason: "confused" }],
      }).success,
    ).toBe(false);
    expect(channelReplyResultSchema.safeParse({ ...clarification, unresolved: [] }).success).toBe(
      false,
    );
    expect(
      channelReplyResultSchema.safeParse({
        ...clarification,
        unresolved: [
          {
            ...unresolvedEntry,
            candidates: Array.from({ length: 11 }, (_, i) => ({
              ref: `r${i}`,
              name: `n${i}`,
              label: `l${i}`,
              kind: "user",
            })),
          },
        ],
      }).success,
    ).toBe(false);
  });

  it("host requests require a workspace path and stay strict", () => {
    const request = {
      taskId: "task-1",
      inputId: "input-1",
      toolCallId: "tool-1",
      parts: [{ type: "text", text: "hello" }],
      workspacePath: "/ws",
    };
    expect(channelReplyHostRequestSchema.safeParse(request).success).toBe(true);
    const { workspacePath: _ws, ...withoutWorkspace } = request;
    expect(channelReplyHostRequestSchema.safeParse(withoutWorkspace).success).toBe(false);
    expect(channelReplyHostRequestSchema.safeParse({ ...request, workspacePath: "" }).success).toBe(
      false,
    );
    expect(channelReplyHostRequestSchema.safeParse({ ...request, sneaky: true }).success).toBe(
      false,
    );
  });
});

describe("conversation quote schemas", () => {
  it("requires an offset datetime when sentAt is present", () => {
    expect(
      conversationQuoteSchema.safeParse({ text: "hi", sentAt: "2026-01-01T08:00:00+08:00" })
        .success,
    ).toBe(true);
    expect(
      conversationQuoteSchema.safeParse({ text: "hi", sentAt: "2026-01-01T08:00:00Z" }).success,
    ).toBe(true);
    expect(
      conversationQuoteSchema.safeParse({ text: "hi", sentAt: "2026-01-01T08:00:00" }).success,
    ).toBe(false);
    expect(conversationQuoteSchema.safeParse({ text: "hi", sentAt: "2026-01-01" }).success).toBe(
      false,
    );
  });

  it("enforces per-quote and total length budgets", () => {
    expect(conversationQuoteSchema.safeParse({ text: "x".repeat(8_000) }).success).toBe(true);
    expect(conversationQuoteSchema.safeParse({ text: "x".repeat(8_001) }).success).toBe(false);
    expect(
      conversationQuoteSchema.safeParse({ text: "x", comment: "y".repeat(2_001) }).success,
    ).toBe(false);
    expect(conversationQuoteSchema.safeParse({ text: "x", agent: "a".repeat(201) }).success).toBe(
      false,
    );

    const exactTotal = [{ text: "x".repeat(8_000) }, { text: "y".repeat(8_000) }];
    expect(conversationQuotesSchema.safeParse(exactTotal).success).toBe(true);
    const overTotal = [{ text: "x".repeat(8_000) }, { text: "y".repeat(8_001) }];
    expect(conversationQuotesSchema.safeParse(overTotal).success).toBe(false);
    expect(
      conversationQuotesSchema.safeParse(Array.from({ length: 9 }, () => ({ text: "x" }))).success,
    ).toBe(false);
  });
});

describe("buildPromptWithConversationSelections", () => {
  it("returns the visible content unchanged when there are no selections", () => {
    expect(buildPromptWithConversationSelections("hello", [])).toBe("hello");
    expect(buildPromptWithConversationSelections("", [])).toBe("");
  });

  it("appends a userselect block carrying only path, text, agent and comment", () => {
    const prompt = buildPromptWithConversationSelections("look at this", [
      {
        text: "quoted words",
        path: "src/a.ts",
        comment: "why?",
        agent: "reviewer",
        senderName: "Bob",
        senderId: "user-42",
        messageId: "msg-7",
        sentAt: "2026-01-01T08:00:00Z",
      },
    ]);
    const expectedBlock = [
      "# userselect:",
      "```userselect",
      JSON.stringify([
        { path: "src/a.ts", text: "quoted words", agent: "reviewer", comment: "why?" },
      ]),
      "```",
    ].join("\n");
    expect(prompt).toBe(`look at this\n\n${expectedBlock}`);
    expect(prompt).not.toContain("Bob");
    expect(prompt).not.toContain("user-42");
    expect(prompt).not.toContain("msg-7");
  });

  it("omits blank or missing path/comment, keeps whitespace-only agent, and handles empty visible text", () => {
    const prompt = buildPromptWithConversationSelections("", [
      { text: "edge", path: "   ", comment: "  ", agent: " " },
      { text: "bare" },
    ]);
    expect(prompt.startsWith("# userselect:")).toBe(true);
    const payload = JSON.parse(prompt.split("\n")[2]!) as Record<string, unknown>[];
    expect(payload).toEqual([{ text: "edge", agent: " " }, { text: "bare" }]);
  });

  it("JSON-escapes multiline and unicode selections", () => {
    const prompt = buildPromptWithConversationSelections("ctx", [
      { text: '第一行\n第二行 "引" \\ 结束', path: "docs/说明.md" },
    ]);
    const payload = JSON.parse(prompt.split("\n")[4]!) as Record<string, unknown>[];
    expect(payload).toEqual([{ path: "docs/说明.md", text: '第一行\n第二行 "引" \\ 结束' }]);
  });
});
