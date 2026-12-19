import {
  appendFile,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  readdir,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { onTestFinished } from "vitest";
import { ProductionStore } from "../../../packages/server/src/aireq/production-store.js";
import { OmpEngine } from "../../../packages/server/src/production/omp.js";
import type {
  OmpSessionManager,
  SdkModules,
} from "../../../packages/server/src/production/omp-sdk.js";
import type { OmpTurn } from "../../../packages/server/src/production/omp-turn.js";
import type { OmpTuiMessage } from "../../../packages/server/src/production/tui-chat-history.js";

export const parentKey = (scope: OmpTurn["scope"], sessionId: string) =>
  JSON.stringify([scope, sessionId, null]);

type Header = NonNullable<ReturnType<OmpSessionManager["getHeader"]>> & { type: "session" };
type Entry =
  | { type: "message"; id: string; message: OmpTuiMessage }
  | {
      type: "title_change";
      id: string;
      parentId: string | null;
      title: string;
      attribution: "user";
    }
  | { type: "session_init"; id: string; parentToolCallId: string };

async function readJournal(file: string) {
  const [first, ...rest] = (await readFile(file, "utf8")).trimEnd().split("\n");
  if (!first) throw new Error("Missing fixture journal header");
  return {
    header: JSON.parse(first) as Header,
    entries: rest.map((entry) => JSON.parse(entry) as Entry),
  };
}

export async function engineHarness() {
  const temp = await mkdtemp(join(tmpdir(), "aireq-omp-engine-"));
  let database: ProductionStore | undefined;
  onTestFinished(async () => {
    try {
      database?.db.close();
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  });
  const root = await realpath(temp);
  const sessions = join(root, "tui");
  const cwd = join(root, "project");
  await Promise.all([mkdir(cwd), mkdir(sessions)]);
  const store = new ProductionStore("yellow", join(root, "data"), join(root, "exchange"));
  database = store;
  const leases = new Set<string>();

  async function journal(file: string, header: Omit<Header, "type">, entries: Entry[] = []) {
    await mkdir(dirname(file), { recursive: true });
    await writeFile(
      file,
      [{ type: "session", ...header }, ...entries]
        .map((record) => JSON.stringify(record))
        .join("\n") + "\n",
    );
    return file;
  }

  const open: SdkModules["SessionManager"]["open"] = async (file, _dir, _storage, options) => {
    const { header, entries } = await readJournal(file);
    const title = () => entries.findLast((entry) => entry.type === "title_change")?.title;
    const leaf = () => entries.at(-1);
    let leased = false;
    const busy = () => {
      if (leased) return false;
      if (leases.has(file)) return true;
      leases.add(file);
      leased = true;
      return false;
    };
    const assertWritable = () => {
      if (options?.readOnly || busy()) throw new Error("Journal is not writable");
    };
    const manager = {
      getHeader: () => header,
      getSessionId: () => header.id,
      getCwd: () => header.cwd ?? "",
      getSessionFile: () => file,
      getSessionName: title,
      getEntries: () => entries,
      getBranchView: () => entries,
      getLeafId: () => leaf()?.id ?? null,
      getLeafEntry: () => leaf(),
      getUsageStatistics: () => ({ input: 4, output: 2 }),
      buildSessionContext: () => ({
        messages: entries.flatMap((entry) => (entry.type === "message" ? [entry.message] : [])),
        models: {},
      }),
      isOwnedElsewhere: busy,
      async setSessionName(name: string, attribution: "user") {
        assertWritable();
        const entry: Entry = {
          type: "title_change",
          id: `title-${entries.length}`,
          parentId: leaf()?.id ?? null,
          title: name,
          attribution,
        };
        await appendFile(file, JSON.stringify(entry) + "\n");
        entries.push(entry);
      },
      flush: async () => {},
      async dropSession(target: string) {
        assertWritable();
        if (target !== file) throw new Error("Writer cannot remove another journal");
        await rm(file);
      },
      async close() {
        if (leased) leases.delete(file);
        leased = false;
      },
    };
    return manager as unknown as OmpSessionManager;
  };

  const listAll: SdkModules["SessionManager"]["listAll"] = async () => {
    const files = (await readdir(sessions)).filter((name) => name.endsWith(".jsonl"));
    return Promise.all(
      files.map(async (name) => {
        const path = join(sessions, name);
        const [{ header, entries }, info] = await Promise.all([readJournal(path), stat(path)]);
        const first = entries.find(
          (entry) => entry.type === "message" && entry.message.role === "user",
        );
        return {
          id: header.id,
          path,
          cwd: header.cwd ?? "",
          created: info.birthtime,
          modified: info.mtime,
          title: entries.findLast((entry) => entry.type === "title_change")?.title,
          firstMessage:
            first?.type === "message" && typeof first.message.content === "string"
              ? first.message.content
              : "(no messages)",
        };
      }),
    );
  };

  // The only SDK double is the boundary: local journal operations, configuration failure, no Agent.
  const settingsFailure = new Error("fixture settings could not be read");
  const sdk = {
    SessionManager: {
      open,
      listAll,
      inMemory: () => ({ getSessionId: () => "settings-probe" }),
    },
    getSessionsDir: () => sessions,
    ModelsConfigFile: { getMtimeMs: () => null, invalidate: () => {} },
    loadSessionSettings: async () => {
      throw settingsFailure;
    },
    createAgentSession: async () => {
      throw new Error("Agent construction is forbidden in this suite");
    },
  } as unknown as SdkModules;

  const engine = new OmpEngine(sdk, store);
  const makeTurn = (
    scope: OmpTurn["scope"],
    sessionId: string,
    args: Partial<OmpTurn> = {},
  ): OmpTurn => ({
    cwd,
    key: parentKey(scope, sessionId),
    scope,
    signal: new AbortController().signal,
    prompt: "本轮输入",
    transcriptParent: { sessionId, turnId: "turn-1" },
    ...args,
  });
  return { root, cwd, sessions, store, sdk, open, engine, journal, makeTurn, settingsFailure };
}
