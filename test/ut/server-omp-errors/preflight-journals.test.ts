import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "bun:test";
import { startServiceLogs } from "../../../packages/server/src/production/service-logs.js";
import { engineHarness, parentKey } from "../server-engine/harness.js";

function serviceLogs(root: string) {
  const stop = startServiceLogs(root);
  if (!stop) throw new Error("Could not open the isolated service log");
  return {
    stop,
    warnings: async () =>
      (await readFile(join(root, "logs", "warn_aireq.log"), "utf8"))
        .trimEnd()
        .split("\n")
        .filter(Boolean),
  };
}

it("reports an obstructed discussion storage directory without clearing a neighboring free-discussion journal or reserving the discussion indefinitely", async () => {
  const { cwd, engine, journal, makeTurn, root, store } = await engineHarness();
  const nativeRoot = join(store.root, "omp-sessions");
  const blocked = join(nativeRoot, "aireq");
  const chat = await journal(join(nativeRoot, "discussion", "same-session.jsonl"), {
    id: "discussion-native",
    cwd,
  });
  const chatKey = parentKey("chat", "shared-name");
  store.set("omp-file:" + chatKey, "same-session.jsonl");
  await writeFile(blocked, "an ordinary file obstructing directory creation");
  const logs = serviceLogs(root);
  try {
    await expect(engine.run(makeTurn("aireq", "shared-name"))).rejects.toMatchObject({
      code: expect.stringMatching(/^(EEXIST|ENOTDIR)$/),
    });
    expect(engine.transcriptJournal("aireq", "shared-name", "turn-1")).toBeUndefined();
    const release = engine.resetDiscussionJournal("shared-name");
    expect(release).toBeTypeOf("function");
    release?.();
    await engine.rename(chatKey, "Free discussion history is intact", true);
    expect(await readFile(chat, "utf8")).toContain("Free discussion history is intact");
    expect(await readFile(blocked, "utf8")).toBe("an ordinary file obstructing directory creation");
  } finally {
    logs.stop();
  }
  const warnings = await logs.warnings();
  expect(warnings).toEqual([
    expect.stringMatching(
      /operation: 'execute-turn'.*stage: 'open-journal'.*scope: 'aireq'.*sessionId: 'id-[a-f0-9]+'/,
    ),
  ]);
  expect(warnings[0]).not.toContain(blocked);
});
