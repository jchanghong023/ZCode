import { createServiceLogger, diagnosticError, setServiceLogVersion } from "@zcode/services/logger";
import { expect, it } from "bun:test";
import { diagnosticOperationId } from "../../../packages/server/src/diagnostic-operation.js";

it("默认告警能区分执行限流，同时不落依赖返回的地址或凭据", () => {
  const lines: unknown[][] = [];
  const collect = (...args: unknown[]) => lines.push(args);
  const logger = createServiceLogger("test-operation", {
    sink: { log: collect, warn: collect, error: collect },
    isDebugEnabled: false,
  });
  const secret = "test-secret-should-not-be-logged";
  const url = "https://private.example.test/provider";
  const error = Object.assign(new Error(`HTTP 429 response from ${url}, api_key=${secret}`), {
    name: `error-${secret}`,
    code: `code-${secret}`,
  });
  setServiceLogVersion("aireq/1.2.3 omp-sdk/test");
  logger.debug(undefined, error);
  logger.warn(undefined, "operation failed", { stage: "execute", error: diagnosticError(error) });

  expect(lines).toHaveLength(1);
  expect(lines[0]?.[0]).toContain("[test-operation][version:aireq/1.2.3 omp-sdk/test]");
  expect(lines[0]?.[2]).toMatchObject({
    stage: "execute",
    error: { code: "429", reason: "rate-limited" },
  });
  const stored = JSON.stringify(lines);
  expect(stored).not.toContain(secret);
  expect(stored).not.toContain(url);
});

it("能从业务包装中保留文件失败原因，不把源路径作为原因", () => {
  const error = new Error("项目文件不可用", {
    cause: new Error("write failed", {
      cause: Object.assign(new Error("write on F:/private/work/document"), { code: "ENOSPC" }),
    }),
  });
  const snapshot = diagnosticError(error);
  expect(snapshot).toMatchObject({ causeCode: "ENOSPC", causeReason: "no-space-left" });
  expect(JSON.stringify(snapshot)).not.toContain("private/work");
});

it("不透明指纹可在日志之间关联，且不存留任意原始操作标识", () => {
  const id = "private user input that is not a uuid";
  const projected = diagnosticOperationId(id);
  expect(projected).toMatch(/^id-[a-f0-9]{24}$/);
  expect(diagnosticOperationId(id)).toBe(projected);
  expect(diagnosticOperationId(`${id} extra`)).not.toBe(projected);
  expect(diagnosticOperationId("9efb220c-34db-4ea3-9647-38a019e8df51")).toBe(
    "9efb220c-34db-4ea3-9647-38a019e8df51",
  );
});
