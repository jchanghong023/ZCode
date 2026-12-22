import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "bun:test";
import type { QueueItem } from "@zcode/shared/zcode-protocol-v4";
import { ProductionStore } from "../../../packages/server/src/aireq/production-store.js";
import { SessionRuntime, workspaceKeyOf, type SessionRecord } from "../../../packages/server/src/native/runtime.js";
import { NativeZCodeAgentService } from "../../../packages/server/src/native/zcodeAgent.js";
import type { OmpEngine } from "../../../packages/server/src/production/omp.js";

it("turn-init write failure returns the admitted input to its actor and the same session continues after storage recovers", async () => {
  const root = mkdtempSync(join(tmpdir(), "zcode-turn-recovery-"));
  const store = new ProductionStore("yellow", root, join(root, "exchange"));
  const run = vi.fn(async () => "完成");
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => {
    unhandled.push(reason);
  };
  process.on("unhandledRejection", onUnhandled);
  try {
    const runtime = new SessionRuntime();
    const service = new NativeZCodeAgentService(
      runtime,
      undefined,
      { actorKey: () => "client", discussionDirectory: () => root },
      { engine: { run } as unknown as OmpEngine, store },
    );
    const session: SessionRecord = {
      sessionId: "sess-recovery",
      workspaceKey: workspaceKeyOf({ workspacePath: root }),
      workspaceRef: { workspacePath: root, workspaceIdentity: workspaceKeyOf({ workspacePath: root }) },
      skills: [],
      logEpoch: "epoch-recovery",
      seq: 0,
      revision: 0,
      phase: "draft",
      createdAt: 1,
      lastActivityAt: 1,
      meta: { title: "恢复测试", titleSource: "generated" },
      rows: [],
      chatDirectory: root,
      usage: {
        contextWindow: null,
        cumulative: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
      },
      plan: null,
      queuedInputs: [],
      nextAdmissionSeq: 1,
      activeTurn: null,
      config: {
        provider: "",
        model: "zcode-chat",
        thought: "default",
        thoughtLevels: [],
        followupMode: "queue",
        mode: "build",
      },
    };
    runtime.sessions.set(session.sessionId, session);

    const actor = "a00000001:client"; // AIReq 接纳时的工号:clientId，不是裸 clientId。
    const attachmentRef = "att-recovery";
    const attachment = {
      actor,
      sessionId: session.sessionId,
      workspaceKey: session.workspaceKey,
      fileName: "note.txt",
      mime: "text/plain",
      bytes: Buffer.from("note"),
    };
    const internal = service as unknown as {
      attachments: Map<string, typeof attachment>;
      storage: { saveAttachment(ref: string, value: typeof attachment): void };
      createQueueItem(
        s: SessionRecord,
        input: { commandId: string; clientId: string; text: string },
        delivery: "queue",
      ): QueueItem;
      startTurn(s: SessionRecord, input: object): void;
    };
    internal.attachments.set(attachmentRef, attachment);
    internal.storage.saveAttachment(attachmentRef, attachment);

    const originalSet = store.set.bind(store);
    let storageFailing = true;
    // 同一写入路径连续失败：初始化、失败提示、结算补丁及附件状态写入全部命中故障。
    const writeFault = vi.spyOn(store, "set").mockImplementation((name: string, value: unknown) => {
      if (storageFailing) throw new Error("窄依赖故障：会话写入持续失败");
      originalSet(name, value);
    });

    const followUpInput = { commandId: "cmd-queued", clientId: "client", actor, text: "排队后续" };
    // undeliveredSkill 让失败结算保留 queue 项并走 maybeStartFollowUp 这一真实消费者。
    const first = {
      commandId: "cmd-first",
      clientId: "client",
      actor,
      text: "首轮",
      attachments: [
        {
          ref: attachmentRef,
          bytes: attachment.bytes.length,
          mime: "text/plain",
          fileName: "note.txt",
        },
      ],
      conversationQuotes: [{ text: "引用正文" }],
      context: { args: "", skill: { name: "recovery-skill", description: "test" } },
    };
    session.queuedInputs.push({
      item: internal.createQueueItem(session, followUpInput, "queue"),
      actor,
    });

    internal.startTurn(session, first);
    await vi.waitFor(() => {
      expect(session.activeTurn).toBeNull();
      expect(run).not.toHaveBeenCalled();
    });
    // 二次写入确实失败过，证明旧实现「先写失败提示再释放」会被命中。
    expect(writeFault.mock.calls.length).toBeGreaterThan(2);
    expect(session.queuedInputs).toEqual([]);
    // 按接纳时的 actor 退回，且附件状态写入异常不吞正文与引用。
    const returned = session.returnedInputs?.get(actor);
    expect(returned?.map(({ sourceCommandId }) => sourceCommandId)).toEqual(
      expect.arrayContaining(["cmd-first", "cmd-queued"]),
    );
    const returnedFirst = returned?.find(({ sourceCommandId }) => sourceCommandId === "cmd-first");
    expect(returnedFirst).toMatchObject({
      text: "首轮",
      conversationQuotes: [{ text: "引用正文" }],
    });
    expect(returnedFirst?.attachments.map(({ ref }) => ref)).toEqual([attachmentRef]);
    expect(
      (internal.attachments.get(attachmentRef) as { returnedToDraft?: true } | undefined)
        ?.returnedToDraft,
    ).toBe(true);
    expect(unhandled).toEqual([]);

    storageFailing = false;
    const third = { commandId: "cmd-third", clientId: "client", actor, text: "恢复后续写" };
    internal.startTurn(session, third);
    await vi.waitFor(() => {
      expect(run).toHaveBeenCalledTimes(1);
      expect(session.activeTurn).toBeNull();
    });
    expect(session.phase).toBe("completedSuccess");
    const rowIds = session.rows.map(({ rowId }) => rowId);
    expect(new Set(rowIds).size).toBe(rowIds.length);
    expect(unhandled).toEqual([]);
  } finally {
    process.off("unhandledRejection", onUnhandled);
    vi.restoreAllMocks();
    store.db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
