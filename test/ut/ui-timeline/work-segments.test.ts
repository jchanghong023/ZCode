import { describe, expect, it } from "bun:test";
import {
  buildConversationTurnWorkSegments,
  resolveConversationTurnWorkDurationMs,
  resolveConversationTurnWorkStatus,
} from "../../../packages/ui/src/v4/conversationTurnWorkSegments.js";
import {
  buildConversationFlowItems,
  readPublishedFileResult,
} from "../../../packages/ui/src/v4/conversationTurnFlowItems.js";
import { artifact, header, marker, text, tool, user } from "./fixtures.js";

const work = (rowId: number) => tool({ rowId });

describe("resolveConversationTurnWorkStatus", () => {
  it("controlOnly 轮恒无工作状态，即使在跑且有工作行", () => {
    expect(
      resolveConversationTurnWorkStatus(
        header({ executionKind: "controlOnly", state: "running" }),
        [work(2)],
        true,
        100,
      ),
    ).toBeUndefined();
  });

  it("无工作行、无时长、非运行 → undefined；agent 头 activeMs=0 算有工作", () => {
    const agent = header({ executionKind: "agent" });
    expect(resolveConversationTurnWorkStatus(agent, [], false, undefined)).toBeUndefined();
    expect(resolveConversationTurnWorkStatus(agent, [], false, 0)).toEqual({
      state: "completed",
      durationMs: 0,
    });
    // 非 agent 头缺 executionKind 时 0 时长不构成工作，500 才构成。
    const legacy = header({ executionKind: undefined });
    expect(resolveConversationTurnWorkStatus(legacy, [], false, 0)).toBeUndefined();
    expect(resolveConversationTurnWorkStatus(legacy, [], false, 500)).toEqual({
      state: "completed",
      durationMs: 500,
    });
  });

  it("状态优先级 running > interrupted > failed(仅末段) > completed", () => {
    const failed = header({ state: "failed" });
    expect(resolveConversationTurnWorkStatus(failed, [work(2)], true, 10, true)?.state).toBe(
      "running",
    );
    expect(resolveConversationTurnWorkStatus(failed, [work(2)], false, 10, true)?.state).toBe(
      "interrupted",
    );
    expect(
      resolveConversationTurnWorkStatus(failed, [work(2)], false, 10, false, true)?.state,
    ).toBe("failed");
    expect(
      resolveConversationTurnWorkStatus(failed, [work(2)], false, 10, false, false)?.state,
    ).toBe("completed");
  });

  it("durationMs 缺席时不写键", () => {
    const status = resolveConversationTurnWorkStatus(header(), [work(2)], false, undefined);
    expect(status).toEqual({ state: "completed" });
    expect(Object.hasOwn(status!, "durationMs")).toBe(false);
  });
});

describe("resolveConversationTurnWorkDurationMs", () => {
  it("activeMs 优先（含 0），其次 endedAt-startedAt 并钳到 0", () => {
    expect(
      resolveConversationTurnWorkDurationMs(
        header({ activeMs: 0, startedAt: 1000, endedAt: 5000 }),
        {},
        false,
      ),
    ).toBe(0);
    expect(
      resolveConversationTurnWorkDurationMs(header({ startedAt: 1000, endedAt: 400 }), {}, false),
    ).toBe(0);
    expect(
      resolveConversationTurnWorkDurationMs(header({ startedAt: 1000, endedAt: 2600 }), {}, false),
    ).toBe(1600);
  });

  it("无终局时间时只有运行中吃 nowMs，完成态不随时钟增长", () => {
    const h = header({ startedAt: 1000 });
    expect(resolveConversationTurnWorkDurationMs(h, { nowMs: 1800 }, true)).toBe(800);
    expect(resolveConversationTurnWorkDurationMs(h, { nowMs: 1800 }, false)).toBeUndefined();
    expect(resolveConversationTurnWorkDurationMs(h, {}, true)).toBeUndefined();
    expect(resolveConversationTurnWorkDurationMs(undefined, { nowMs: 1800 }, true)).toBeUndefined();
    expect(resolveConversationTurnWorkDurationMs(h, { nowMs: 500 }, true)).toBe(0);
  });
});

describe("readPublishedFileResult", () => {
  const published = (over: Parameters<typeof tool>[0]) =>
    tool({
      toolName: "publish_file",
      status: "success",
      output: { display: { kind: "published_file", path: "/out/a.pdf" } } as never,
      ...over,
    });

  it("仅 success 的 publish_file + published_file display 才命中", () => {
    expect(readPublishedFileResult(published({}))).toMatchObject({ kind: "published_file" });
    expect(readPublishedFileResult(published({ toolName: "write" }))).toBeUndefined();
    expect(readPublishedFileResult(published({ status: "running" }))).toBeUndefined();
    expect(
      readPublishedFileResult(published({ output: { display: { kind: "file_diff" } } as never })),
    ).toBeUndefined();
    expect(readPublishedFileResult(tool({ toolName: "publish_file" }))).toBeUndefined();
  });
});

describe("buildConversationFlowItems", () => {
  it("用户行直通、轮头跳过、历史/后续工具分组、尾行剔除", () => {
    const u = user({ rowId: 2 });
    const t1 = tool({ rowId: 3 });
    const tx = text({ rowId: 4 });
    const t2 = tool({ rowId: 5 });
    const tail = marker({ rowId: 6, lane: "turnTailBoundary" });
    const items = buildConversationFlowItems({
      orderedRows: [header({ rowId: 1 }), u, t1, tx, t2, tail],
      assistantHistoryRows: [t1],
      assistantFollowingRows: [t2],
      assistantTailRows: [tail],
      visibleAssistantTextRow: tx,
      latestAssistantTextRow: tx,
      timelineOnly: false,
    });
    expect(items.map((i) => i.kind)).toEqual([
      "userInput",
      "assistantHistory",
      "assistantText",
      "assistantWork",
    ]);
    const textItem = items[2];
    expect(textItem).toMatchObject({ kind: "assistantText", latest: true });
    expect(items[1]).toMatchObject({ kind: "assistantHistory", rows: [t1] });
    expect(items[3]).toMatchObject({ kind: "assistantWork", rows: [t2] });
  });

  it("正式交付（published_file）即便在历史集合内也留在工作流原位、不进折叠历史组", () => {
    const u = user({ rowId: 2 });
    const t1 = tool({ rowId: 3 });
    const pub = tool({
      rowId: 4,
      toolName: "publish_file",
      status: "success",
      output: { display: { kind: "published_file", path: "/x" } } as never,
    });
    const t2 = tool({ rowId: 5 });
    const items = buildConversationFlowItems({
      orderedRows: [u, t1, pub, t2],
      assistantHistoryRows: [t1, pub, t2],
      assistantFollowingRows: [],
      assistantTailRows: [],
      timelineOnly: false,
    });
    expect(items.map((i) => i.kind)).toEqual([
      "userInput",
      "assistantHistory",
      "assistantWork",
      "assistantHistory",
    ]);
    expect(items[2]).toMatchObject({ rows: [pub] });
  });

  it("timelineOnly 不外置正文，全部工作行（含正文）成一组 assistantWork", () => {
    const tx = text({ rowId: 3 });
    const t1 = tool({ rowId: 4 });
    const items = buildConversationFlowItems({
      orderedRows: [user({ rowId: 2 }), tx, t1],
      assistantHistoryRows: [t1],
      assistantFollowingRows: [],
      assistantTailRows: [],
      visibleAssistantTextRow: tx,
      timelineOnly: true,
    });
    expect(items).toEqual([
      { kind: "userInput", row: expect.objectContaining({ rowId: 2 }) },
      { kind: "assistantWork", rows: [tx, t1] },
    ]);
  });

  it("非可见正文不在 history/following/tail 内时仍独立成项但 latest=false", () => {
    const tx = text({ rowId: 3 });
    const items = buildConversationFlowItems({
      orderedRows: [tx],
      assistantHistoryRows: [],
      assistantFollowingRows: [],
      assistantTailRows: [],
      timelineOnly: false,
    });
    expect(items).toEqual([{ kind: "assistantText", row: tx, latest: false }]);
  });
});

const segOpts = (over: Partial<Parameters<typeof buildConversationTurnWorkSegments>[0]> = {}) => ({
  key: "turn:1",
  orderedRows: [] as never,
  assistantTailRows: [] as never,
  isRunning: false,
  isLastTurn: true,
  isInterrupted: false,
  forceOpenHistory: false,
  timelineOnly: false,
  ...over,
});

describe("buildConversationTurnWorkSegments", () => {
  it("单段完成：正文外置、之前工具进 history、之后工具进 following", () => {
    const u = user({ rowId: 2 });
    const t1 = tool({ rowId: 3 });
    const tx = text({ rowId: 4 });
    const t2 = tool({ rowId: 5 });
    const [seg] = buildConversationTurnWorkSegments(
      segOpts({
        header: header({ activeMs: 900 }),
        orderedRows: [u, t1, tx, t2],
        latestAssistantTextRow: tx,
      }),
    );
    expect(seg!.key).toBe("turn:1");
    expect(seg!.assistantHistoryRows).toEqual([t1]);
    expect(seg!.assistantFollowingRows).toEqual([t2]);
    expect(seg!.assistantWorkRows).toEqual([t1, tx, t2]);
    expect(seg!.workStatus).toEqual({ state: "completed", durationMs: 900 });
    expect(seg!.assistantHistoryDefaultOpen).toBe(false);
    expect(seg!.flowItems.map((i) => i.kind)).toEqual([
      "userInput",
      "assistantHistory",
      "assistantText",
      "assistantWork",
    ]);
  });

  it("运行中末段不外置中间正文、全部进 history 且默认展开；运行时长用 nowMs", () => {
    const tx = text({ rowId: 4, state: "streaming" });
    const [seg] = buildConversationTurnWorkSegments(
      segOpts({
        header: header({ state: "running", startedAt: 1000 }),
        orderedRows: [user({ rowId: 2 }), tool({ rowId: 3 }), tx],
        isRunning: true,
        nowMs: 1700,
      }),
    );
    expect(seg!.assistantHistoryRows.map((r) => r.rowId)).toEqual([3, 4]);
    expect(seg!.workStatus).toEqual({ state: "running", durationMs: 700 });
    expect(seg!.assistantHistoryDefaultOpen).toBe(true);
  });

  it("运行中若传入产品级最终正文则仍外置它", () => {
    const tx = text({ rowId: 4, actions: { canFork: true } });
    const [seg] = buildConversationTurnWorkSegments(
      segOpts({
        header: header({ state: "running", startedAt: 1000 }),
        orderedRows: [user({ rowId: 2 }), tool({ rowId: 3 }), tx, tool({ rowId: 5 })],
        latestAssistantTextRow: tx,
        isRunning: true,
        nowMs: 1500,
      }),
    );
    expect(seg!.assistantHistoryRows.map((r) => r.rowId)).toEqual([3]);
    expect(seg!.assistantFollowingRows.map((r) => r.rowId)).toEqual([5]);
  });

  it("已完成单段无外置正文且有工作行 → 默认展开历史；timelineOnly 则不展开且无 history", () => {
    const rows = [user({ rowId: 2 }), tool({ rowId: 3 })];
    const [open] = buildConversationTurnWorkSegments(
      segOpts({ header: header(), orderedRows: rows }),
    );
    expect(open!.assistantHistoryDefaultOpen).toBe(true);
    const [tl] = buildConversationTurnWorkSegments(
      segOpts({ header: header(), orderedRows: rows, timelineOnly: true, forceOpenHistory: true }),
    );
    expect(tl!.assistantHistoryDefaultOpen).toBe(false);
    expect(tl!.assistantHistoryRows).toEqual([]);
  });

  it("旧快照逐条 guided 切段，但相邻 guided 并入同段；时长按 guided createdAt 边界回退", () => {
    const rows = [
      user({ rowId: 2, entityId: "e1", createdAt: 1000 }),
      tool({ rowId: 3 }),
      user({ rowId: 4, entityId: "g1", guided: true, createdAt: 1400 }),
      user({ rowId: 5, entityId: "g2", guided: true, createdAt: 1500 }),
      text({ rowId: 6 }),
      user({ rowId: 7, entityId: "g3", guided: true, createdAt: 2200 }),
      tool({ rowId: 8 }),
    ];
    const segs = buildConversationTurnWorkSegments(
      segOpts({ header: header({ startedAt: 1000, endedAt: 3000 }), orderedRows: rows }),
    );
    expect(segs).toHaveLength(3);
    expect(segs.map((s) => s.key)).toEqual(["turn:1", "turn:1:guide:g1", "turn:1:guide:g3"]);
    expect(segs.map((s) => s.workStatus?.durationMs)).toEqual([400, 800, 800]);
    // guided 并入段后、文本落在 g1 段（该段已完成，末行正文外置）。
    expect(segs[0]!.flowItems.map((i) => i.kind)).toEqual(["userInput", "assistantHistory"]);
    expect(segs[1]!.flowItems.map((i) => i.kind)).toContain("assistantText");
  });

  it("CLI workSegments 只在段首 trigger 切分，且段时长按 triggerEntityId 找事实（优先于下标）", () => {
    const h = header({
      startedAt: 1000,
      endedAt: 3000,
      workSegments: [
        { segmentId: "s1", triggerEntityId: "e1", startedAt: 1000, activeMs: 111 },
        { segmentId: "sx", triggerEntityId: "other", startedAt: 1200, activeMs: 999 },
        { segmentId: "s2", triggerEntityId: "g1", startedAt: 1400, activeMs: 222 },
      ],
    });
    const rows = [
      user({ rowId: 2, entityId: "e1", createdAt: 1000 }),
      tool({ rowId: 3 }),
      user({ rowId: 4, entityId: "g1", guided: true, createdAt: 1400 }),
      user({ rowId: 5, entityId: "g2", guided: true, createdAt: 1500 }),
      text({ rowId: 6 }),
    ];
    const segs = buildConversationTurnWorkSegments(segOpts({ header: h, orderedRows: rows }));
    expect(segs).toHaveLength(2);
    expect(segs.map((s) => s.workStatus?.durationMs)).toEqual([111, 222]);
    expect(segs[1]!.key).toBe("turn:1:guide:g1");
  });

  it("段事实 endedAt 直接换算、运行段事实用 nowMs；interrupted 只落在末段", () => {
    const h = header({
      state: "completedInterrupted",
      startedAt: 1000,
      workSegments: [
        { segmentId: "s1", triggerEntityId: "e1", startedAt: 1000, endedAt: 1600 },
        { segmentId: "s2", triggerEntityId: "g1", startedAt: 1600 },
      ],
    });
    const rows = [
      user({ rowId: 2, entityId: "e1" }),
      tool({ rowId: 3 }),
      user({ rowId: 4, entityId: "g1", guided: true }),
      tool({ rowId: 5 }),
    ];
    const segs = buildConversationTurnWorkSegments(
      segOpts({ header: h, orderedRows: rows, isInterrupted: true, isRunning: true, nowMs: 2400 }),
    );
    expect(segs.map((s) => s.workStatus)).toEqual([
      { state: "completed", durationMs: 600 },
      { state: "running", durationMs: 800 },
    ]);
  });

  it("尾行（turnTailBoundary/artifact 后缀）不进 flow，但计入 assistantWorkRows", () => {
    const tail = marker({ rowId: 6, lane: "turnTailBoundary" });
    const art = artifact({ rowId: 7 });
    const [seg] = buildConversationTurnWorkSegments(
      segOpts({
        header: header(),
        orderedRows: [user({ rowId: 2 }), tool({ rowId: 3 }), text({ rowId: 4 }), tail, art],
        assistantTailRows: [tail] as never,
      }),
    );
    expect(seg!.assistantWorkRows.map((r) => r.rowId)).toEqual([3, 4, 6, 7]);
    expect(
      seg!.flowItems.flatMap((i) => ("rows" in i ? i.rows.map((r) => r.rowId) : [i.row.rowId])),
    ).not.toContain(6);
  });

  it("空行集 → 无段；forceOpenHistory 使段默认展开", () => {
    expect(buildConversationTurnWorkSegments(segOpts({ orderedRows: [] }))).toEqual([]);
    const [seg] = buildConversationTurnWorkSegments(
      segOpts({
        header: header(),
        orderedRows: [user({ rowId: 2 }), tool({ rowId: 3 }), text({ rowId: 4 })],
        forceOpenHistory: true,
      }),
    );
    expect(seg!.assistantHistoryDefaultOpen).toBe(true);
  });
});
