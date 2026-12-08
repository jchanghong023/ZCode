export const AIREQ_MATERIAL_ROOT = "docs/areq";

export function aireqIrRoot(irId: string): string {
  return `${AIREQ_MATERIAL_ROOT}/${irId}`;
}

export function aireqMaterialPath(irId: string, fileName: string, srId?: string): string {
  return `${aireqIrRoot(irId)}${srId === undefined ? "" : `/${srId}`}/${fileName}`;
}

export const AIREQ_DOCUMENT_PATHS = {
  "requirements.md": aireqMaterialPath("<ir-id>", "requirements.md"),
  "proposal.md": aireqMaterialPath("<ir-id>", "proposal.md", "<sr-id>"),
  "design.md": aireqMaterialPath("<ir-id>", "design.md", "<sr-id>"),
  "tasks.md": aireqMaterialPath("<ir-id>", "tasks.md", "<sr-id>"),
  "test-plan.md": aireqMaterialPath("<ir-id>", "test-plan.md", "<sr-id>"),
  "spec.md": aireqMaterialPath("<ir-id>", "spec.md", "<sr-id>"),
} as const;
