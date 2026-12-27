import { createHash } from "node:crypto";
import type { AIReqMaterialView, AIReqRequirementBasis } from "@zcode/services/aireq";
import { digestValue } from "./content-digest.js";
import { businessRule } from "./errors.js";
import type { RedRequirementBasis, RequirementGroup } from "./workflow-state.js";

export function acceptRequirementBasis(
  row: RequirementGroup,
  version: number,
  markdown: string,
): RedRequirementBasis {
  const sha256 = createHash("sha256").update(markdown).digest("hex");
  const existing = row.redBasis;
  if (existing && (version < existing.version || (version === existing.version && sha256 !== existing.sha256)))
    throw businessRule("交接中的正式需求版本与红区已接纳的版本冲突。");
  if (existing?.version === version) return existing.active ? existing : { ...existing, active: true };
  return {
    id: digestValue([row.projectId, row.id, version, sha256]),
    version,
    sha256,
    active: true,
    landed: existing?.landed,
    acknowledgement: existing?.acknowledgement,
    // 首次成功落地后才建立后续版本需要重新核对的基线。
    requiresAcknowledgement: existing?.landed !== undefined,
  };
}

export function projectRequirementBasis(
  row: RequirementGroup,
  directory?: string,
  actualSha256?: string,
): AIReqRequirementBasis | undefined {
  const basis = row.redBasis;
  if (!basis?.active) return;
  const acknowledgement = basis.acknowledgement?.basisId === basis.id ? basis.acknowledgement : undefined;
  return {
    id: basis.id,
    version: basis.version,
    landed: basis.landed?.basisId === basis.id && basis.landed.directory === directory && actualSha256 === basis.sha256,
    requiresAcknowledgement: basis.requiresAcknowledgement && acknowledgement === undefined,
    ...(acknowledgement ? {
      // 新记录保存确认时的实际工号；旧记录只有账号时回退，界面继续兼容旧账号格式。
      acknowledgedBy: acknowledgement.employeeNumber ?? acknowledgement.employeeId,
      acknowledgedAt: acknowledgement.at,
    } : {}),
  };
}

export function requirementMaterialDigest(
  row: RequirementGroup,
  materials: readonly AIReqMaterialView[],
): string | undefined {
  const file = materials.find(({ path }) => path === row.documentPath);
  if (file?.valid && !file.error) return file.sha256;
}

export function requirementBasisIssue(basis: AIReqRequirementBasis | undefined, requireAcknowledgement: boolean): string | undefined {
  if (!basis) return "尚未收到正式需求依据。";
  if (!basis.landed) return "当前正式需求依据尚未落地，请等待投递或检查项目工作目录。";
  if (requireAcknowledgement && basis.requiresAcknowledgement)
    return "正式需求依据已变化，请由项目开发成员核对后再定版。";
}
