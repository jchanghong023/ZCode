/**
 * aireq-service 模块清单（architecture-governance managed 模块）。
 * 层：adapters。修改 requires 时同步更新 architecture-policy.yaml（检查器会校验两者一致）。
 */
export const aireqServiceModule = {
  id: "aireq-service",
  requires: ["aireq-contract", "services", "shared", "rpc", "server", "server-diagnostic-id"],
  provides: ["aireq-service"],
  publicEntrypoints: ["contract.ts", "discussion-service.ts", "http.ts", "team-models.ts"],
} as const;
