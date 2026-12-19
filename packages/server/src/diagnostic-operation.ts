import { createHash } from "node:crypto";

/** 任意业务标识保持跨日志可关联，但不保留其可读原文。 */
export function diagnosticOperationId(value: string | undefined): string | undefined {
  if (!value) return;
  if (/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(value)) return value;
  return `id-${createHash("sha256").update(value).digest("hex").slice(0, 24)}`;
}
