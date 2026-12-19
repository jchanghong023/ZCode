import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  openProduction,
  ProductionStore,
} from "../../../packages/server/src/aireq/production-store.js";
import { sessionRef } from "../../../packages/server/src/aireq/session-refs.js";
import { AIReqService } from "../../../packages/server/src/aireq/service.js";
import { seedAnonymousAllowlist } from "../../anonymous-allowlist.js";

const projectId = "project-retry";
const irId = "IR900004";
const identity = { employeeId: "e12345678", clientId: "retry-session-ut" };

it("retrySession 对未绑定的独占预留会话明确拒绝", async () => {
  const root = await mkdtemp(join(tmpdir(), "aireq-retry-session-"));
  // 本用例独占的会话：工程夹具直接落库，不依赖共享 ST 目录中可能被别轮绑定的 IR。
  const session = sessionRef(projectId, irId, "solution");
  const requirement = {
    id: irId,
    projectId,
    releaseId: "",
    title: "",
    originalText: "",
    sourceDescription: "",
    submittedBy: "",
    createdAt: "",
    revision: 1,
    srIds: [],
    sessions: [session],
    documentPath: `docs/areq/${irId}/requirements.md`,
    documentHistory: [],
    documentReviews: [],
  };
  const data = join(root, "red");
  // 普通工号先通过准入，才能验证未绑定会话被拒绝。
  seedAnonymousAllowlist(data);
  const bootstrap = new ProductionStore("red", data, join(root, "exchange"));
  try {
    bootstrap.set("workflow", {
      revision: 1,
      projects: [],
      projectRoleMembers: [],
      requirements: [requirement],
    });
    bootstrap.set("received-catalogue", {
      sequence: 1,
      digest: "0".repeat(64),
      projects: [
        {
          id: projectId,
          name: "项目",
          requirements: [
            {
              source: {
                businessNo: irId,
                name: "",
                description: "",
                creator: "",
                submitter: "",
                createDate: "",
                domain: "1",
              },
            },
          ],
        },
      ],
    });
  } finally {
    bootstrap.db.close();
  }

  const store = openProduction("red", data, join(root, "exchange"));
  try {
    const service = new AIReqService({
      publish: async () => ({
        status: "completed" as const,
        projectCount: 0,
        count: 0,
        documentCount: 0,
      }),
    });
    await expect(
      service.call(identity, "retrySession", [{ projectId, irId }, session.sessionId]),
    ).rejects.toThrow("会话不存在或当前无法访问，请返回需求重新打开。");
  } finally {
    store.db.close();
    await rm(root, { recursive: true, force: true });
  }
});
