import { cp, mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { AIREQ_ROLE_ADMINISTRATOR, aireqMaterialPath } from "@zcode/services/aireq";
import { expect, it } from "bun:test";
import { interruptOfflineYunlong } from "../offline-yunlong.js";
import { sdkFixture } from "./chat-file-fixture.js";
import { connectSTAt, unique, waitUntil } from "./client.js";
import { withManagedStSessionHost } from "./launcher/backend.js";
import { expectNativeTurnWork, openNative, requireAccepted } from "./native.js";
import { completeBusinessMaterial, getMaterials } from "./proposal-flow.js";

it("restores AIReq documents and team discussions after a cold start without Yunlong", async () => {
  await withManagedStSessionHost("yellow", sdkFixture, async ({ root, dataRoot, workspace, stop, restart }) => {
    const first = await restart({});
    const writer = await connectSTAt(first.origin, AIREQ_ROLE_ADMINISTRATOR);
    const prepared = await (async () => {
      try {
        const { view } = await writer.read();
        const release = view.releases.find(({ requirementCount }) => requirementCount > 0);
        if (!release) throw new Error("隔离云龙没有带需求的示例版本。");
        const { projectId } = release;
        const { view: project } = await writer.read({ projectId });
        const issue = project.requirements.find(({ releaseId }) => releaseId === release.id);
        if (!issue) throw new Error("隔离云龙没有可操作的示例需求。");
        const target = { projectId, irId: issue.id, releaseId: release.id };
        const directory = join(workspace, "requirements");
        await mkdir(directory);
        const settings = project.projects.find(({ id }) => id === projectId);
        if (!settings) throw new Error("缺少示例项目配置。");
        await writer.call("projects.saveRepository", [{
          projectId, expectedRevision: settings.revision, workDirectory: directory,
          repositoryUrl: "", defaultBranch: "", operationId: unique("cold-project-config"),
        }]);
        const confirmed = await completeBusinessMaterial(writer, target);
        const path = aireqMaterialPath(issue.id, "requirements.md");
        const document = getMaterials(confirmed, target).find((file) => file.path === path);
        expect(document?.content).toBeTruthy();
        const { session } = confirmed;
        expect(session?.sessionId).toBeTruthy();
        return { target, document, session };
      } finally {
        await writer.close();
      }
    })();
    await stop();
    const recover = interruptOfflineYunlong(join(dataRoot, "clouddragon.sqlite"));
    let recovered = false;
    try {
      const offline = await restart({});
      const reader = await connectSTAt(offline.origin, AIREQ_ROLE_ADMINISTRATOR);
      try {
        const { target, document, session } = prepared;
        const { projectId, irId } = target;
        const selection = { projectId, irId };
        const workflow = await reader.read(selection);
        expect(workflow.view.cloudCatalogue).toBe("saved");
        expect(getMaterials(workflow, target)).toContainEqual(expect.objectContaining({
          path: document?.path, content: document?.content,
        }));
        expect(workflow.session?.sessionId).toBe(session?.sessionId);
        const history = await openNative(reader, workflow);
        try {
          expect((await history.snapshot()).rows.window).toContainEqual(expect.objectContaining({
            kind: "userInput", text: expect.stringContaining("请生成需求文档"),
          }));
        } finally {
          await history.close();
        }
        await expect(reader.call("proposals.syncToRedZone", [])).rejects.toThrow("云龙项目目录不可用");
        await expect(reader.call("projects.refreshSnapshot", [selection])).rejects.toThrow("云龙读取失败");

        const validation = await reader.call("validateDocumentVersion", [selection]);
        const confirmation = await reader.command({
          type: "confirmDocumentVersion", ...selection, snapshot: validation.snapshot,
        }, selection);
        expect(confirmation.receipt.status).toBe("completed");
        const failed = await waitUntil("云龙不可用时自动交接失败", () => reader.call("handoff.readStatus", []),
          (status) => status.zone === "yellow" && status.status === "failed");
        expect(failed).toMatchObject({ reason: "无法读取完整项目目录。" });
        expect(failed).not.toHaveProperty("sequence");
        const logs = await waitUntil(
          "默认警告日志定位云龙目录故障",
          () => readFile(join(dataRoot, "logs", "warn_aireq.log"), "utf8"),
          (lines) => lines.includes('"operation":"project.list","stage":"exit","reason":"process-exited"'),
        );
        expect(logs).toContain("[version:aireq/");
        expect(logs).toContain('"operation":"readCatalogue","stage":"project-list"');
        expect(logs).not.toContain(dataRoot);

        recover();
        recovered = true;
        await expect(reader.call("proposals.syncToRedZone", [])).rejects.toThrow("请先刷新项目");
        const refreshed = await reader.call("projects.refreshSnapshot", [selection]);
        expect(refreshed.view.cloudCatalogue).toBeUndefined();
        expect(refreshed.view.requirements.find(({ id }) => id === irId)?.documentVersion).toMatchObject({
          confirmation: expect.any(Object),
        });
        const sent = await reader.call("proposals.syncToRedZone", []);
        expect(sent).toMatchObject({ status: "confirmed", sequence: 1, documentCount: 1 });
        await expect(reader.call("handoff.readStatus", [])).resolves.toMatchObject({
          status: "confirmed", sequence: 1, documentCount: 1,
        });
      } finally {
        await reader.close();
      }
    } finally {
      if (!recovered) recover();
    }

    // 保留旧目录是风险更高的迁移：续聊看起来成功也必须只追加新根内的原生日志。
    await stop();
    const moved = join(root, "moved-yellow");
    await cp(dataRoot, moved, { recursive: true });
    const dir = join("omp-sessions", "aireq");
    const journals = [...new Bun.Glob("*.jsonl").scanSync({ cwd: join(dataRoot, dir) })];
    expect(journals).toHaveLength(1);
    const relative = join(dir, journals[0]!);
    const original = await readFile(join(dataRoot, relative), "utf8");
    const movedHost = await restart({ dataDir: moved });
    const client = await connectSTAt(movedHost.origin, AIREQ_ROLE_ADMINISTRATOR);
    try {
      const { projectId, irId } = prepared.target;
      const reopened = await client.read({ projectId, irId });
      expect(reopened.session?.sessionId).toBe(prepared.session?.sessionId);
      const native = await openNative(client, reopened);
      try {
        const text = "迁移后继续核对之前的需求。";
        const command = await native.send("sendText", { text });
        requireAccepted(command);
        expectNativeTurnWork(native, await native.waitIdle(), command.commandId);
        expect(await readFile(join(moved, relative), "utf8")).toContain(text);
        expect(await readFile(join(dataRoot, relative), "utf8")).toBe(original);
      } finally {
        await native.close();
      }
    } finally {
      await client.close();
    }
  });
});
