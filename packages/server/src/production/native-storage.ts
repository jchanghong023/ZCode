import { posix, win32 } from "node:path";
import type {
  CommandAck,
  ConversationDelta,
  ReturnedConversationInput,
  WireConversationRow,
} from "@zcode/shared/zcode-protocol-v4";
import type { InstanceStore } from "./instance-store.js";
import { workspaceKeyOf, type SessionRecord, type QueuedInput, type WorkspaceRef } from "../native/runtime.js";

type Receipt = { digest: string; ack: CommandAck };
type StoredLocalCommandReceipt = {
  digest: string;
  ack: Omit<CommandAck, "result"> & { result: { type: "localCommand" } };
};
type StoredReceipt = Receipt | StoredLocalCommandReceipt;
export type NativeAttachment = {
  actor: string;
  sessionId: string;
  workspaceKey: string;
  fileName: string;
  mime: string;
  bytes: Buffer;
  returnedToDraft?: true;
  nativeChatMessage?: { nativeId: string; entryId: string; commandId: string };
};
export type NativeUpload = Omit<
  NativeAttachment,
  "bytes" | "returnedToDraft" | "nativeChatMessage"
> & {
  totalBytes: number;
  totalChunks: number;
  checksum: string;
  chunks: Buffer[];
  ref?: string;
};

type StoredSession = Omit<
  SessionRecord,
  "activeTurn" | "rows" | "returnedInputs" | "queuedInputs"
> & {
  interrupted: boolean;
  returnedInputs: [string, ReturnedConversationInput[]][];
  queuedInputs: Pick<QueuedInput, "actor" | "item">[];
};

type DiscussionWorkspace = { directory: string; namespace: Required<WorkspaceRef> };

export function storedDiscussionNamespace(store: InstanceStore): Required<WorkspaceRef> | undefined {
  const namespace = store.get<Required<WorkspaceRef>>("native:discussion:workspace");
  if (namespace !== undefined && (!namespace || !isDiscussionNamespace(namespace)))
    throw discussionOwnershipError();
  return namespace;
}

function discussionOwnershipError() {
  return new Error("自由讨论存储的工作区归属不一致，无法安全恢复。");
}

function isDiscussionNamespace(value: Required<WorkspaceRef>): boolean {
  const { workspacePath, workspaceIdentity } = value;
  return typeof workspacePath === "string" &&
    [posix, win32].some((path) =>
      path.isAbsolute(workspacePath) &&
      path.normalize(workspacePath) === workspacePath &&
      path.basename(workspacePath) === "discussion"
    ) &&
    typeof workspaceIdentity === "string" && /^workspace:[a-f0-9]{64}$/u.test(workspaceIdentity);
}

function assertDiscussionSessionOwner(
  session: Pick<StoredSession, "chatDirectory" | "workspaceRef" | "workspaceKey">,
  namespace: Required<WorkspaceRef>,
): void {
  if (
    session.chatDirectory !== namespace.workspacePath ||
    session.workspaceRef.workspacePath !== namespace.workspacePath ||
    session.workspaceRef.workspaceIdentity !== namespace.workspaceIdentity ||
    session.workspaceKey !== namespace.workspaceIdentity
  )
    throw discussionOwnershipError();
}

function isStoredLocalCommandReceipt(receipt: StoredReceipt): receipt is StoredLocalCommandReceipt {
  return receipt.ack.result?.type === "localCommand";
}

function atDiscussionPath(ack: CommandAck, path: string): CommandAck {
  const result = ack.result;
  if (result?.type !== "createSession" || !result.workspace || result.workspace.workspacePath === path)
    return ack;
  return { ...ack, result: { ...result, workspace: { ...result.workspace, workspacePath: path } } };
}

/** SQLite mirrors the native projection, not SDK internals. Session rows and attachment bytes are separate from frequently changed headers. */
export class NativeStorage {
  readonly discussionWorkspace?: DiscussionWorkspace;
  private readonly prefix: string;
  private pending?: { committed: Array<() => void>; rolledBack: Array<(error: unknown) => void> };
  constructor(
    private readonly store: InstanceStore,
    private readonly scope: "team" | "discussion",
    managedDiscussionDirectory?: string,
  ) {
    this.prefix = "native:" + scope + ":";
    store.db.exec(`
      CREATE TABLE IF NOT EXISTS published_files (
        id TEXT PRIMARY KEY, session TEXT NOT NULL, name TEXT NOT NULL, size INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS published_files_session ON published_files(session);
      CREATE TABLE IF NOT EXISTS native_rows (
        scope TEXT NOT NULL, session TEXT NOT NULL, id INTEGER NOT NULL, row TEXT NOT NULL,
        PRIMARY KEY(scope,session,id)
      );
      CREATE TABLE IF NOT EXISTS native_bytes (
        scope TEXT NOT NULL, owner TEXT NOT NULL, part INTEGER NOT NULL, bytes BLOB NOT NULL,
        PRIMARY KEY(scope,owner,part)
      );`);
    if (managedDiscussionDirectory !== undefined)
      this.discussionWorkspace = this.openDiscussionWorkspace(managedDiscussionDirectory);
  }

  private openDiscussionWorkspace(directory: string): DiscussionWorkspace {
    const saved = storedDiscussionNamespace(this.store);
    if (saved) return { directory, namespace: saved };

    // 旧库在同一区域始终只有一个固定讨论目录。旧路径只作为历史回执的内部命名空间，
    // 不访问其文件系统，也不把旧路径加入客户端可读范围。
    let namespace: Required<WorkspaceRef> | undefined;
    const adopt = (candidate: Required<WorkspaceRef>) => {
      if (
        !isDiscussionNamespace(candidate) ||
        (namespace && (namespace.workspacePath !== candidate.workspacePath ||
          namespace.workspaceIdentity !== candidate.workspaceIdentity))
      )
        throw discussionOwnershipError();
      namespace ??= candidate;
    };
    for (const [, session] of this.store.entries<StoredSession>(this.prefix + "session:")) {
      const candidate = { workspacePath: session.workspaceRef.workspacePath, workspaceIdentity: session.workspaceKey };
      assertDiscussionSessionOwner(session, candidate);
      adopt(candidate);
    }
    // 只有失败的首发、没有会话的旧库也可能已经保存幂等回执。
    for (const [receiptKey] of this.store.entries<Receipt>(this.prefix + "receipt:")) {
      const parts: unknown = JSON.parse(receiptKey);
      if (!Array.isArray(parts) || parts.length !== 5 ||
        typeof parts[0] !== "string" || !parts[0].startsWith("discussion:") ||
        typeof parts[1] !== "string" || typeof parts[2] !== "string" ||
        (parts[3] !== null && typeof parts[3] !== "string") || typeof parts[4] !== "string")
        throw discussionOwnershipError();
      adopt({ workspacePath: parts[1], workspaceIdentity: parts[2] });
    }
    namespace ??= { workspacePath: directory, workspaceIdentity: workspaceKeyOf({ workspacePath: directory }) };
    this.store.set("native:discussion:workspace", namespace);
    return { directory, namespace };
  }

  transaction<T>(fn: () => T): T {
    if (this.pending) return fn();
    const committed: Array<() => void> = [];
    const rolledBack: Array<(error: unknown) => void> = [];
    this.pending = { committed, rolledBack };
    let result: T;
    try {
      result = this.store.db.transaction(fn)();
    } catch (error) {
      for (const undo of rolledBack.reverse()) undo(error);
      throw error;
    } finally {
      this.pending = undefined;
    }
    for (const notify of committed) notify();
    return result;
  }
  afterCommit(fn: () => void) {
    if (this.pending) this.pending.committed.push(fn);
    else fn();
  }
  onRollback(fn: (error: unknown) => void): void {
    this.pending?.rolledBack.push(fn);
  }
  waitForCommit(): Promise<void> {
    if (!this.pending) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      this.afterCommit(resolve);
      this.onRollback(reject);
    });
  }
  saveReceipt(key: string, value: Receipt) {
    const workspace = this.discussionWorkspace;
    this.store.set(this.prefix + "receipt:" + key, workspace
      ? { ...value, ack: atDiscussionPath(value.ack, workspace.namespace.workspacePath) }
      : value);
  }
  checkpoint(session: SessionRecord) {
    // 接纳命令在同步事务中只会追加新行。保留尾部长度和可变的队列/配置，不为每次输入复制整段历史。
    const count = session.rows.length;
    const before = {
      ...session,
      config: { ...session.config },
      queuedInputs: [...session.queuedInputs],
      returnedInputs: session.returnedInputs && new Map(session.returnedInputs),
    };
    this.onRollback(() => {
      const abandoned = session.activeTurn !== before.activeTurn ? session.activeTurn : null;
      session.rows.length = count;
      for (const key of Object.keys(session))
        if (!Object.hasOwn(before, key)) Reflect.deleteProperty(session, key);
      Object.assign(session, before);
      abandoned?.controller.abort();
    });
  }
  saveSession(session: SessionRecord, deltas?: ConversationDelta[]) {
    const {
      rows,
      activeTurn,
      returnedInputs,
      queuedInputs,
      composerPrediction: _composerPrediction,
      ...meta
    } = session;
    const workspace = this.discussionWorkspace;
    this.transaction(() => {
      this.store.set(this.prefix + "session:" + session.sessionId, {
        ...meta,
        ...(workspace && { chatDirectory: workspace.namespace.workspacePath, workspaceRef: workspace.namespace }),
        interrupted: !!activeTurn,
        returnedInputs: [...(returnedInputs ?? [])],
        queuedInputs: queuedInputs
          .filter((q) => !q.documentReview)
          .map(({ actor, item }) => ({ actor, item })),
      } satisfies StoredSession);
      if (!deltas) {
        this.store.db
          .query("DELETE FROM native_rows WHERE scope=? AND session=? AND id>?")
          .run(this.scope, session.sessionId, rows.at(-1)?.rowId ?? -1);
        for (const row of rows) this.saveRow(session.sessionId, row);
        return;
      }
      for (const delta of deltas) {
        if (delta.op === "row.removed") {
          this.store.db
            .query("DELETE FROM native_rows WHERE scope=? AND session=? AND id>=?")
            .run(this.scope, session.sessionId, delta.fromRowId);
          continue;
        }
        const row =
          delta.op === "row.appended" || delta.op === "row.upserted"
            ? delta.row
            : delta.op === "row.delta"
              ? rows.find((r) => r.rowId === delta.rowId)
              : undefined;
        if (row) this.saveRow(session.sessionId, row);
      }
    });
  }
  private saveRow(id: string, row: WireConversationRow) {
    this.store.db
      .query("INSERT OR REPLACE INTO native_rows(scope,session,id,row) VALUES (?,?,?,?)")
      .run(this.scope, id, row.rowId, JSON.stringify(row));
  }
  saveUpload(key: string, upload: NativeUpload) {
    const { chunks: _chunks, ...meta } = upload;
    this.store.set(this.prefix + "upload:" + key, meta);
  }
  saveChunk(key: string, index: number, bytes: Buffer) {
    this.store.db
      .query("INSERT INTO native_bytes(scope,owner,part,bytes) VALUES (?,?,?,?)")
      .run(this.scope, "upload:" + key, index, bytes);
  }
  saveAttachment(ref: string, attachment: NativeAttachment) {
    const { bytes, ...meta } = attachment;
    this.store.set(this.prefix + "attachment:" + ref, meta);
    this.store.db
      .query("INSERT INTO native_bytes(scope,owner,part,bytes) VALUES (?,?,0,?)")
      .run(this.scope, "attachment:" + ref, bytes);
  }
  bindChatAttachment(
    ref: string,
    nativeChatMessage: NonNullable<NativeAttachment["nativeChatMessage"]>,
  ) {
    const key = this.prefix + "attachment:" + ref;
    const value = this.store.get<Omit<NativeAttachment, "bytes">>(key);
    if (value) this.store.set(key, { ...value, nativeChatMessage });
  }
  returnAttachment(ref: string) {
    const key = this.prefix + "attachment:" + ref;
    const value = this.store.get<Omit<NativeAttachment, "bytes">>(key);
    if (value && !value.returnedToDraft) this.store.set(key, { ...value, returnedToDraft: true });
  }
  remove(kind: "attachment" | "upload", id: string) {
    this.store.db
      .query("DELETE FROM native_bytes WHERE scope=? AND owner=?")
      .run(this.scope, kind + ":" + id);
    this.store.db.query("DELETE FROM records WHERE name=?").run(this.prefix + kind + ":" + id);
  }
  private bytes(key: string): Buffer[] {
    return this.store.db
      .query<{ bytes: Uint8Array }, [string, string]>(
        "SELECT bytes FROM native_bytes WHERE scope=? AND owner=? ORDER BY part",
      )
      .all(this.scope, key)
      .map(({ bytes }) => Buffer.from(bytes));
  }
  restore(
    sessions: Map<string, SessionRecord>,
    receipts: Map<string, Receipt>,
    uploads: Map<string, NativeUpload>,
    attachments: Map<string, NativeAttachment>,
  ) {
    for (const [id, meta] of this.store.entries<Omit<NativeAttachment, "bytes">>(
      this.prefix + "attachment:",
    )) {
      const [bytes] = this.bytes("attachment:" + id);
      if (!bytes) throw new Error("无法恢复已提交附件。");
      attachments.set(id, { ...meta, bytes });
    }
    for (const [id, meta] of this.store.entries<Omit<NativeUpload, "chunks">>(
      this.prefix + "upload:",
    ))
      uploads.set(id, { ...meta, chunks: this.bytes("upload:" + id) });
    const workspace = this.discussionWorkspace;
    for (const [id, value] of this.store.entries<StoredReceipt>(this.prefix + "receipt:")) {
      // 子对话不再发送输入；其旧回执不参与主对话的幂等匹配。
      if (value.digest.startsWith("subagent:")) continue;
      if (isStoredLocalCommandReceipt(value)) {
        // 主对话旧命令仍可查询原决定，但不能把已删除的结果类型返回给网页。
        const { result: _obsoleteResult, ...ack } = value.ack;
        receipts.set(id, { digest: value.digest, ack });
        continue;
      }
      const ack = workspace ? atDiscussionPath(value.ack, workspace.directory) : value.ack;
      receipts.set(id, ack === value.ack ? value : { digest: value.digest, ack });
    }
    for (const [id, meta] of this.store.entries<StoredSession>(this.prefix + "session:")) {
      if (workspace) assertDiscussionSessionOwner(meta, workspace.namespace);
      const { interrupted, returnedInputs, queuedInputs, ...snapshot } = meta;
      const rows = this.store.db
        .query<{ row: string }, [string, string]>(
          "SELECT row FROM native_rows WHERE scope=? AND session=? ORDER BY id",
        )
        .all(this.scope, id)
        .map((record) => JSON.parse(record.row) as WireConversationRow);
      const session: SessionRecord = {
        ...snapshot,
        ...(workspace && {
          chatDirectory: workspace.directory,
          workspaceRef: { ...workspace.namespace, workspacePath: workspace.directory },
        }),
        rows,
        returnedInputs: new Map(returnedInputs),
        queuedInputs: [],
        activeTurn: null,
      };
      const interruptedForeground = interrupted || queuedInputs.length > 0;
      let backgroundTurns: Set<string> | undefined;
      if (!interruptedForeground && this.scope === "discussion") {
        for (const row of rows)
          if (row.kind === "turnHeader" && row.origin === "backgroundResult" && row.state === "running")
            (backgroundTurns ??= new Set()).add(row.turnId);
      }
      if (interruptedForeground || backgroundTurns) {
        // 服务重启丢失了 SDK 的活跃执行，只收口未完成投影和提交者各自的输入，不重放工具或消息。
        this.transaction(() => {
          const now = Date.now();
          for (const row of rows) {
            if (!interruptedForeground && !backgroundTurns?.has(row.turnId)) continue;
            if (!markInterrupted(row, now)) continue;
            this.saveRow(id, row);
          }
          for (const { actor, item } of queuedInputs) {
            const returned = session.returnedInputs!.get(actor) ?? [];
            const { sourceCommandId, text, attachments: refs, conversationQuotes } = item;
            returned.push({ sourceCommandId, text, attachments: refs, conversationQuotes });
            session.returnedInputs!.set(actor, returned);
            for (const { ref } of refs) {
              const attachment = attachments.get(ref);
              if (attachment) {
                attachment.returnedToDraft = true;
                this.returnAttachment(ref);
              }
            }
          }
          if (interruptedForeground) session.phase = "completedInterrupted";
          session.revision++;
          session.seq++;
          this.saveSession(session);
        });
      }
      sessions.set(id, session);
    }
  }
}
function markInterrupted(row: WireConversationRow, now: number): boolean {
  if (row.kind === "turnHeader" && row.state === "running") {
    row.state = "completedInterrupted";
    row.endedAt = now;
    return true;
  }
  if ((row.kind === "assistantText" || row.kind === "reasoning") && row.state === "streaming") {
    row.state = "interrupted";
    return true;
  }
  if (
    row.kind === "toolCall" &&
    ["inputStreaming", "pendingApproval", "running"].includes(row.status)
  ) {
    row.status = "cancelled";
    row.endedAt = now;
    return true;
  }
  if (row.kind === "subagent" && row.status === "running") {
    row.status = "unknown";
    return true;
  }
  return false;
}
