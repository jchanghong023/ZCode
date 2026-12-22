import { readFile, rename } from "node:fs/promises";
import { dirname, join } from "node:path";
import { aireqMaterialPath } from "@zcode/services/aireq";
import { setServiceLogWriter } from "@zcode/services/logger";
import { expect, it } from "bun:test";
import { fileTransfer } from "../../../packages/server/src/aireq/handoff-sender.js";
import { ProductionStore } from "../../../packages/server/src/aireq/production-store.js";
import { AIReqService } from "../../../packages/server/src/aireq/service.js";
import {
  ADMIN,
  createHarness,
  IR,
  PROJECT,
  PROJECT_NAME,
  REQUIREMENTS_PATH,
} from "../server-workflow/harness.js";

it("两份交接正文因同一个目录故障未落地，恢复目录后同一批完整补投", async () => {
  const harness = await createHarness({ zone: "red" });
  const documents = dirname(dirname(join(harness.workspace, REQUIREMENTS_PATH)));
  const relocated = join(harness.root, "unavailable-docs");
  const bodies = [
    [IR, "# 第一份定版正文\n"],
    ["IR900101", "# 第二份定版正文\n"],
  ] as const;
  const landing: unknown[] = [];
  setServiceLogWriter((_level, _prefix, [, details]) => {
    if (
      details &&
      typeof details === "object" &&
      "operation" in details &&
      details.operation === "land"
    )
      landing.push(details);
  });
  try {
    const sender = new ProductionStore(
      "yellow",
      join(harness.root, "sender"),
      harness.store.exchange,
    );
    try {
      const sent = await fileTransfer(sender).publish({
        projects: [
          {
            projectId: PROJECT,
            projectName: PROJECT_NAME,
            requirements: bodies.map(([businessNo, requirementsMarkdown]) => ({
              source: {
                businessNo,
                domain: "900001",
                name: businessNo,
                description: "",
                creator: "",
                submitter: "",
                createDate: "",
              },
              requirementsMarkdown,
              irDocument: {
                version: 1,
                lastConfirmedVersion: 1,
                updatedAt: "2099-01-01T00:00:00.000Z",
              },
            })),
          },
        ],
      });
      expect(sent).toMatchObject({ status: "confirmed", sequence: 1, documentCount: 2 });
    } finally {
      sender.db.close();
    }
    const service = new AIReqService({
      publish: async () => {
        throw new Error("红区接收端不可发布");
      },
    });
    const refresh = () => service.call(ADMIN, "projects.refreshSnapshot", [{ projectId: PROJECT }]);
    await rename(documents, relocated);
    const failed = await refresh();
    expect(failed.view.requirements.map(({ id }) => id)).toEqual(bodies.map(([id]) => id));
    // 目录能显示已接纳的需求，不应将材料投递错误误判为正文已保存。
    for (const [id] of bodies) {
      await expect(
        readFile(join(harness.workspace, aireqMaterialPath(id, "requirements.md")), "utf8"),
      ).rejects.toMatchObject({ code: "ENOENT" });
    }
    await refresh();
    expect(landing).toEqual([
      expect.objectContaining({
        operation: "land",
        source: "manual",
        stage: "resolve-directory",
        error: expect.objectContaining({ code: "ENOENT" }),
      }),
    ]);

    await rename(relocated, documents);
    await refresh();
    for (const [id, content] of bodies) {
      await expect(
        readFile(join(harness.workspace, aireqMaterialPath(id, "requirements.md")), "utf8"),
      ).resolves.toBe(content);
    }
    expect(landing.at(-1)).toMatchObject({ operation: "land", stage: "landed", documentCount: 2 });
  } finally {
    setServiceLogWriter(undefined);
    await harness.cleanup();
  }
});
