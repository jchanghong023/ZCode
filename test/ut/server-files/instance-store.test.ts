import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { ProductionStore } from "../../../packages/server/src/aireq/production-store.js";
import { openPersonalStore } from "../../../packages/server/src/production/instance-store.js";
import { NativeStorage } from "../../../packages/server/src/production/native-storage.js";
import { publishFile, publishedFileResponse } from "../../../packages/server/src/production/published-files.js";

async function isolatedRoot(onTestFinished: (cleanup: () => Promise<void>) => void) {
  const root = await mkdtemp(join(tmpdir(), "zcode-instance-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  return root;
}

it("opens and exclusively reopens a personal root without initializing AIReq data", async ({ onTestFinished }) => {
  const root = await isolatedRoot(onTestFinished);
  const store = openPersonalStore(root);
  try {
    expect((await readdir(root)).filter((name) => !name.endsWith("-journal"))).toEqual(["omp-chat.sqlite"]);
    expect(store.get("zone")).toBeUndefined();
    expect(store.db.query("SELECT name FROM sqlite_master WHERE type='table'").all()).toEqual([{ name: "records" }]);
    store.set("session", "personal");
    expect(() => openPersonalStore(root)).toThrow("数据目录正在被占用");
  } finally {
    store.db.close();
  }
  const reopened = openPersonalStore(root);
  onTestFinished(() => reopened.db.close());
  expect(reopened.get("session")).toBe("personal");
}, 8_000);

it("does not mix AIReq yellow and red records even with a shared exchange directory", async ({ onTestFinished }) => {
  const root = await isolatedRoot(onTestFinished);
  const yellowRoot = join(root, "yellow");
  const exchange = join(root, "exchange");
  const yellow = new ProductionStore("yellow", yellowRoot, exchange);
  const red = new ProductionStore("red", join(root, "red"), exchange);
  onTestFinished(() => red.db.close());
  try {
    yellow.set("only-yellow", "state");
    red.set("only-red", "state");
    expect(yellow.get("only-red")).toBeUndefined();
    expect(red.get("only-yellow")).toBeUndefined();
  } finally {
    yellow.db.close();
  }
  expect(() => new ProductionStore("red", yellowRoot, exchange)).toThrow("须使用独立的数据目录");
});

it("downloads immutable bytes only in their instance until the owning session deletion commits", async ({ onTestFinished }) => {
  const root = await isolatedRoot(onTestFinished);
  const team = new ProductionStore("yellow", join(root, "team"), join(root, "exchange"));
  const personal = openPersonalStore(join(root, "personal"));
  onTestFinished(() => { personal.db.close(); team.db.close(); });
  new NativeStorage(team, "discussion");
  const chat = new NativeStorage(personal, "chat");
  const name = "交付.txt";
  const source = join(root, name);
  await writeFile(source, "第一次交付");
  const deliverable = await publishFile(team, "shared", root, name);
  await writeFile(source, "另一个会话的交付");
  const personalFile = await publishFile(personal, "shared", root, name);
  const other = await publishFile(personal, "other", root, name);

  const read = async (id: string) => (await publishedFileResponse(personal, id))?.text();
  expect(await (await publishedFileResponse(team, deliverable.id))?.text()).toBe("第一次交付");
  expect(await publishedFileResponse(personal, deliverable.id)).toBeUndefined();
  expect(() =>
    chat.transaction(() => {
      chat.deleteSession("shared", [], []);
      throw new Error("取消删除");
    }),
  ).toThrow("取消删除");
  expect(await read(personalFile.id)).toBe("另一个会话的交付");

  chat.transaction(() => chat.deleteSession("shared", [], []));
  expect(await read(personalFile.id)).toBeUndefined();
  expect(await read(other.id)).toBe("另一个会话的交付");
  expect(await (await publishedFileResponse(team, deliverable.id))?.text()).toBe("第一次交付");
});
