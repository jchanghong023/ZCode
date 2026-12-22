import { describe, expect, it } from "bun:test";
import { formatUserFacingError } from "../../../packages/ui/src/lib/errorMessage.js";
import { normalizeZCodeUiError } from "../../../packages/ui/src/lib/zcodeUiError.js";
import {
  getProviderBusinessErrorMessageId,
  isProviderBusinessErrorCode,
  isSuspiciousEmptyModelResultMessage,
  resolveOffPeakTicketExpiredBusinessCode,
  SUSPICIOUS_EMPTY_MODEL_RESULT_MESSAGE,
} from "../../../packages/ui/src/lib/providerBusinessError.js";
import { isProviderNotReadyError } from "../../../packages/ui/src/lib/chatPrepareError.js";
import {
  createRemoteWorkspaceDisconnectedError,
  getRemoteConnectionFailureCode,
  isRemoteWorkspaceDisconnectedError,
  REMOTE_WORKSPACE_DISCONNECTED_ERROR_CODE,
} from "../../../packages/ui/src/lib/remoteWorkspaceServiceError.js";
import {
  MissingInlinePdfContentError,
  OversizedInlineImageAttachmentError,
  OversizedInlinePdfAttachmentError,
  OversizedInlineVideoAttachmentError,
} from "../../../packages/ui/src/lib/chatAttachmentErrors.js";

describe("formatUserFacingError", () => {
  const fb = "fallback-text";
  it("maps known codes and hides unknown internals", () => {
    expect(
      formatUserFacingError({ code: "SEND_FAILED", message: "db exploded at /secret" }, fb),
    ).toBe("发送失败，请稍后重试。");
    expect(formatUserFacingError({ code: "ETIMEDOUT" }, fb)).toBe("请求超时，请稍后重试。");
    expect(formatUserFacingError(new Error("db exploded"), fb)).toBe(fb);
    expect(formatUserFacingError(null, fb)).toBe(fb);
    expect(formatUserFacingError(42, fb)).toBe(fb);
  });
  it("prefers reasonCode when code is absent, code wins when both present", () => {
    expect(formatUserFacingError({ reasonCode: "ECONNRESET" }, fb)).toBe(
      "连接已中断，请重新连接。",
    );
    expect(formatUserFacingError({ code: "SEND_FAILED", reasonCode: "ETIMEDOUT" }, fb)).toBe(
      "发送失败，请稍后重试。",
    );
  });
  it("passes through explicit business-rule violations verbatim", () => {
    expect(
      formatUserFacingError({ code: "BUSINESS_RULE_VIOLATION", message: "额度不足，请升级" }, fb),
    ).toBe("额度不足，请升级");
    expect(formatUserFacingError({ code: "BUSINESS_RULE_VIOLATION", message: "  " }, fb)).toBe(fb);
  });
  it("recognises codes embedded in message strings and strips Error: prefixes", () => {
    expect(formatUserFacingError(new Error("ECONNREFUSED: connect failed stack"), fb)).toBe(
      "连接暂不可用，请稍后重试。",
    );
    expect(formatUserFacingError("Error: Error: SEND_FAILED boom", fb)).toBe(
      "发送失败，请稍后重试。",
    );
    expect(formatUserFacingError("fault.command.sessionNotFound session-9", fb)).toBe(
      "会话暂不可用，请重新连接。",
    );
  });
  it("maps allowlisted native business messages and already-formatted messages", () => {
    expect(formatUserFacingError(new Error("附件不存在。"), fb)).toBe(
      "附件已不可用，请重新添加文件。",
    );
    expect(formatUserFacingError(new Error("消息未接纳。"), fb)).toBe("消息尚未发送成功，请重试。");
    expect(formatUserFacingError(new Error("发送失败，请稍后重试。"), fb)).toBe(
      "发送失败，请稍后重试。",
    );
    expect(formatUserFacingError(new Error("会话已切换，请在当前会话中重试。"), fb)).toBe(
      "会话已切换，请在当前会话中重试。",
    );
  });
  it("ignores non-string code/message fields", () => {
    expect(formatUserFacingError({ code: 500, message: 123 }, fb)).toBe(fb);
  });
});

describe("normalizeZCodeUiError", () => {
  it("prefers a specific nested message over a generic wrapper and keeps it as detail", () => {
    const e = normalizeZCodeUiError({
      code: "INTERNAL",
      message: "Internal error",
      data: { zcode: { error: { message: "provider quota exhausted", code: "1005" } } },
    });
    expect(e.message).toBe("provider quota exhausted");
    // a top-level code outranks the nested provider code in the code paths
    expect(e.code).toBe("INTERNAL");
    expect(e.detail).toBeUndefined();
    const nestedOnly = normalizeZCodeUiError({
      message: "Internal error",
      data: { zcode: { error: { message: "provider quota exhausted", code: "1005" } } },
    });
    expect(nestedOnly.code).toBe("1005");
  });
  it("falls back through options then defaults, never stringifies null", () => {
    expect(normalizeZCodeUiError(null)).toEqual({
      code: "UNKNOWN",
      message: "Internal error",
      detail: undefined,
      traceId: undefined,
      taskId: undefined,
    });
    expect(
      normalizeZCodeUiError(null, { fallbackCode: "FB", fallbackMessage: "fb msg" }).message,
    ).toBe("fb msg");
    expect(normalizeZCodeUiError(null, { fallbackCode: "FB" }).code).toBe("FB");
  });
  it("parses JSON-string errors and nested JSON in fields", () => {
    const e = normalizeZCodeUiError(
      JSON.stringify({ message: "json failure", code: "E_JSON", traceId: "t-1", taskId: "task-9" }),
    );
    expect(e.message).toBe("json failure");
    expect(e.code).toBe("E_JSON");
    expect(e.traceId).toBe("t-1");
    expect(e.taskId).toBe("task-9");
    const nested = normalizeZCodeUiError({
      message: JSON.stringify({ detail: "inner detail", code: "E_INNER" }),
    });
    expect(nested.message).toBe(JSON.stringify({ detail: "inner detail", code: "E_INNER" }));
    // codes are not mined from a JSON-encoded message string
    expect(nested.code).toBe("UNKNOWN");
  });
  it("extracts provider_code from detail ahead of outer generic code", () => {
    const e = normalizeZCodeUiError({
      code: "PROVIDER_BUSINESS_ERROR",
      message: "failed",
      detail: "upstream provider_code=3006 end",
    });
    expect(e.code).toBe("3006");
  });
  it("reads code from data.details objects and JSON strings", () => {
    expect(
      normalizeZCodeUiError({ message: "failed", data: { details: { providerCode: "1005" } } })
        .code,
    ).toBe("1005");
    expect(
      normalizeZCodeUiError({
        message: "failed",
        data: { details: JSON.stringify({ code: "2007" }) },
      }).code,
    ).toBe("2007");
  });
  it("collects underlying messages, detail and second candidate", () => {
    const e = normalizeZCodeUiError({
      message: "Turn execution failed",
      detail: "specific cause",
      underlyingErrorMessage: "socket closed",
      underlyingErrorDetail: "ECONNRESET at host",
      data: { error: { context: { providerCode: "429" } } },
    });
    expect(e.message).toBe("specific cause");
    expect(e.code).toBe("429");
    expect(e.underlyingErrorMessage).toBe("socket closed");
    expect(e.underlyingErrorDetail).toBe("ECONNRESET at host");
  });
  it("options traceId/taskId override embedded ones; attribution is schema-kept only when valid", () => {
    const base = { message: "x", traceId: "embedded", taskId: "embedded-task" };
    const e = normalizeZCodeUiError(base, { traceId: "opt", taskId: "opt-task" });
    expect(e.traceId).toBe("opt");
    expect(e.taskId).toBe("opt-task");
    const withAttr = normalizeZCodeUiError({
      message: "x",
      data: { attribution: { source: "provider", errorPhase: "response", retryable: true } },
    });
    expect(withAttr.attribution).toEqual({
      source: "provider",
      errorPhase: "response",
      retryable: true,
    });
    expect(
      normalizeZCodeUiError({ message: "x", attribution: { bogus: true } }).attribution,
    ).toBeUndefined();
  });
  it("dedupes repeated candidates and skips blank fields", () => {
    const e = normalizeZCodeUiError({ message: " same ", detail: "same", data: { message: "" } });
    expect(e.message).toBe("same");
    expect(e.detail).toBeUndefined();
  });
});

describe("provider business errors", () => {
  it("recognises documented codes and rejects unknown or empty ones", () => {
    expect(isProviderBusinessErrorCode("3106")).toBe(true);
    expect(isProviderBusinessErrorCode("429")).toBe(true);
    expect(isProviderBusinessErrorCode("9999")).toBe(false);
    expect(isProviderBusinessErrorCode(undefined)).toBe(false);
    expect(isProviderBusinessErrorCode("")).toBe(false);
    expect(getProviderBusinessErrorMessageId("1005")).toBe("zcode.error.providerBusiness.1005");
    expect(getProviderBusinessErrorMessageId("nope")).toBeUndefined();
  });
  it("resolves off-peak codes: explicit 3102/3106 win, marker message only as fallback", () => {
    expect(resolveOffPeakTicketExpiredBusinessCode(" 3102 ", undefined)).toBe("3102");
    expect(resolveOffPeakTicketExpiredBusinessCode("3106", undefined)).toBe("3106");
    expect(resolveOffPeakTicketExpiredBusinessCode("1234", "some message")).toBeUndefined();
    expect(
      resolveOffPeakTicketExpiredBusinessCode(undefined, "boom off-peak-ticket-expired boom"),
    ).toBe("off-peak-ticket-expired");
    expect(getProviderBusinessErrorMessageId("off-peak-ticket-expired")).toBe(
      "zcode.error.offPeakTicketExpired",
    );
    expect(getProviderBusinessErrorMessageId("3102")).toBe("zcode.error.providerBusiness.3102");
  });
  it("detects suspicious empty model results and falsy input", () => {
    expect(isSuspiciousEmptyModelResultMessage(SUSPICIOUS_EMPTY_MODEL_RESULT_MESSAGE)).toBe(true);
    expect(isSuspiciousEmptyModelResultMessage("prefix Model returned no text and stopped")).toBe(
      true,
    );
    expect(isSuspiciousEmptyModelResultMessage("normal text")).toBe(false);
    expect(isSuspiciousEmptyModelResultMessage(undefined)).toBe(false);
    expect(isSuspiciousEmptyModelResultMessage("")).toBe(false);
  });
});

describe("chat prepare and remote workspace errors", () => {
  it("identifies provider-not-ready errors by their structured code", () => {
    expect(isProviderNotReadyError({ code: "ZCODE_AGENT_PROVIDER_NOT_READY" })).toBe(true);
    expect(isProviderNotReadyError(new Error("other"))).toBe(false);
    expect(isProviderNotReadyError(null)).toBe(false);
  });
  it("identifies disconnected errors by string, code or exact message only", () => {
    expect(isRemoteWorkspaceDisconnectedError(REMOTE_WORKSPACE_DISCONNECTED_ERROR_CODE)).toBe(true);
    expect(isRemoteWorkspaceDisconnectedError(createRemoteWorkspaceDisconnectedError())).toBe(true);
    expect(
      isRemoteWorkspaceDisconnectedError({ message: REMOTE_WORKSPACE_DISCONNECTED_ERROR_CODE }),
    ).toBe(true);
    expect(
      isRemoteWorkspaceDisconnectedError({
        message: `x ${REMOTE_WORKSPACE_DISCONNECTED_ERROR_CODE}`,
      }),
    ).toBe(false);
    expect(isRemoteWorkspaceDisconnectedError(null)).toBe(false);
    expect(isRemoteWorkspaceDisconnectedError(REMOTE_WORKSPACE_DISCONNECTED_ERROR_CODE + "x")).toBe(
      false,
    );
  });
  it("only surfaces public structured codes as connection failures", () => {
    expect(getRemoteConnectionFailureCode(REMOTE_WORKSPACE_DISCONNECTED_ERROR_CODE)).toBe(
      REMOTE_WORKSPACE_DISCONNECTED_ERROR_CODE,
    );
    expect(getRemoteConnectionFailureCode({ code: "not-a-public-code-xyz" })).toBeUndefined();
    expect(getRemoteConnectionFailureCode("boom")).toBeUndefined();
    expect(getRemoteConnectionFailureCode(null)).toBeUndefined();
    expect(getRemoteConnectionFailureCode({ code: 42 })).toBeUndefined();
    expect(getRemoteConnectionFailureCode({ code: "remote-host-unreachable" })).toBe(
      "remote-host-unreachable",
    );
    expect(getRemoteConnectionFailureCode({ code: "ECONNREFUSED" })).toBeUndefined();
  });
});

describe("oversized attachment errors", () => {
  it("carry structured fields, stable names and kind messages", () => {
    const img = new OversizedInlineImageAttachmentError({
      filename: "a.png",
      maxSizeBytes: 10,
      sizeBytes: 20,
    });
    expect(img.name).toBe("OversizedInlineImageAttachmentError");
    expect(img.message).toBe("oversized-inline-image-attachment");
    expect(img.filename).toBe("a.png");
    expect(img.maxSizeBytes).toBe(10);
    expect(img.sizeBytes).toBe(20);
    expect(img instanceof Error).toBe(true);
    expect(
      new OversizedInlineVideoAttachmentError({ filename: "v.mp4", maxSizeBytes: 1, sizeBytes: 2 })
        .name,
    ).toBe("OversizedInlineVideoAttachmentError");
    expect(
      new OversizedInlineVideoAttachmentError({ filename: "v.mp4", maxSizeBytes: 1, sizeBytes: 2 })
        .message,
    ).toBe("oversized-inline-video-attachment");
    expect(
      new OversizedInlinePdfAttachmentError({ filename: "d.pdf", maxSizeBytes: 1, sizeBytes: 2 })
        .message,
    ).toBe("oversized-inline-pdf-attachment");
    const missing = new MissingInlinePdfContentError({ filename: "d.pdf", sizeBytes: 3 });
    expect(missing.name).toBe("MissingInlinePdfContentError");
    expect(missing.message).toBe("missing-inline-pdf-content");
    expect(missing.sizeBytes).toBe(3);
  });
});
