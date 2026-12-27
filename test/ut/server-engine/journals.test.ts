import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "bun:test";
import { engineHarness, parentKey } from "./harness.js";

it("renames only the workbench journal without touching a free discussion with the same session ID", async () => {
  const { engine, cwd, journal, store } = await engineHarness();
  const file = await journal(join(store.root, "omp-sessions", "aireq", "bound.jsonl"), { id: "bound", cwd });
  const other = await journal(join(store.root, "omp-sessions", "discussion", "neighbor.jsonl"), { id: "neighbor", cwd });
  const key = parentKey("aireq", "same-id");
  store.set("omp-file:" + key, file);
  store.set("omp-file:" + parentKey("chat", "same-id"), "neighbor.jsonl");
  await engine.rename(key, "仅更改网页会话");
  expect(await readFile(file, "utf8")).toContain("仅更改网页会话");
  expect(await readFile(other, "utf8")).not.toContain("仅更改网页会话");
});
