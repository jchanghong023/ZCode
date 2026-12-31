import {
  AIREQ_DOCUMENT_PATHS,
  aireqMaterialPath,
  fileVersions,
  readSrDependencies,
  type AIReqDocumentValidation,
} from "@zcode/services/aireq";
import { digestValue } from "./content-digest.js";
import { productionStore } from "./production-store.js";
import { businessRule } from "./errors.js";
import { requirementBodyIssue, type LiveDocumentSnapshot } from "./document-versions.js";
import type { RequirementGroup } from "./workflow-state.js";
import { requirementBasisIssue } from "./requirement-basis.js";

export function validateDocumentVersion(
  requirement: RequirementGroup,
  snapshot: LiveDocumentSnapshot,
  expectedSnapshot?: string,
): AIReqDocumentValidation {
  const scope = productionStore().zone === "yellow" ? "requirements" : "solution";
  const version = snapshot.version?.number;
  const { materials, directoryIssues } = snapshot;
  // 版本号不会随同版编辑变化；快照还须绑定需求、实际文件清单与读取故障。
  const snapshotDigest = digestValue([
    scope,
    requirement.projectId,
    requirement.id,
    version,
    fileVersions(materials),
    ...(scope === "solution" ? [snapshot.basis] : []),
    ...(directoryIssues.length ? [directoryIssues] : []),
  ]);
  if (expectedSnapshot !== undefined && expectedSnapshot !== snapshotDigest)
    throw businessRule("文档已变化，请重新检查当前版本。");
  const srIds = snapshot.srs.map(({ id }) => id);
  const dependencyPath = aireqMaterialPath(requirement.id, "sr-dependencies.json");
  const required = new Map<string, { srId?: string }>();
  const basisPath = aireqMaterialPath(requirement.id, "requirements.md");
  required.set(basisPath, {});
  for (const srId of scope === "requirements" ? [] : srIds) {
    for (const name of Object.keys(AIREQ_DOCUMENT_PATHS)) {
      if (name === "requirements.md") continue;
      required.set(aireqMaterialPath(requirement.id, name, srId), { srId });
    }
  }

  const files = new Map(materials.map((file) => [file.path, file]));
  const issues: AIReqDocumentValidation["issues"] = directoryIssues.map(({ path, reason }) => ({
    kind: "invalid",
    path,
    reason,
  }));
  if (scope === "solution") {
    const reason = requirementBasisIssue(snapshot.basis, true);
    if (reason) issues.push({ kind: "invalid", path: basisPath, reason });
  }
  const expectedPaths = [...required.keys()];
  if (scope === "solution") expectedPaths.push(dependencyPath);
  for (const path of expectedPaths) {
    // 上级目录无法读取时不能断言下级文件不存在。
    if (!files.has(path) && !directoryIssues.some((issue) => path.startsWith(`${issue.path}/`))) {
      issues.push({
        kind: "missing",
        path,
        reason:
          path === dependencyPath && !srIds.length && !directoryIssues.length
            ? "请通过方案 Agent 生成至少一个 SR 及其依赖清单。"
            : "当前版本缺少此文件。",
      });
    }
  }

  for (const [path, file] of files) {
    const expected = required.get(path);
    let reason = file.error;
    if (!reason && scope === "requirements" && path === basisPath && file.valid) {
      reason = requirementBodyIssue(file.content ?? "");
    } else if (!reason && (!file.valid || !file.content?.trim())) {
      reason = "文件无效或正文为空。";
    }
    if (!reason && path === dependencyPath && !directoryIssues.length) {
      reason = srIds.length
        ? readSrDependencies({ ...requirement, srIds }, file).issue
        : "依赖清单须至少包含一个 SR。";
    }
    if (!reason && expected && file.srId !== expected.srId) reason = "文件归属与路径不一致。";
    if (reason) issues.push({ kind: "invalid", path, reason });
  }

  // 返回参与此次签字的文件，而非客户端当前正在阅读的文件。
  return {
    scope,
    version,
    snapshot: snapshotDigest,
    fileCount: files.size,
    files: materials.map(({ path, sha256, size }) => ({ path, sha256, size })),
    issues,
  };
}
