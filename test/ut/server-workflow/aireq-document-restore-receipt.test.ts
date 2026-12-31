import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  AIREQ_ROLE_ADMINISTRATOR,
  aireqMaterialPath,
  type AIReqRestoreDocumentInput,
} from "@zcode/services/aireq";
import { expect, it } from "bun:test";
import {
  openProduction,
  ProductionStore,
} from "../../../packages/server/src/aireq/production-store.js";
import { AIReqService } from "../../../packages/server/src/aireq/service.js";
import { sessionRef } from "../../../packages/server/src/aireq/session-refs.js";
import { createTransferPackage, transferPackageFilename } from "../../../packages/server/src/aireq/file-exchange.js";
import { readCatalogue } from "../../../packages/server/src/aireq/workflow.js";
import type { WorkflowState } from "../../../packages/server/src/aireq/workflow-state.js";

const projectId = "project-restore";
const irId = "IR900005";
const path = aireqMaterialPath(irId, "sr-dependencies.json");
const baselineId = crypto.randomUUID();
const confirmed = "[]\n";
const stopped = '["draft"]\n';
const identity = { employeeId: AIREQ_ROLE_ADMINISTRATOR, clientId: "restore-receipt-ut" };
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

it("恢复文件成功但回执提交失败后，同编号重试能完成且不覆盖第三方修改", async () => {
  const root = await mkdtemp(join(tmpdir(), "aireq-restore-receipt-"));
  const workspace = await realpath(root);
  const data = join(root, "red");
  const exchange = join(root, "exchange");
  const file = join(workspace, path);
  try {
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, stopped);
    const session = sessionRef(projectId, irId, "solution");
    const seed = new ProductionStore("red", data, exchange);
    try {
      seed.set("repositories", [[projectId, { revision: 1, storageDirectory: workspace }]]);
      seed.set("workflow", {
        revision: 1,
        projects: [],
        projectRoleMembers: [],
        requirements: [
          {
            id: irId,
            projectId,
            title: "需求",
            releaseId: "",
            originalText: "",
            sourceDescription: "",
            submittedBy: "",
            createdAt: "",
            revision: 1,
            srIds: [],
            documentPath: aireqMaterialPath(irId, "requirements.md"),
            sessions: [session],
            documentReviews: [],
            documentHistory: [
              {
                number: 1,
                confirmation: {
                  employeeId: identity.employeeId,
                  confirmedAt: "2099-01-01T00:00:00Z",
                },
                materials: [
                  {
                    projectId,
                    irId,
                    path,
                    kind: "solution",
                    valid: true,
                    content: confirmed,
                    sha256: sha256(confirmed),
                    size: Buffer.byteLength(confirmed),
                  },
                ],
                srs: [],
              },
            ],
            documentRestore: {
              baselineId,
              directory: workspace,
              directoryRevision: 1,
              sessionId: session.sessionId,
              capturedAt: "2099-01-02T00:00:00Z",
              files: [{ path, sha256: sha256(stopped), size: Buffer.byteLength(stopped) }],
            },
          },
        ],
      } satisfies WorkflowState);
      const packet = createTransferPackage({
        projects: [{
          projectId, projectName: "项目",
          requirements: [{
            source: { businessNo: irId, name: "需求", description: "", domain: "1",
              creator: "", submitter: "", createDate: "" },
            requirementsMarkdown: "# 正式需求正文\n",
            irDocument: { version: 1, lastConfirmedVersion: 1, updatedAt: "2099-01-01T00:00:00Z" },
          }],
        }],
      }, 1, "manual");
      await writeFile(join(exchange, transferPackageFilename(packet)), JSON.stringify(packet));
    } finally {
      seed.db.close();
    }
    const store = openProduction("red", data, exchange);
    try {
      await readCatalogue(true);
      const service = new AIReqService({
        publish: async () => ({
          status: "confirmed",
          sequence: 1,
          projectCount: 0,
          count: 0,
          documentCount: 0,
        }),
      });
      const input: AIReqRestoreDocumentInput = {
        baselineId,
        projectId,
        irId,
        path,
        version: 1,
        expected: sha256(stopped),
        operationId: "restore-after-interruption",
      };
      const restore = (value = input) => service.call(identity, "documents.restore", [value]);
      // 模拟文件已成功替换，但数据库在回执写入时无法提交。
      store.db.exec(`CREATE TEMP TRIGGER fail_receipt BEFORE INSERT ON records
        WHEN NEW.name LIKE 'document-restore-receipt:%' BEGIN SELECT RAISE(ABORT, 'interrupted'); END`);
      await expect(restore()).rejects.toThrow("interrupted");
      expect(await readFile(file, "utf8")).toBe(confirmed);
      store.db.exec("DROP TRIGGER fail_receipt");

      await writeFile(file, '["newer"]\n');
      await expect(restore()).rejects.toThrow("目标在核对期间已被修改");
      expect(await readFile(file, "utf8")).toBe('["newer"]\n');

      await writeFile(file, confirmed);
      await expect(restore()).resolves.toBeNull();
      await expect(restore()).resolves.toBeNull();
      await expect(restore({ ...input, version: 2 })).rejects.toThrow("操作编号不能复用于不同输入");
      await expect(restore({ ...input, baselineId: crypto.randomUUID() })).rejects.toThrow("操作编号不能复用于不同输入");
      await expect(restore({ ...input, operationId: "fresh-restore" })).rejects.toThrow(
        "没有本轮写入基线",
      );
    } finally {
      store.db.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
