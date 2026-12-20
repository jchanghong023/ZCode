/**
 * browser-employee-entry 模块清单（architecture-governance managed 模块）。
 * 层：app。修改 requires 时同步更新 architecture-policy.yaml（检查器会校验两者一致）。
 */
export const browserEmployeeEntryModule = {
  id: "browser-employee-entry",
  requires: ["ui", "shared"],
  provides: ["browser-employee-entry"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
