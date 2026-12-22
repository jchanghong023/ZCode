import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { onTestFinished, expect, it } from "bun:test";
import { ProductionStore } from "../../../packages/server/src/aireq/production-store.js";
import { SessionRuntime, workspaceRefOf } from "../../../packages/server/src/native/runtime.js";
import { NativeZCodeAgentService } from "../../../packages/server/src/native/zcodeAgent.js";
import type { OmpEngine } from "../../../packages/server/src/production/omp.js";
import { NativeStorage } from "../../../packages/server/src/production/native-storage.js";
import { publishFile, publishedFileResponse } from "../../../packages/server/src/production/published-files.js";
import { makeSession, userRow } from "../server-native/helpers.js";

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "zcode-instance-"));
  const stores = new Set<ProductionStore>();
  onTestFinished(async () => {
    try {
      for (const store of stores) store.db.close();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
  function open(...args: ConstructorParameters<typeof ProductionStore>) {
    const store = new ProductionStore(...args);
    stores.add(store);
    return store;
  }
  function close(store: ProductionStore) {
    store.db.close();
    stores.delete(store);
  }
  return { root, open, close };
}

it("does not mix AIReq yellow and red records even with a shared exchange directory", async () => {
  const { root, open, close } = await fixture();
  const yellowRoot = join(root, "yellow");
  const exchange = join(root, "exchange");
  const yellow = open("yellow", yellowRoot, exchange);
  const red = open("red", join(root, "red"), exchange);
  yellow.set("only-yellow", "state");
  red.set("only-red", "state");
  expect(yellow.get("only-red")).toBeUndefined();
  expect(red.get("only-yellow")).toBeUndefined();
  close(yellow);
  expect(() => open("red", yellowRoot, exchange)).toThrow("须使用独立的数据目录");
});

it("restores the fixed discussion through the canonical directory when SQLite opened through a root alias", async () => {
  const { root, open } = await fixture();
  const data = join(root, "current");
  const alias = join(root, "root-alias");
  await mkdir(join(data, "discussion"), { recursive: true });
  await symlink(data, alias, "junction");
  const store = open("yellow", alias, join(root, "exchange"));
  const directory = await realpath(join(data, "discussion"));
  const oldDirectory = join(root, "retired", "discussion");
  const oldWorkspace = workspaceRefOf({ workspacePath: oldDirectory });
  const session = makeSession(oldWorkspace, {
    chatDirectory: oldDirectory,
    rows: [userRow(1, "迁移前的讨论")],
  });
  new NativeStorage(store, "discussion").saveSession(session);
  const agent = new NativeZCodeAgentService(new SessionRuntime(), undefined, {
    actorKey: () => "discussion:actor:client",
    discussionDirectory: () => directory,
  }, { engine: {} as OmpEngine, store });

  const [recent] = await agent.listRecentChatSessions();
  expect(recent?.sessions[0]).toMatchObject({
    sessionId: session.sessionId,
    workspacePath: directory,
    workspaceIdentity: oldWorkspace.workspaceIdentity,
  });
  await expect(agent.conversationRowsRangeV4({
    ...oldWorkspace, workspacePath: directory, sessionId: session.sessionId, limit: 5,
  })).resolves.toMatchObject({ rows: [{ text: "迁移前的讨论" }] });
  await expect(agent.conversationRowsRangeV4({
    ...oldWorkspace, sessionId: session.sessionId, limit: 5,
  })).rejects.toThrow("会话不存在或当前无法访问");
});

it("downloads each discussion’s immutable bytes only in the publishing AIReq instance", async () => {
  const { root, open } = await fixture();
  const yellow = open("yellow", join(root, "yellow"), join(root, "exchange"));
  const red = open("red", join(root, "red"), join(root, "exchange"));
  new NativeStorage(yellow, "discussion");
  new NativeStorage(red, "discussion");
  const name = "交付.txt";
  const source = join(root, name);
  await writeFile(source, "第一次交付");
  const deliverable = await publishFile(yellow, "shared", root, name);
  await writeFile(source, "另一区的交付");
  const other = await publishFile(red, "shared", root, name);
  expect(await (await publishedFileResponse(yellow, deliverable.id))?.text()).toBe("第一次交付");
  expect(await (await publishedFileResponse(red, other.id))?.text()).toBe("另一区的交付");
  expect(await publishedFileResponse(red, deliverable.id)).toBeUndefined();
  expect(await publishedFileResponse(yellow, other.id)).toBeUndefined();
});
