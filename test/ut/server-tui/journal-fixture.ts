import { closeSync, openSync, unlinkSync } from "node:fs";
import {
  appendFile,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ConversationTopicWireCandidate } from "@zcode/shared/zcode-protocol-v4";
import { ProductionStore } from "../../../packages/server/src/aireq/production-store.js";
import { workspaceKeyOf, SessionRuntime } from "../../../packages/server/src/native/runtime.js";
import { NativeZCodeAgentService } from "../../../packages/server/src/native/zcodeAgent.js";
import { NativeStorage } from "../../../packages/server/src/production/native-storage.js";
import type { OmpEngine } from "../../../packages/server/src/production/omp.js";
import type {
  OmpSessionManager,
  SdkModules,
} from "../../../packages/server/src/production/omp-sdk.js";
import {
  TuiChatHistory,
  type OmpTuiMessage,
} from "../../../packages/server/src/production/tui-chat-history.js";
import {
  logicalFrames,
  makeSession,
  type CommandParams,
  type Envelope,
} from "../server-native/helpers.js";

const timestamp = "2024-09-02T09:30:00.000Z";
type Header = { type: "session"; version: number; id: string; cwd: string; timestamp: string };
export type JournalTarget = { sessionId: string; workspacePath: string; workspaceIdentity: string };
type Entry = { id: string } & (
  | { type: "message"; message: OmpTuiMessage }
  | { type: "session_info"; name: string }
  | { type: "model_change"; provider: string; modelId: string }
  | { type: "thinking_level_change"; thinkingLevel: string }
  | { type: "mode_change"; mode: string; data?: { workModeId: string } }
  | { type: "model_usage"; usage: ReturnType<OmpSessionManager["getUsageStatistics"]> }
);

export function input(id: string, content: string, at = Date.parse(timestamp)): Entry {
  return { type: "message", id, message: { role: "user", content, timestamp: at } };
}

async function readJournal(file: string) {
  const [first, ...entries] = (await readFile(file, "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Header | Entry);
  if (first?.type !== "session" || entries.some((entry) => entry.type === "session")) {
    throw new Error("Invalid fixture journal");
  }
  const branch = entries as Entry[];
  return {
    header: first,
    branch,
    messages: branch.flatMap((entry) => (entry.type === "message" ? [entry.message] : [])),
    title: branch.findLast((entry) => entry.type === "session_info")?.name,
  };
}

export async function createJournalFixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "aireq-server-tui-")));
  const journalRoot = join(root, "sessions");
  const project = join(root, "project");
  const otherProject = join(root, "other-project");
  await Promise.all([journalRoot, project, otherProject].map((folder) => mkdir(folder)));
  const targetFor = (sessionId: string, workspacePath = project): JournalTarget => ({
    sessionId,
    workspacePath,
    workspaceIdentity: workspaceKeyOf({ workspacePath }),
  });

  // Use the SDK's journal-facing port only. The fixture enumerates and reads disk, sharing an
  // exclusive lease across readers; it cannot create an Agent, send input, or invoke a model.
  let beforeRead: (() => Promise<void>) | undefined;
  const sessionManager: Pick<SdkModules["SessionManager"], "listAll" | "open"> = {
    async listAll() {
      const files = (await readdir(journalRoot)).filter((name) => name.endsWith(".jsonl"));
      return Promise.all(
        files.map(async (name) => {
          const path = join(journalRoot, name);
          const { header, messages, title } = await readJournal(path);
          const first = messages.find((message) => message.role === "user")?.content;
          return {
            id: header.id,
            cwd: header.cwd,
            path,
            title,
            firstMessage: typeof first === "string" ? first : "(no messages)",
            created: new Date(header.timestamp),
            modified: (await stat(path)).mtime,
          };
        }),
      );
    },
    async open(file, _sessionDir, _cwd, options) {
      if (options?.readOnly) await beforeRead?.();
      const { header, branch, messages, title } = await readJournal(file);
      const lock = `${file}.owner`;
      let lease: number | undefined;
      const model = branch.findLast((entry) => entry.type === "model_change");
      const thinkingLevel = branch.findLast(
        (entry) => entry.type === "thinking_level_change",
      )?.thinkingLevel;
      const manager: Partial<OmpSessionManager> = {
        getHeader: () => header,
        getBranchView: () => branch as ReturnType<OmpSessionManager["getBranchView"]>,
        getCwd: () => header.cwd,
        getSessionName: () => title,
        buildSessionContext: () =>
          ({
            messages,
            models: model ? { default: `${model.provider}/${model.modelId}` } : {},
            thinkingLevel,
          }) as ReturnType<OmpSessionManager["buildSessionContext"]>,
        getUsageStatistics: () =>
          branch.reduce(
            (total, entry) => {
              if (entry.type === "model_usage") {
                total.input += entry.usage.input;
                total.output += entry.usage.output;
                total.cacheRead += entry.usage.cacheRead;
                total.cacheWrite += entry.usage.cacheWrite;
              }
              return total;
            },
            { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          ),
        isOwnedElsewhere() {
          if (options?.readOnly)
            throw new Error("Read-only journal cannot request the write lease");
          if (lease !== undefined) return false;
          try {
            lease = openSync(lock, "wx");
            return false;
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
            return true;
          }
        },
        async close() {
          if (lease === undefined) return;
          closeSync(lease);
          lease = undefined;
          unlinkSync(lock);
        },
      };
      return manager as OmpSessionManager;
    },
  };
  const history = new TuiChatHistory({
    getSessionsDir: () => journalRoot,
    SessionManager: sessionManager,
  } as SdkModules);
  const modelConfig = makeSession({ workspacePath: project }).config;
  const engine = {
    async skills() {
      return [];
    },
    async releaseUnusedParent() {},
    ownsParentWriter: () => false,
    hasBackgroundWork: () => false,
    models: {
      config(selection?: {
        providerId: string;
        modelId: string;
        options?: { reasoningLevel?: string };
      }) {
        return !selection
          ? modelConfig
          : {
              ...modelConfig,
              provider: selection.providerId,
              model: selection.modelId,
              thought: selection.options?.reasoningLevel ?? "default",
              modelSelection: selection,
            };
      },
    },
  } as unknown as OmpEngine;
  const exchange = join(root, "exchange");
  let store = new ProductionStore("yellow", root, exchange);
  let actor = "writer";
  function makeService() {
    return new NativeZCodeAgentService(
      new SessionRuntime(),
      undefined,
      {
        actorKey: () => actor,
        resolveDirectory: async (path) => path,
        tuiHistory: history,
      },
      { store, engine },
    );
  }
  let service = makeService();
  return {
    project,
    otherProject,
    history,
    targetFor,
    openDiscussion(directory: string) {
      return new NativeZCodeAgentService(
        new SessionRuntime(),
        undefined,
        { actorKey: () => actor, discussionDirectory: () => directory },
        { store, engine },
      );
    },
    get discussionStorage() {
      return new NativeStorage(store, "discussion");
    },
    get service() {
      return service;
    },
    get storage() {
      return new NativeStorage(store, "chat");
    },
    setActor(value: string) {
      actor = value;
    },
    beforeRead(hook: () => Promise<void>) {
      beforeRead = hook;
    },
    async journal(id: string, entries: Entry[], cwd = project) {
      const file = join(journalRoot, `${id}.jsonl`);
      const header: Header = { type: "session", version: 3, id, cwd, timestamp };
      const lines = (records: readonly (Entry | Header)[]) =>
        records.map((entry) => JSON.stringify(entry) + "\n").join("");
      await writeFile(file, lines([header, ...entries]));
      return {
        file,
        append: (...more: Entry[]) => appendFile(file, lines(more)),
        replace: (...entries: Entry[]) => writeFile(file, lines([header, ...entries])),
      };
    },
    async acquireNativeWriter(file: string) {
      const manager = await sessionManager.open(file, undefined, undefined, {
        readOnly: false,
        throwIfMissing: true,
      });
      if (manager.isOwnedElsewhere()) throw new Error("Cannot acquire native writer");
      return manager;
    },
    reopen() {
      store.db.close();
      store = new ProductionStore("yellow", root, exchange);
      service = makeService();
    },
    async cleanup() {
      try {
        store.db.close();
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    },
  };
}

export function collect(service: NativeZCodeAgentService, target: JournalTarget) {
  const frames: ConversationTopicWireCandidate[] = [];
  const listener = service.onDynamicConversationFrame({
    workspacePath: target.workspacePath,
    workspaceIdentity: target.workspaceIdentity,
  })((frame) => frames.push(frame));
  return {
    listener,
    snapshots: () =>
      logicalFrames(frames).flatMap((frame) =>
        frame.payload.kind === "snapshot" ? [{ frame, snapshot: frame.payload.snapshot }] : [],
      ),
  };
}

export function sendText(
  target: JournalTarget,
  commandId: string,
  payload: Envelope["payload"],
): CommandParams {
  const { sessionId, ...workspace } = target;
  return {
    ...workspace,
    envelope: {
      workspace: { ...workspace, workspaceKey: workspace.workspaceIdentity },
      sessionId,
      commandId,
      clientId: "browser-1",
      type: "sendText",
      payload,
      issuedAt: Date.parse(timestamp),
    },
  };
}
