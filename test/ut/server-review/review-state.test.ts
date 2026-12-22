import { mkdir, mkdtemp, open, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "bun:test";
import { ProductionStore } from "../../../packages/server/src/aireq/production-store.js";
import { OmpReviews } from "../../../packages/server/src/production/omp-review-engine.js";
import {
  openNativeReviewJournal,
  type OmpReviewRequest,
} from "../../../packages/server/src/production/omp-review.js";
import type {
  Model,
  OmpRoleSettings,
  OmpSessionManager,
  SdkModules,
} from "../../../packages/server/src/production/omp-sdk.js";
import type { OmpTranscriptMessage } from "../../../packages/server/src/production/omp-transcript-tools.js";

type Header = { id: string; parentSession?: string };
type Assignment = { agentId: string; journal: { file: string; nativeId: string } };
type JournalOpen = SdkModules["SessionManager"]["open"];
const agentId = `review-${"a".repeat(64)}`;
const parentKey = JSON.stringify(["aireq", "document", null]);
const recordKey = `omp-file:${parentKey}`;
const bindingKey = `omp-review-parent:${parentKey}`;

let root: string;
let store: ProductionStore;
let sessions: string;

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "aireq-review-state-")));
  store = new ProductionStore("yellow", join(root, "db"), join(root, "exchange"));
  sessions = join(store.root, "omp-sessions", "aireq");
  await mkdir(sessions, { recursive: true });
});

afterEach(async () => {
  store?.db.close();
  await rm(root, { recursive: true, force: true });
});

function journalReader(onClose?: () => void): JournalOpen {
  const occupied = new Set<string>();
  return async (file) => {
    if (occupied.has(file)) throw new Error("Journal reader still holds this file");
    const handle = await open(file, "r");
    try {
      const [metadata = "", body = "[]"] = (await handle.readFile("utf8")).split("\n");
      const header = JSON.parse(metadata) as Header;
      occupied.add(file);
      const manager: Pick<
        OmpSessionManager,
        "getHeader" | "getSessionFile" | "buildSessionContext" | "close"
      > = {
        getHeader: () => header,
        getSessionFile: () => file,
        buildSessionContext: () => ({ messages: JSON.parse(body) as OmpTranscriptMessage[], models: {} }),
        close: async () => {
          await handle.close();
          occupied.delete(file);
          onClose?.();
        },
      };
      return manager as OmpSessionManager;
    } catch (error) {
      await handle.close();
      throw error;
    }
  };
}

function reviews(openJournal = journalReader()) {
  return new OmpReviews(
    { SessionManager: { open: openJournal } } as SdkModules,
    store,
    () => undefined,
  );
}

async function journal(name: string, nativeId: string, report: string) {
  const file = join(sessions, `${name}.jsonl`);
  const childFile = join(sessions, name, `${agentId}.jsonl`);
  const childHeader = { id: `${nativeId}-child`, parentSession: file };
  const messages: OmpTranscriptMessage[] = [
    { role: "user", content: "Review the document", timestamp: 1000 },
    { role: "assistant", content: report, model: "reviewer-v2", timestamp: 2000 },
  ];
  await mkdir(dirname(childFile), { recursive: true });
  await writeFile(file, `${JSON.stringify({ id: nativeId })}\n`);
  await writeFile(childFile, `${JSON.stringify(childHeader)}\n${JSON.stringify(messages)}\n`);
  return { assignment: { agentId, journal: { file, nativeId } }, childFile, childHeader, messages };
}

function assign(sessionId: string, turnId: string, assignment: Assignment) {
  store.set(`omp-review-journal:${JSON.stringify([sessionId, turnId])}`, assignment);
}

function reviewRequest(signal: AbortSignal): OmpReviewRequest {
  return {
    sessionId: "document",
    turnId: "new-turn",
    cwd: root,
    prompt: "Review",
    instructions: "Check the document",
    selection: { providerId: "fixture", modelId: "reviewer" },
    signal,
    onChild: () => {
      throw new Error("The review must not execute");
    },
  };
}

it("reopens independent historical reports after removing the live parent binding and reopening storage", async () => {
  const first = await journal("first", "native-one", "Previous report");
  const second = await journal("second", "native-two", "Another document's report");
  assign("document", "part:turn", first.assignment);
  assign("document:part", "turn", second.assignment);
  store.set(recordKey, first.assignment.journal.file);
  store.set(bindingKey, first.assignment.journal);
  reviews().unlinkParent(parentKey);
  store.db.close();
  store = new ProductionStore("yellow", join(root, "db"), join(root, "exchange"));

  const restored = reviews();
  await expect(restored.run(reviewRequest(new AbortController().signal))).rejects.toMatchObject({
    message: "OMP 评审会话不可恢复。",
    publicMessage: true,
  });
  await expect(restored.transcript("document", "turn", agentId)).resolves.toBeNull();
  await expect(restored.transcript("document", "part:turn", agentId)).resolves.toMatchObject({
    nativeId: "native-one-child",
    rows: expect.arrayContaining([
      expect.objectContaining({ kind: "assistantText", text: "Previous report" }),
    ]),
  });
  await expect(restored.transcript("document:part", "turn", agentId)).resolves.toMatchObject({
    nativeId: "native-two-child",
    rows: expect.arrayContaining([
      expect.objectContaining({ kind: "assistantText", text: "Another document's report" }),
    ]),
  });
});

it("does not expose an old report after the path is reused by a different native parent", async () => {
  const old = await journal("reused", "old", "Old report");
  assign("document", "old-turn", old.assignment);
  const reader = reviews();
  await expect(reader.transcript("document", "old-turn", agentId)).resolves.toMatchObject({
    nativeId: "old-child",
  });

  const replacement = await journal("reused", "new", "New report");
  assign("document", "new-turn", replacement.assignment);
  await expect(reader.transcript("document", "old-turn", agentId)).resolves.toBeNull();
  await expect(reader.transcript("document", "new-turn", agentId)).resolves.toMatchObject({
    nativeId: "new-child",
  });
});

it("restores a relocated parent reference that resolves to the registered file without rewriting it", async () => {
  const { assignment } = await journal("registered", "native-parent", "Report");
  const { file, nativeId } = assignment.journal;
  const alias = join(root, "old-project-location");
  await symlink(sessions, alias, process.platform === "win32" ? "junction" : "dir");
  store.set(recordKey, file);
  store.set(bindingKey, { file: join(alias, "registered.jsonl"), nativeId });
  const before = await readFile(file, "utf8");
  const stop = new AbortController();
  const reason = new Error("Cancelled after opening parent history");

  await expect(
    reviews(journalReader(() => stop.abort(reason))).run(reviewRequest(stop.signal)),
  ).rejects.toBe(reason);
  expect(await readFile(file, "utf8")).toBe(before);
});

it("rejects a registered file that looks managed but resolves outside the session directory", async () => {
  const external = join(root, "other-journals");
  await mkdir(external);
  await writeFile(join(external, "parent.jsonl"), '{"id":"same-id"}\n');
  const alias = join(sessions, "external");
  await symlink(external, alias, process.platform === "win32" ? "junction" : "dir");
  const file = join(alias, "parent.jsonl");
  store.set(recordKey, file);
  store.set(bindingKey, { file, nativeId: "same-id" });

  await expect(reviews().run(reviewRequest(new AbortController().signal))).rejects.toMatchObject({
    message: "OMP 评审会话不可恢复。",
    publicMessage: true,
  });
});

it("uses the original parent reference to verify the child header, not an equivalent filesystem alias", async () => {
  const { assignment, childFile, childHeader } = await journal("parent", "native", "Report");
  const alias = join(root, "workspace-alias");
  await symlink(sessions, alias, process.platform === "win32" ? "junction" : "dir");
  const parent = { ...assignment.journal, file: join(alias, "parent.jsonl") };
  const reader = journalReader();
  await expect(openNativeReviewJournal(reader, parent, agentId)).resolves.toBeNull();

  await writeFile(childFile, `${JSON.stringify({ ...childHeader, parentSession: parent.file })}\n`);
  const opened = await openNativeReviewJournal(reader, parent, agentId);
  try {
    expect(opened?.manager.getHeader()).toMatchObject({
      id: childHeader.id,
      parentSession: parent.file,
    });
  } finally {
    await opened?.manager.close();
  }
});

it("releases both journals when the transcript body cannot be read and allows recovery on retry", async () => {
  const { assignment, childFile, childHeader, messages } = await journal(
    "repairable",
    "native",
    "Recovered report",
  );
  assign("document", "turn", assignment);
  const corruptBody = `${JSON.stringify(childHeader)}\n{"broken":\n`;
  await writeFile(childFile, corruptBody);
  const reader = reviews();

  await expect(reader.transcript("document", "turn", agentId)).rejects.toBeInstanceOf(SyntaxError);
  await writeFile(childFile, `${JSON.stringify(childHeader)}\n${JSON.stringify(messages)}\n`);
  await expect(reader.transcript("document", "turn", agentId)).resolves.toMatchObject({
    nativeId: childHeader.id,
    rows: expect.arrayContaining([
      expect.objectContaining({ kind: "assistantText", text: "Recovered report" }),
    ]),
  });
});

it("does not report a configured or earlier model when the latest assistant model is invalid", async () => {
  const { assignment, childFile, childHeader, messages } = await journal(
    "model",
    "native",
    "First pass",
  );
  assign("document", "turn", assignment);
  const reader = reviews();
  await writeFile(
    childFile,
    `${JSON.stringify(childHeader)}\n${JSON.stringify([
      ...messages,
      { role: "assistant", model: "  final-model:2  ", content: "Final pass" },
      { role: "toolResult", model: "tool-only" },
    ])}\n`,
  );
  await expect(reader.transcript("document", "turn", agentId)).resolves.toMatchObject({
    actualModel: "final-model:2",
  });
  await writeFile(
    childFile,
    `${JSON.stringify(childHeader)}\n${JSON.stringify([
      ...messages,
      { role: "assistant", model: "invalid model ID", content: "Final pass" },
    ])}\n`,
  );
  await expect(reader.transcript("document", "turn", agentId)).resolves.toMatchObject({
    actualModel: undefined,
    rows: expect.arrayContaining([
      expect.objectContaining({ kind: "assistantText", text: "Final pass" }),
    ]),
  });
});

it("can recreate a parent journal after a failed binding write without treating it as an orphaned registration", async () => {
  const setup = (name: string, onClose?: () => void) => {
    const file = join(sessions, `${name}.jsonl`);
    const header = { id: name };
    const create: SdkModules["SessionManager"]["create"] = () => {
      const manager: Pick<
        OmpSessionManager,
        "getHeader" | "getSessionFile" | "ensureOnDisk" | "close"
      > = {
        getHeader: () => header,
        getSessionFile: () => file,
        ensureOnDisk: () => writeFile(file, `${JSON.stringify(header)}\n`),
        close: async () => {
          onClose?.();
        },
      };
      return manager as OmpSessionManager;
    };
    const sdk = { SessionManager: { create, open: journalReader() } } as SdkModules;
    return new OmpReviews(sdk, store, () => undefined);
  };

  store.db.exec(`CREATE TEMP TRIGGER reject_parent_binding BEFORE INSERT ON records
    WHEN instr(NEW.name, 'omp-review-parent:') = 1
    BEGIN SELECT RAISE(ABORT, 'binding write failed'); END;`);
  await expect(
    setup("first-attempt").run(reviewRequest(new AbortController().signal)),
  ).rejects.toThrow("binding write failed");
  store.db.exec("DROP TRIGGER reject_parent_binding");

  const stop = new AbortController();
  const reason = new Error("The retry finished preparing its parent");
  const retry = setup("new-parent", () => stop.abort(reason));
  await expect(retry.run(reviewRequest(stop.signal))).rejects.toBe(reason);
});

it("does not carry a review role or implicit chat default across model catalogue changes", () => {
  const slow: Model = { provider: "fixture", id: "slow", name: "Slow" };
  const fallback: Model = { provider: "fixture", id: "fallback", name: "Fallback" };
  const resolveModelOverride: SdkModules["resolveModelOverride"] = (
    [selector],
    registry,
    settings,
  ) => {
    const id = selector === "@slow" ? settings.getModelRole("slow") : selector;
    const model = registry.getAvailable().find((candidate) => candidate.id === id);
    return model
      ? { model, thinkingLevel: "default", explicitThinkingLevel: false }
      : { explicitThinkingLevel: false };
  };
  const settings = {
    getModelRole: (() => slow.id) as OmpRoleSettings["getModelRole"],
  } as OmpRoleSettings;
  const reader = new OmpReviews({ resolveModelOverride } as SdkModules, store, () => undefined);
  const preferred = {
    providerId: fallback.provider,
    modelId: fallback.id,
    options: { reasoningLevel: "high" },
  };
  const changed = {
    models: [fallback],
    preferred,
    chatDefault: { providerId: "fixture", modelId: "chat" },
  };

  expect(reader.selection(settings, { ...changed, models: [slow, fallback] })).toEqual({
    providerId: slow.provider,
    modelId: slow.id,
    options: { reasoningLevel: "default" },
  });
  expect(reader.selection(settings, changed)).toEqual(preferred);
  expect(() => reader.selection(settings, changed, slow.id)).toThrow(
    expect.objectContaining({
      code: "fault.omp.modelUnavailable",
      publicMessage: true,
    }),
  );
});
