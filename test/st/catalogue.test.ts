import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { decodeHTMLStrict } from "entities";
import { describe, expect, it } from "bun:test";
import {
  AIREQ_REQUIREMENT_COMMENT_MAX_LENGTH,
  AIREQ_ROLE_ADMINISTRATOR,
  aireqMaterialPath,
  documentCommentParts,
  type AIReqDocumentCommentPart,
  type AIReqProposalTablePreferences,
  type AIReqRequirementGroup,
  type AIReqWorkflowView,
} from "@zcode/services/aireq";
import { stPreferenceAccounts } from "../anonymous-allowlist.js";
import { setFreshTestProjectRepository, takeRequirement } from "./business.js";
import { connectRedST, connectST, unique } from "./client.js";
import { config, requireConfig } from "./config.js";
import { completeBusinessMaterial } from "./proposal-flow.js";
import { confirmedRequirementBodies } from "./zone-transfer.js";

const invalidArguments = "操作参数无效，请检查输入并重试。";

function countRequirements(requirements: readonly AIReqRequirementGroup[]) {
  return {
    requirementCount: requirements.length,
    completedRequirementCount: requirements.filter(({ process }) => process === "完成").length,
    confirmedRequirementCount: requirements.filter(
      ({ documentVersion, documentHistory }) =>
        Boolean(documentVersion?.confirmation) ||
        documentHistory.some((snapshot) => Boolean(snapshot.confirmation)),
    ).length,
  };
}

function currentDocuments({ requirements, materials }: AIReqWorkflowView, projectId: string) {
  const paths = new Map(requirements.map((row) => [row.id, row.documentPath]));
  const documents = new Map<string, string>();
  for (const file of materials) {
    if (
      file.kind !== "ir" ||
      file.srId ||
      file.projectId !== projectId ||
      paths.get(file.irId) !== file.path
    )
      continue;
    if (!file.valid || typeof file.content !== "string")
      throw new Error("全量同步范围内每份现有需求文档均可读取");
    documents.set(file.irId, file.content);
  }
  return documents;
}

function confirmedDocuments(view: AIReqWorkflowView, projectId: string) {
  const bodies = confirmedRequirementBodies(view, projectId);
  const documents = new Map<string, string>();
  for (const requirement of view.requirements) {
    if (requirement.projectId !== projectId) continue;
    const current = requirement.documentVersion;
    if (!current?.confirmation && !requirement.documentHistory.length) continue;
    const body = bodies.get(requirement.id);
    if (!body) throw new Error("全量同步范围内每份已定版需求文档均可读取");
    documents.set(requirement.id, body.content);
  }
  return documents;
}

function requirementBusinessFields(requirements: readonly AIReqRequirementGroup[]) {
  return new Map(
    requirements.map(({ id, title, releaseId, originalText }) => [
      id,
      { title, releaseId, originalText },
    ]),
  );
}

describe("ST public AIReq catalogue", () => {
  it(
    "reads cloud requirement details and derives PI and project totals independently",
    async () => {
      const c = await connectST();
      try {
        const directory = await c.read();
        const release = requireConfig(
          directory.view.releases.find(({ requirementCount }) => requirementCount > 0),
          "包含 IR 的云龙 PI",
        );
        const { projectId } = release;
        const { view } = await c.read({ projectId });
        const requirement = requireConfig(
          view.requirements.find(
            (row) => row.projectId === projectId && row.releaseId === release.id,
          ),
          "可读取详情的云龙 IR",
        );
        // 只读详情不需要挑选原生会话，从同一页的项目投影取得业务键。
        const irId = requirement.id;
        const selection = { projectId, irId };
        const details = await c.call("readRequirementDetails", [selection]);
        expect(details).toEqual({
          description: expect.any(String),
          fields: expect.any(Array),
          operationHistory: expect.any(Array),
        });
        for (const field of details.fields) {
          expect(field).toEqual({ name: expect.stringMatching(/\S/), value: expect.any(String) });
        }
        const fields = new Map(details.fields.map(({ name, value }) => [name, value]));
        expect(fields.size).toBe(details.fields.length);
        expect(fields.has("comments")).toBe(false);
        expect(fields.get("businessNo")).toBe(irId);
        const detailText = (name: string) => {
          const value = fields.get(name)?.trim();
          return value === "null" ? "" : (value ?? "");
        };
        // 云龙标题缺失时服务端不伪造业务号，列表标题就是裁剪后的 name。
        expect(requirement.title).toBe(detailText("name"));
        expect(requirement.releaseId).toBe(detailText("pi"));
        expect(requirement.process ?? "").toBe(detailText("process"));
        // 与服务端同口径派生：先剥标签，再完整解码 HTML 实体（含数字实体），
        // 最后把不换行空格替换为普通空格；空描述回退到标题而不是业务号。
        const displayText = decodeHTMLStrict(
          details.description
            .replace(/<br\s*\/?\s*>|<\/(?:p|div|li)>/gi, "\n")
            .replace(/<\/?[a-z][^>]*>/gi, ""),
        )
          .replaceAll("\u00a0", " ")
          .trim();
        expect(requirement.originalText).toBe(displayText || detailText("name"));
        await expect(
          c.call("readRequirementDetails", [{ projectId: unique("missing-project"), irId }]),
        ).rejects.toThrow();

        expect(view.requirements.every((row) => row.projectId === projectId)).toBe(true);
        expect(view.projectRequirementCounts?.[projectId]).toEqual(
          countRequirements(view.requirements),
        );
        const byPI = new Map<string, AIReqRequirementGroup[]>();
        for (const row of view.requirements) {
          // 未分配 PI 的需求只计入项目总数，不能形成无 ID 的 Release。
          if (!row.releaseId) continue;
          const rows = byPI.get(row.releaseId) ?? [];
          rows.push(row);
          byPI.set(row.releaseId, rows);
        }
        const releases = view.releases.filter((release) => release.projectId === projectId);
        expect(releases.map(({ id }) => id).sort()).toEqual([...byPI.keys()].sort());
        for (const release of releases) {
          expect(release).toEqual({
            id: release.id,
            projectId,
            title: expect.stringMatching(/\S/),
            createdAt: expect.any(String),
            ...countRequirements(byPI.get(release.id)!),
          });
        }
        const piName = detailText("piName");
        if (piName) {
          expect(releases.find(({ id }) => id === release.id)?.title).toBe(piName);
        }
      } finally {
        await c.close();
      }
    },
    config.timeoutMs,
  );

  it(
    "adds and deletes only its own comment on a dedicated IR",
    async () => {
      const c = await connectST();
      try {
        const { selection } = await takeRequirement(c);
        const list = () => c.call("requirementComments.list", [selection]);
        const before = await list();
        for (const comment of before) {
          expect(comment).toEqual({
            id: comment.id === null ? null : expect.stringMatching(/\S/),
            body: expect.any(String),
            ...(comment.author === undefined ? {} : { author: expect.any(String) }),
            ...(comment.createdAt === undefined ? {} : { createdAt: expect.any(String) }),
          });
        }
        await expect(
          c.call("requirementComments.list", [
            { ...selection, projectId: unique("missing-project") },
          ]),
        ).rejects.toThrow();
        for (const invalid of [
          " \n\t",
          "测".repeat(AIREQ_REQUIREMENT_COMMENT_MAX_LENGTH + 1),
          "评审\0意见",
        ]) {
          await expect(c.call("requirementComments.add", [selection, invalid])).rejects.toThrow(
            invalidArguments,
          );
        }
        expect(await list()).toEqual(before);

        const body = `专用 IR 的系统测试评论 ${unique("comment")}\n第二行：检查原样回读。`;
        expect(before.some((comment) => comment.body === body)).toBe(false);
        let ownId: string | undefined;
        const existingIds = new Set(before.map(({ id }) => id));
        try {
          const added = await c.call("requirementComments.add", [selection, body]);
          const after = await list();
          const own = after.filter((comment) => comment.body === body);
          if (own.length === 1 && own[0]?.id && !existingIds.has(own[0].id)) ownId = own[0].id;
          expect(ownId).toEqual(expect.stringMatching(/\S/));
          expect(added).toMatchObject({ id: ownId, body });
          // 不假定新增评论排在头还是尾，既有评论的顺序与正文必须保留。
          expect(after.filter((comment) => comment.body !== body)).toEqual(before);
        } finally {
          // 新增可能已成功但回执/断言失败；只按本轮唯一完整正文识别且不碰预存 ID。
          if (!ownId) {
            const own = (await list()).filter((comment) => comment.body === body);
            if (own.length > 0) {
              expect(own).toHaveLength(1);
              const id = own[0]?.id;
              ownId = requireConfig(
                id && !existingIds.has(id) ? id : undefined,
                "可安全清理的本轮评论 ID",
              );
            }
          }
          if (ownId)
            expect(await c.call("requirementComments.delete", [selection, ownId])).toBeNull();
          expect(await list()).toEqual(before);
        }
      } finally {
        await c.close();
      }
    },
    config.timeoutMs,
  );

  it(
    "adds finalized document parts from the confirmed snapshot and rejects forged versions",
    async () => {
      const c = await connectST(AIREQ_ROLE_ADMINISTRATOR);
      try {
        const target = await takeRequirement(c, { configuredProject: true });
        // 写项目配置前必须在本连接重读目录：takeRequirement 可能刚配置好专用项目目录，
        // 服务端只接受当前页面已加载的项目，CAS 基线也必须取重读后的 revision。
        const project = requireConfig(
          (await c.read({ projectId: target.projectId })).view.projects.find(
            ({ id }) => id === target.projectId,
          ),
          "可配置隔离工作目录的专用云龙项目",
        );
        const workDirectory = join(config.workDirectoryRoot, unique("st-document-comment"));
        await setFreshTestProjectRepository(c, target.projectId, {
          repositoryUrl: config.repositoryUrl,
          defaultBranch: config.branch,
          workDirectory,
          expectedRevision: project.revision,
          operationId: unique("st-document-comment-repository"),
        });
        const content = `# 定版分条验收\n\n${"甲".repeat(6_000)}\n\n${"乙".repeat(6_000)}\n`;
        const file = join(workDirectory, aireqMaterialPath(target.irId, "requirements.md"));
        await mkdir(dirname(file), { recursive: true });
        await writeFile(file, content, "utf8");

        const list = () => c.call("requirementComments.list", [target.selection]);
        const before = await list();
        const batchId = unique("st-document-batch");
        const part = (version: number, index: number): AIReqDocumentCommentPart => ({
          version,
          batchId,
          part: index,
        });
        // 草稿尚无定版快照，服务端只从定版快照生成正文，不信任客户端给出的正文。
        await expect(
          c.call("requirementComments.addDocumentPart", [target.selection, part(1, 1)]),
        ).rejects.toThrow();
        expect(await list()).toEqual(before);

        const validation = await c.call("validateDocumentVersion", [target.selection]);
        expect(validation).toMatchObject({ scope: "requirements", version: 1, issues: [] });
        const confirmed = await c.command(
          { type: "confirmDocumentVersion", ...target.selection, snapshot: validation.snapshot },
          target.selection,
        );
        expect(confirmed.receipt.status).toBe("completed");
        await expect(
          c.call("requirementComments.addDocumentPart", [target.selection, part(2, 1)]),
        ).rejects.toThrow();
        await expect(
          c.call("requirementComments.addDocumentPart", [target.selection, part(1, 3)]),
        ).rejects.toThrow();

        const ids: string[] = [];
        try {
          for (const index of [1, 2]) {
            const added = await c.call("requirementComments.addDocumentPart", [
              target.selection,
              part(1, index),
            ]);
            expect<string | undefined>(added.body).toBe(
              documentCommentParts(target.irId, 1, content, batchId)[index - 1],
            );
            if (added.id) ids.push(added.id);
          }
          const after = await list();
          expect(after.filter((comment) => !comment.body.includes(batchId))).toEqual(before);
        } finally {
          for (const id of ids) await c.call("requirementComments.delete", [target.selection, id]);
        }
        expect(await list()).toEqual(before);
      } finally {
        await c.close();
      }
    },
    config.timeoutMs,
  );

  it(
    "initializes table preferences once and reads them across clients by employee only",
    async () => {
      // 没有公开删除配置操作；同一服务连续运行两轮时必须使用不同的预置白名单账号。
      const round = process.env.ST_PREFERENCES_FIXTURE_ROUND ?? "1";
      const [employeeId, otherEmployeeId] = requireConfig(
        round === "1"
          ? stPreferenceAccounts[0]
          : round === "2"
            ? stPreferenceAccounts[1]
            : undefined,
        "ST_PREFERENCES_FIXTURE_ROUND（1 或 2）",
      );
      const clientId = unique("preferences");
      const owner = await connectST(employeeId, clientId);
      let sameEmployee: Awaited<ReturnType<typeof connectST>> | undefined;
      let otherEmployee: Awaited<ReturnType<typeof connectST>> | undefined;
      try {
        sameEmployee = await connectST(employeeId);
        otherEmployee = await connectST(otherEmployeeId, clientId);
        requireConfig(
          (await owner.call("proposalTable.readPreferences", [])) === null &&
            (await otherEmployee.call("proposalTable.readPreferences", [])) === null
            ? true
            : undefined,
          "两名尚无列配置的专用测试工号",
        );
        const initial: AIReqProposalTablePreferences = {
          autoFit: true,
          columns: ["title", "id"],
          sort: { column: "date", direction: "descending" },
        };
        const update: AIReqProposalTablePreferences = {
          autoFit: false,
          columns: ["requester", "owner", "release"],
          sort: { column: "release", direction: "ascending" },
        };
        expect(await owner.call("proposalTable.savePreferences", [initial, true])).toEqual(initial);
        expect(await sameEmployee.call("proposalTable.readPreferences", [])).toEqual(initial);
        expect(await owner.call("proposalTable.savePreferences", [update, true])).toEqual(initial);
        for (const invalid of [
          { ...initial, columns: [] },
          { ...initial, columns: ["title", "title"] },
          { ...initial, columns: ["unknown"] },
          { ...initial, sort: { column: "owner", direction: "descending" } },
          { ...initial, sort: { column: "date", direction: "ascending" } },
        ]) {
          await expect(
            owner.call("proposalTable.savePreferences", [invalid, false] as never),
          ).rejects.toThrow(invalidArguments);
        }
        expect(await owner.call("proposalTable.readPreferences", [])).toEqual(initial);
        expect(await owner.call("proposalTable.savePreferences", [update, false])).toEqual(update);
        expect(await sameEmployee.call("proposalTable.readPreferences", [])).toEqual(update);
        expect(await otherEmployee.call("proposalTable.readPreferences", [])).toBeNull();
        expect(await otherEmployee.call("proposalTable.savePreferences", [initial, true])).toEqual(
          initial,
        );
        expect(await otherEmployee.call("proposalTable.readPreferences", [])).toEqual(initial);
        expect(await owner.call("proposalTable.readPreferences", [])).toEqual(update);
      } finally {
        await Promise.all([owner.close(), sameEmployee?.close(), otherEmployee?.close()]);
      }
    },
    config.timeoutMs,
  );

  it(
    "hands off all projects, unassigned IRs and confirmed requirements snapshots after a same-page reconnect",
    async () => {
      // 操作不能限定项目；连拒绝探测也只允许在整套云龙目录和红区接收端均隔离时发送。
      requireConfig(
        config.isolatedRedZoneSync ? true : undefined,
        "ST_ISOLATED_RED_ZONE_SYNC=1（整个云龙目录和红区接收端均为隔离测试环境）",
      );
      const clientId = unique("red-zone");
      const pageId = crypto.randomUUID();
      const page = await connectST(AIREQ_ROLE_ADMINISTRATOR, clientId, pageId);
      let reconnected: Awaited<ReturnType<typeof connectST>> | undefined;
      let receiver: Awaited<ReturnType<typeof connectRedST>> | undefined;
      try {
        receiver = await connectRedST(config.employeeId, unique("red-receiver"));
        const { view } = await page.read();
        const counts = requireConfig(
          !view.releaseReadFailures?.length ? view.projectRequirementCounts : undefined,
          "所有项目均成功读取且有云龙需求统计的完整目录",
        );
        const release = requireConfig(
          view.releases.find(({ requirementCount }) => requirementCount > 0),
          "至少一个含有 IR 的 PI",
        );
        const count = Object.values(counts).reduce((sum, row) => sum + row.requirementCount, 0);
        requireConfig(
          Object.entries(counts).some(
            ([projectId, row]) => projectId !== release.projectId && row.requirementCount > 0,
          ) && count > view.releases.reduce((sum, row) => sum + row.requirementCount, 0)
            ? true
            : undefined,
          "另一项目的 IR 和未分配 PI 的 IR，用于区分全量同步与当前 PI 同步",
        );

        let documentCount = 0;
        const requirementsByProject = new Map<
          string,
          ReturnType<typeof requirementBusinessFields>
        >();
        const documentsByProject = new Map<string, Map<string, string>>();
        let irId: string | undefined;
        for (const { id: projectId } of view.projects) {
          const { view: projectView } = await page.read({ projectId });
          const { requirements } = projectView;
          expect(counts[projectId]).toEqual(countRequirements(requirements));
          requirementsByProject.set(projectId, requirementBusinessFields(requirements));
          const documents = confirmedDocuments(projectView, projectId);
          documentsByProject.set(projectId, documents);
          documentCount += documents.size;
          if (projectId === release.projectId) {
            irId = requirements.find((row) => row.releaseId === release.id)?.id;
          }
        }
        if (documentCount === 0) {
          // 在隔离目录内用公开需求讨论生成并定版本轮材料，不依赖其他 ST 先写入。
          const target = await takeRequirement(page);
          await completeBusinessMaterial(page, target);
          const validation = await page.call("validateDocumentVersion", [target.selection]);
          expect(validation).toMatchObject({ scope: "requirements", version: 1, issues: [] });
          const confirmation = await page.command(
            { type: "confirmDocumentVersion", ...target.selection, snapshot: validation.snapshot },
            target.selection,
          );
          expect(confirmation.receipt.status).toBe("completed");
          const updated = await page.read(target.selection);
          const documents = confirmedDocuments(updated.view, target.projectId);
          documentsByProject.set(target.projectId, documents);
          documentCount = documents.size;
          expect(documentCount).toBe(1);
        }
        await page.read({
          projectId: release.projectId,
          irId: requireConfig(irId, "当前 PI 下的 IR"),
        });
        await page.close();

        const otherPage = await connectST(AIREQ_ROLE_ADMINISTRATOR, clientId);
        try {
          await expect(otherPage.call("proposals.syncToRedZone", [])).rejects.toThrow(
            "当前页面尚未加载云龙目录，请刷新项目后重试全量同步。",
          );
        } finally {
          await otherPage.close();
        }
        // 同页恢复不先读目录；成功回执证明不是在另一个页面重新载入相同数据。
        reconnected = await connectST(AIREQ_ROLE_ADMINISTRATOR, clientId, pageId);
        const receipt = await reconnected.call("proposals.syncToRedZone", []);
        // 模拟实现的回执不能通过跨区验收。
        expect(receipt).toMatchObject({
          status: "confirmed",
          sequence: expect.any(Number),
          projectCount: view.projects.length,
          count,
          documentCount,
        });
        // 重连后只读状态，不重放手动交接，仍返回原编号。
        await reconnected.close();
        reconnected = await connectST(AIREQ_ROLE_ADMINISTRATOR, clientId, pageId);
        expect(await reconnected.call("handoff.readStatus", [])).toMatchObject({
          zone: "yellow",
          status: "confirmed",
          sequence: receipt.sequence,
          documentCount,
        });

        const { view: imported } = await receiver.call("projects.refreshSnapshot", [{}]);
        expect(await receiver.call("handoff.readStatus", [])).toMatchObject({
          zone: "red",
          status: expect.stringMatching(/^(accepted|landed)$/),
          sequence: receipt.sequence,
          documentCount,
        });
        expect(new Set(imported.projects.map(({ id }) => id))).toEqual(
          new Set(requirementsByProject.keys()),
        );
        // 交接只导入云龙目录；前轮已配置工作目录的项目保持原配置，后续仍逐份断言其交接正文。
        // 只有本轮专用夹具拥有的项目才能通过公开配置新建独立目录承接正文。
        for (const project of imported.projects) {
          if (!documentsByProject.get(project.id)?.size || project.workDirectory) continue;
          requireConfig(
            config.fixtures.projects?.some(({ projectId }) => projectId === project.id),
            `红区项目 ${project.id} 承接了交接正文却没有工作目录，且不属于本轮 ST_FIXTURES_FILE 的专用 projects；前轮配置应持久保留，不能越权新建`,
          );
          await setFreshTestProjectRepository(receiver, project.id, {
            repositoryUrl: config.repositoryUrl,
            defaultBranch: config.branch,
            workDirectory: join(config.workDirectoryRoot, unique("st-red-catalogue")),
            expectedRevision: project.revision,
            operationId: unique("st-red-catalogue-save-repository"),
          });
        }
        for (const [projectId, requirements] of requirementsByProject) {
          const { view: project } = await receiver.read({ projectId });
          expect(requirementBusinessFields(project.requirements), projectId).toEqual(requirements);
          const materials = currentDocuments(project, projectId);
          for (const [irId, markdown] of documentsByProject.get(projectId)!) {
            expect(materials.get(irId), `${projectId}/${irId}`).toBe(markdown);
          }
        }
      } finally {
        await Promise.all([page.close(), reconnected?.close(), receiver?.close()]);
      }
    },
    config.timeoutMs,
  );
});
