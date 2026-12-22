import { describe, expect, it } from "bun:test";
import { IAIReqService } from "@zcode/services/aireq";
import { IModelSelectionService, IProjectService } from "@zcode/services";
import { connectST, expectRpcUnavailable, unique } from "./client.js";
import { config, requireConfig } from "./config.js";
import { readRequirement } from "./business.js";
import { getProposal } from "./proposal-flow.js";
import { openNative } from "./native.js";

describe("ST auxiliary public contracts", () => {
  it(
    "reads UTF-8 bytes, byte offsets, EOF and file/directory existence through RPC",
    async () => {
      const c = await connectST();
      try {
        const file = requireConfig(config.file, "ST_FILE_JSON 只读文件前置");
        const bytes = Uint8Array.from(Buffer.from(file.bytesBase64, "base64"));
        requireConfig(
          bytes.some((value) => value > 127) ? true : undefined,
          "ST_FILE_JSON.bytesBase64 须包含非空多字节 UTF-8 内容，用于区分字节偏移与字符偏移",
        );
        const service = c.services.fileService;
        const stat = await service.stat({ path: file.path });
        expect(stat).toMatchObject({
          type: "file",
          size: bytes.byteLength,
          mtimeMs: expect.any(Number),
        });
        expect(stat).not.toHaveProperty("path");
        expect(await service.stat({ path: file.directoryPath })).toEqual({ type: "directory" });
        expect(
          await service.checkFilesExist({
            paths: [file.path, file.directoryPath, file.missingPath],
          }),
        ).toEqual([file.path, file.directoryPath]);
        const multiByteOffset = bytes.findIndex((byte) => byte > 127);
        for (const [offset, length] of [
          [0, bytes.length + 7],
          [1, 3],
          [bytes.length - 1, 8],
          [bytes.length, 8],
          [bytes.length + 3, 8],
          [0, 0],
          [bytes.length + 3, 0],
          [multiByteOffset, 4],
          [multiByteOffset + 1, 1],
          [Number.MAX_SAFE_INTEGER, 1],
        ]) {
          const chunk = await service.readFileRange({
            path: file.path,
            offset: offset!,
            length: length!,
          });
          expect(chunk).toBeInstanceOf(Uint8Array);
          expect(Array.from(chunk)).toEqual(Array.from(bytes.slice(offset!, offset! + length!)));
        }
        await expect(
          service.readFileRange({ path: file.missingPath, offset: 0, length: 10 }),
        ).rejects.toThrow();
        await expect(
          service.readFileRange({ path: file.directoryPath, offset: 0, length: 10 }),
        ).rejects.toThrow();
        for (const invalid of [-1, 0.5, Number.MAX_SAFE_INTEGER + 1]) {
          await expect(
            service.readFileRange({ path: file.path, offset: invalid, length: 10 }),
          ).rejects.toThrow();
          await expect(
            service.readFileRange({ path: file.path, offset: 0, length: invalid }),
          ).rejects.toThrow();
        }
        const name = file.path.split(/[\\/]/u).at(-1)!;
        const matches = await service.searchWorkspaceFiles({
          rootPath: file.workspacePath,
          query: name,
          limit: 1,
        });
        expect(matches).toEqual([{ path: file.path, relativePath: expect.any(String) }]);
        expect(matches[0]!.relativePath.split("/").at(-1)).toBe(name);
        const after = await service.stat({ path: file.path });
        expect(after).toEqual(stat);
        expect(
          await service.readFileRange({ path: file.path, offset: 0, length: bytes.length }),
        ).toEqual(bytes);
      } finally {
        await c.close();
      }
    },
    config.timeoutMs,
  );

  it(
    "reads a saved media object's actual bytes without assuming backend-specific capability",
    async () => {
      const c = await connectST();
      try {
        const raw: Record<string, unknown> = requireConfig(
          config.fixtures.media?.[0],
          "fixtures.media[0] 只读媒体前置",
        );
        const path = requireConfig(
          typeof raw.path === "string" && raw.path ? raw.path : undefined,
          "fixtures.media[0].path",
        );
        const mediaType = requireConfig(
          typeof raw.mediaType === "string" && raw.mediaType ? raw.mediaType : undefined,
          "fixtures.media[0].mediaType",
        );
        const bytesBase64 = requireConfig(
          typeof raw.bytesBase64 === "string" ? raw.bytesBase64 : undefined,
          "fixtures.media[0].bytesBase64",
        );
        const expected = Buffer.from(bytesBase64, "base64");
        const result = await c.services.fileService.readMediaPreview({ path });
        expect(result).toEqual({ mediaType, dataBase64: expect.any(String) });
        expect(Buffer.from(result.dataBase64, "base64")).toEqual(expected);
      } finally {
        await c.close();
      }
    },
    config.timeoutMs,
  );

  it(
    "resolves an existing business session's directories without creating replacement sessions",
    async () => {
      const c = await connectST();
      try {
        const requirement = await readRequirement(c);
        const session = requireConfig(
          requirement.remote.session,
          "只读 IR 必须提供当前需求讨论的 session 引用",
        );
        const workspacePath = requireConfig(
          requirement.remote.workspace.path,
          "只读 IR 必须提供讨论 workspace.path",
        );
        const ref = {
          taskId: session.sessionId,
          workspacePath,
          workspaceIdentity: requirement.remote.workspace.identity,
        };
        const before = requirement.remote;
        const projectService = requireConfig(c.services.projectService, "公开 project service");
        expect(await projectService.resolveSessionDirectories(ref)).toEqual({
          projectId: requirement.projectId,
        });
        expect(
          await c.probeRpc("call", IProjectService.channelName, "resolveSessionDirectories", [
            ref,
            "local",
          ]),
        ).toMatchObject({ code: "INVALID_ARGUMENT" });
        const tree = await projectService.readTree();
        expect(tree.projects).toContainEqual(
          expect.objectContaining({ id: requirement.projectId }),
        );
        expect(new Set(tree.projects.map((project) => project.id)).size).toBe(tree.projects.length);
        for (const entry of [...tree.projects, ...tree.tasks]) {
          expect(entry).not.toHaveProperty("hostId");
        }
        expect(
          await c.probeRpc("call", IProjectService.channelName, "readTree", [{ hostId: "local" }]),
        ).toMatchObject({ code: "INVALID_ARGUMENT" });
        await expect(
          projectService.resolveSessionDirectories({
            ...ref,
            taskId: unique("missing-session"),
          }),
        ).rejects.toThrow();
        await expect(
          projectService.resolveSessionDirectories({
            ...ref,
            workspaceIdentity: unique("wrong-workspace"),
          }),
        ).rejects.toThrow();
        const after = await c.read(requirement.selection);
        expect(after.session).toEqual(before.session);
        expect(getProposal(after, requirement).sessions).toEqual(
          getProposal(before, requirement).sessions,
        );
      } finally {
        await c.close();
      }
    },
    config.timeoutMs,
  );

  it(
    "rejects retired channels, projects Web settings, and resolves the business model",
    async () => {
      const c = await connectST();
      try {
        const requirement = await readRequirement(c);
        const settings = await c.services.settingService.get();
        expect(settings).toHaveProperty("locale");
        expect(settings).not.toHaveProperty("terminalInheritSystemProfile");
        expect(settings).not.toHaveProperty("closeToTrayOnWindows");
        expect(settings).not.toHaveProperty("sourceServers");
        expect(settings).not.toHaveProperty("recentProjects");
        await expect(
          c.services.settingService.update({
            recentProjects: [],
          } as unknown as Parameters<typeof c.services.settingService.update>[0]),
        ).rejects.toThrow();
        expect(settings).not.toHaveProperty("lastActiveWorkspace");
        expect(settings).not.toHaveProperty("lastWorkspaceSession");
        expect(settings).not.toHaveProperty("lastActiveTabIndex");
        expect(settings).not.toHaveProperty("lastActiveTaskByWorkspace");
        await expect(
          c.services.settingService.update({
            lastActiveTaskByWorkspace: { "test-workspace": "test-task" },
          } as unknown as Parameters<typeof c.services.settingService.update>[0]),
        ).rejects.toThrow();
        expect(settings).not.toHaveProperty("memoryEnabled");
        expect(settings).not.toHaveProperty("computerUseComposerEntryHidden");
        const allowedPatch = { locale: settings.locale === "en-US" ? "zh-CN" : "en-US" } as const;
        const desktopOnly = {
          providerFamilyDomain: "",
          providerFamilyConnectionSelections: {},
          providerFamilyDomainUpdatedAt: 1,
          providerFamilyDomainMigrated: true,
          askUserQuestionAutoResolutionEnabled: true,
          modelIoFullRetentionEnabled: true,
        };
        const settingsService = c.services.settingService;
        try {
          for (const [field, value] of Object.entries(desktopOnly)) {
            expect(settings).not.toHaveProperty(field);
            await expect(
              settingsService.update({ ...allowedPatch, [field]: value }),
              `Web setting.update must reject ${field}`,
            ).rejects.toThrow();
            expect(await settingsService.get()).toStrictEqual(settings);
          }
          await expect(settingsService.update(allowedPatch)).resolves.toBeUndefined();
          expect(await settingsService.get()).toStrictEqual({ ...settings, ...allowedPatch });
        } finally {
          await settingsService.update({ locale: settings.locale });
        }
        await expectRpcUnavailable(c.probeRpc, "call", "system", "info", [], true);
        const retiredSkillPaths = [
          "skillDesign.session",
          "skillDesign.read",
          "skillDesign.saveDraft",
          "skillDesign.prompt",
          "skillDesign.readPreview",
          "skillDesign.listSkills",
          "skillDesign.savePreview",
        ];
        for (const path of retiredSkillPaths) {
          await expect(
            c.probeRpc("call", IAIReqService.channelName, "call", [c.identity, path, []]),
          ).resolves.toMatchObject({ code: "UNKNOWN_PATH" });
          await expect(
            c.services.aiReqService.call(c.identity, path as never, [] as never),
          ).rejects.toThrow("此操作不可用，请刷新页面后重试。");
        }
        const bootstrap = await c.bootstrap();
        expect(bootstrap.prompts.saved).toEqual(expect.any(Object));
        const modelView = await c.services.modelSelectionService.getView();
        expect(Number.isInteger(modelView.revision)).toBe(true);
        const native = await openNative(c, requirement.remote);
        const selection = await native
          .snapshot()
          .then((snapshot) => snapshot.config.modelSelection)
          .finally(() => native.close());
        const provider = requireConfig(
          modelView.providers.find((item) => item.providerId === selection?.providerId),
          "会话绑定供应商必须出现在原生模型目录中",
        );
        const model = requireConfig(
          provider.models.find((item) => item.modelId === selection?.modelId),
          "会话绑定模型必须出现在原生模型目录中",
        );
        for (const entry of modelView.providers) {
          expect(entry).not.toHaveProperty("templateId");
          expect(
            Object.keys(entry.config).filter((key) => !["logo", "api", "access"].includes(key)),
          ).toEqual([]);
          if (entry.config.api) {
            expect(entry.config.api).toStrictEqual({ type: entry.config.api.type });
          }
          const access = entry.config.access;
          if (access) {
            expect(access).toStrictEqual(
              access.type === "zhipu-account"
                ? {
                    type: access.type,
                    accountType: access.accountType,
                    mode: access.mode,
                    entitled: access.entitled,
                  }
                : { type: access.type },
            );
          }
          for (const { config } of entry.models) {
            expect(config.properties).toStrictEqual({
              inputFormat: { supportsImage: expect.any(Boolean) },
            });
            expect(config.optionSpecs).toStrictEqual({
              reasoningLevel: { values: expect.any(Array) },
            });
            expect(config).not.toHaveProperty("enabled");
          }
        }
        const modelSelectionChannel = IModelSelectionService.channelName;
        const emptySelection = { selection: null };
        expect(
          await c.probeRpc("call", modelSelectionChannel, "getView", [emptySelection]),
        ).toMatchObject({ type: 201 }); // PromiseSuccess
        expect(
          await c.probeRpc("call", modelSelectionChannel, "getView", [
            emptySelection,
            emptySelection,
          ]),
        ).toMatchObject({ code: "INVALID_ARGUMENT" });
        const selectionIds = { providerId: provider.providerId, modelId: model.modelId };
        for (const invalid of [
          { ...emptySelection, refresh: true },
          { selection: { ...selectionIds, baseUrl: "http://example.invalid" } },
          { selection: { ...selectionIds, options: { reasoningLevel: "default", extra: true } } },
        ]) {
          expect(
            await c.probeRpc("call", modelSelectionChannel, "getView", [invalid]),
          ).toMatchObject({ type: 202 }); // PromiseError
        }
        await expectRpcUnavailable(c.probeRpc, "call", "provider-settings", "getView", [], true);
      } finally {
        await c.close();
      }
    },
    config.timeoutMs,
  );
});
