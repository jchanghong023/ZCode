import { digestValue } from "./content-digest.js";
import { businessRule } from "./errors.js";
import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { currentIdentity } from "./identity.js";
import { productionStore } from "./production-store.js";
import { publishSkillFiles, skillMetadata } from "./published-skills.js";
import type {
  AIReqSkillDesignDraft,
  AIReqSkillDesignDraftFields,
  AIReqSkillDesignPreview,
  AIReqSkillDesignSession,
} from "@zcode/services/aireq";
import { requireOmpDefaultModel, type NativeRuntimeModel } from "./agent-models.js";
import { AIREQ_WORKSPACE_IDENTITY } from "./session-refs.js";
const promptTemplate =
  "请根据以下说明与我一起设计可复用技能。请推荐技能标识，不要要求我先填写名称。信息不足时先澄清，不要把表单直接拼成技能文件。\n\n要解决什么任务：{{goal}}\n\n什么时候使用：{{when}}\n\n需要哪些输入：{{inputs}}\n\n期望结果与成功标准：{{outputs}}\n\n边界与不适用场景：{{boundaries}}\n\n流程、规则或参考资料：{{references}}\n\n真实例子或失败情况：{{example}}\n\n已发送的补充讨论：{{notes}}\n\n临时技能目录：{{directory}}\n主文件路径：{{directory}}/SKILL.md\n\n请先核对上述内容，必要时与我讨论，再推荐合适的技能标识，准备 SKILL.md 和必要的参考资料、脚本内容，并按此目录组织预览路径。回复推荐标识、文件清单及对应预览路径，供我预览、继续讨论修改。\n\n请明确区分建议、待确认内容与已完成的保存。只有逐一预览当前版本全部文件、选择项目或共享技能目录并确认后，才可请求保存；不覆盖同名技能。保存结果以返回的收据路径和版本为准，不把请求接纳当作完成。讨论与设置往返时保留尚未发送的内容和附件，不宣称未执行的分析、检查或工具操作已完成。\n";
import { AIREQ_BACKEND } from "./backend.js";
import { readLocalDevelopmentRoot } from "./project-settings.js";
import { readSkills } from "./skills.js";
import { createEventEmitter } from "./events.js";

export const SKILL_DESIGN_SESSION_PREFIX = "skill-design:";

const emptyDraft: AIReqSkillDesignDraft = {
  goal: "",
  when: "",
  inputs: "",
  outputs: "",
  boundaries: "",
  references: "",
  example: "",
  notes: [],
};
function privateRecords<T>(name: string) {
  const key = (id: string) => "skill-design:" + name + ":" + id;
  return {
    get(id: string) {
      return productionStore().get<T>(key(id));
    },
    set(id: string, value: T) {
      productionStore().set(key(id), value);
    },
  };
}
const modelBindings = privateRecords<NativeRuntimeModel>("models");
export function skillDesignBinding(sessionId: string): NativeRuntimeModel {
  assertSkillSession(sessionId);
  let binding = modelBindings.get(sessionId);
  if (!binding) {
    binding = requireOmpDefaultModel();
    modelBindings.set(sessionId, binding);
  }
  return structuredClone(binding);
}
const drafts = privateRecords<AIReqSkillDesignDraft>("drafts");
const supplements = createEventEmitter<string>();
export const onSkillDesignSupplement = supplements.event;
const scopes = privateRecords<{ projectId: string; employeeId: string; clientId: string }>(
  "scopes",
);
export function skillDesignWorkspaceIdentity(projectId: string): string {
  return `${AIREQ_WORKSPACE_IDENTITY}:${projectId}:skill-design`;
}

export function skillDesignSession(projectId: string): AIReqSkillDesignSession {
  const identity = currentIdentity();
  if (!identity) throw businessRule("连接身份已失效，请重新进入工作区。");
  if (projectId && projectId !== "personal" && !readLocalDevelopmentRoot(projectId))
    throw businessRule("项目不存在。");
  const id = `${SKILL_DESIGN_SESSION_PREFIX}${AIREQ_BACKEND.id}:${createHash("sha256")
    .update(JSON.stringify([identity.employeeId, identity.clientId, projectId]))
    .digest("hex")}`;
  scopes.set(id, { projectId, employeeId: identity.employeeId, clientId: identity.clientId });
  skillDesignBinding(id);
  return {
    sessionId: id,
    workspaceIdentity: skillDesignWorkspaceIdentity(projectId),
    temporaryDirectory: skillDesignDirectory(id),
  };
}
export function assertSkillSession(sessionId: string): string {
  const scope = scopes.get(sessionId);
  const identity = currentIdentity();
  if (
    !scope ||
    !identity ||
    scope.employeeId !== identity.employeeId ||
    scope.clientId !== identity.clientId
  )
    throw businessRule("当前会话不可访问，请重新打开技能设计。");
  return scope.projectId;
}
export function readSkillDesign(sessionId: string): AIReqSkillDesignDraft {
  assertSkillSession(sessionId);
  return structuredClone(drafts.get(sessionId) ?? emptyDraft);
}
export function saveSkillDesignDraft(sessionId: string, value: AIReqSkillDesignDraftFields): void {
  assertSkillSession(sessionId);
  drafts.set(sessionId, { ...value, notes: drafts.get(sessionId)?.notes ?? [] });
}
const previews = privateRecords<AIReqSkillDesignPreview>("previews");
function skillDesignDirectory(sessionId: string): string {
  assertSkillSession(sessionId);
  const prefix = `${SKILL_DESIGN_SESSION_PREFIX}${AIREQ_BACKEND.id}:`;
  const projectKey = sessionId.startsWith(prefix) ? sessionId.slice(prefix.length) : sessionId;
  return "aireq-preview://" + encodeURIComponent(projectKey);
}
export function prepareSkillDesignPrompt(
  sessionId: string,
  fields: AIReqSkillDesignDraftFields,
): string {
  const directory = skillDesignDirectory(sessionId);
  const values: Record<string, string> = {
    ...fields,
    notes: (drafts.get(sessionId) ?? emptyDraft).notes.join("\n\n"),
    directory,
  };
  return promptTemplate.replace(
    /\{\{(\w+)\}\}/g,
    (_match, key: string) => values[key] || "（未填写）",
  );
}
export function readSkillDesignPreview(sessionId: string): AIReqSkillDesignPreview | undefined {
  assertSkillSession(sessionId);
  const preview = previews.get(sessionId);
  return preview ? structuredClone(preview) : undefined;
}
export function listSkillDesignPaths(sessionId: string): string[] {
  const projectId = assertSkillSession(sessionId);
  const projectRoot = projectId === "personal" ? undefined : readLocalDevelopmentRoot(projectId);
  return readSkills(projectRoot ?? AIREQ_BACKEND.configDirectory).map((skill) => skill.path);
}
export interface StagedSkillDiscussion {
  note: string | undefined;
  preview?: AIReqSkillDesignPreview;
}

const candidateSchema = z.strictObject({
  name: z
    .string()
    .max(64)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  files: z.array(z.strictObject({ path: z.string().min(1), content: z.string() })).min(1),
});

/** Keep published names valid on both Windows and Linux; reject aliases before creating any file. */
function validateCandidate(candidate: Pick<AIReqSkillDesignPreview, "name" | "files">) {
  const paths = new Set<string>();
  const directories = new Set<string>();
  const windowsDevice = /^(?:aux|con|prn|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i;
  const partsValid = (s: string) =>
    Boolean(s) &&
    s !== "." &&
    s !== ".." &&
    !/[\\:<>"|?*\p{Cc}]/u.test(s) &&
    !/[. ]$/.test(s) &&
    !windowsDevice.test(s);
  if (!partsValid(candidate.name)) throw businessRule("技能标识不适合作为目录名。");
  for (const file of candidate.files) {
    const parts = file.path.split("/");
    const key = file.path.toLowerCase();
    if (!parts.every(partsValid) || paths.has(key) || directories.has(key))
      throw businessRule("候选文件路径无效或重复。");
    paths.add(key);
    for (let index = 1; index < parts.length; index++) {
      const parent = parts.slice(0, index).join("/").toLowerCase();
      if (paths.has(parent)) throw businessRule("候选文件和目录同名。");
      directories.add(parent);
    }
  }
  const main = candidate.files.find((file) => file.path === "SKILL.md");
  if (!main) throw businessRule("候选技能缺少 SKILL.md。");
  return skillMetadata(main.content, candidate.name);
}

export function createSkillDesignTurn(sessionId: string, text: string) {
  const projectId = assertSkillSession(sessionId);
  const preview = previews.get(sessionId);
  const draft = drafts.get(sessionId) ?? emptyDraft;
  const cwd = join(
    productionStore().root,
    "private-skills",
    createHash("sha256").update(sessionId).digest("hex"),
  );
  mkdirSync(cwd, { recursive: true });
  let staged: z.infer<typeof candidateSchema> | undefined;
  const tool = {
    name: "propose_skill_files",
    label: "准备技能文件预览",
    approval: "write",
    loadMode: "essential",
    description:
      "提交完整候选技能目录的预览，包含 SKILL.md 和全部配套文件。用户确认后才发布。再次调用会替换本回合候选。",
    parameters: z.toJSONSchema(candidateSchema),
    async execute(_callId: string, input: unknown) {
      const candidate = candidateSchema.parse(input);
      validateCandidate(candidate);
      staged = candidate;
      return {
        content: [{ type: "text", text: "已准备候选预览，将随成功完成的讨论回合提交。" }],
        details: {},
      };
    },
  };
  return {
    cwd,
    prompt: text,
    options: {
      toolNames: [tool.name],
      restrictToolNames: true,
      allowRestrictedCustomTools: true,
      customTools: [tool],
      enableMCP: false,
      enableLsp: false,
      noContextFiles: true,
      disableExtensionDiscovery: true,
      systemPrompt: (base: string[]) => [
        ...base,
        "你负责设计可复用的 OMP Skill。根据用户意图澄清需求或调用 propose_skill_files 准备实际文件，不能自行发布。SKILL.md 需要合法的 YAML name、description。现有说明和预览如下。",
        JSON.stringify({
          projectId,
          draft,
          preview: preview && { name: preview.name, files: preview.files },
        }),
      ],
    },
    finish(): StagedSkillDiscussion {
      return {
        note: text.includes(skillDesignDirectory(sessionId)) ? undefined : text,
        ...(staged && { preview: { ...staged, revision: (preview?.revision ?? 0) + 1 } }),
      };
    },
  };
}

export function commitSkillDiscussion(sessionId: string, output: StagedSkillDiscussion): void {
  assertSkillSession(sessionId);
  const commit = () => {
    if (output.note !== undefined) {
      // 回合准备后表单仍可保存；完成时只向当前草稿追加备注。
      const draft = drafts.get(sessionId);
      drafts.set(sessionId, {
        ...(draft ?? emptyDraft),
        notes: [...(draft?.notes ?? []), output.note],
      });
    }
    if (output.preview) {
      if (output.preview.revision !== (previews.get(sessionId)?.revision ?? 0) + 1)
        throw businessRule("技能预览已变化，请基于最新版继续讨论。");
      previews.set(sessionId, output.preview);
    }
  };
  productionStore().db.transaction(commit)();
  supplements.fire(sessionId);
}
const saves = privateRecords<{
  digest: string;
  receipt: import("@zcode/services/aireq").AIReqSkillSaveReceipt;
}>("receipts");
export function saveSkillDesignPreview(
  sessionId: string,
  target: "project" | "user",
  expectedPreviewRevision: number,
  operationId: string,
): import("@zcode/services/aireq").AIReqSkillSaveReceipt {
  // 幂等回读也必须先验证私有会话归属，不能凭操作编号读取他人的收据。
  const projectId = assertSkillSession(sessionId);
  if (!operationId?.trim()) throw businessRule("保存操作编号缺失。");
  const digest = digestValue([target, expectedPreviewRevision]);
  const saveKey = `${sessionId}:${operationId}`;
  const prior = saves.get(saveKey);
  if (prior) {
    if (prior.digest !== digest) throw businessRule("操作编号已用于另一保存请求。");
    return structuredClone(prior.receipt);
  }
  const preview = previews.get(sessionId);
  if (!preview) throw businessRule("请先发送设计需求，并预览生成的临时文件。");
  if (preview.revision !== expectedPreviewRevision)
    throw businessRule("临时文件版本已变化，请重新预览并确认。");
  if (!["project", "user"].includes(target)) throw businessRule("保存目标无效。");
  const workspacePath =
    target === "user"
      ? AIREQ_BACKEND.userSkillsDirectory
      : projectId === "personal"
        ? undefined
        : readLocalDevelopmentRoot(projectId);
  if (!workspacePath) throw businessRule("请选择有效项目，或保存到共享技能目录。");
  validateCandidate(candidateSchema.parse({ name: preview.name, files: preview.files }));
  const store = productionStore();
  const path = publishSkillFiles(
    store,
    workspacePath,
    preview.name,
    preview.files,
    target === "user" ? "user" : "workspace",
    saveKey,
    digest,
  );
  const receipt = { path, revision: preview.revision, target };
  const commit = () => {
    previews.set(sessionId, { ...preview, savedReceipt: receipt });
    saves.set(saveKey, { digest, receipt });
  };
  store.db.transaction(commit)();
  supplements.fire(sessionId);
  return structuredClone(receipt);
}
