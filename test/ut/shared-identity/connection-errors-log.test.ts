import { describe, expect, it } from "bun:test";
import { normalizeRemoteConnectionError } from "../../../packages/shared/src/source-server/connectionErrors.js";
import {
  remoteConnectionFailureLogLevel,
  sanitizeRemoteConnectionLog,
} from "../../../packages/shared/src/source-server/connectionLog.js";
import {
  isPublicZCodeErrorCode,
  PUBLIC_ZCODE_ERROR_CODES,
  publicZCodeErrorCodeSchema,
} from "../../../packages/shared/src/source-server/errorCodes.js";

function coded(message: string, extra: Record<string, unknown>): Error {
  return Object.assign(new Error(message), extra);
}

describe("normalizeRemoteConnectionError system codes", () => {
  it.each([
    ["ECONNREFUSED", "remote-host-unreachable"],
    ["EHOSTUNREACH", "remote-host-unreachable"],
    ["ENETUNREACH", "remote-host-unreachable"],
    ["ECONNRESET", "remote-host-unreachable"],
    ["ETIMEDOUT", "remote-connection-timeout"],
    ["ENOTFOUND", "remote-host-not-found"],
    ["EAI_AGAIN", "remote-host-not-found"],
    ["ENOSPC", "remote-space-insufficient"],
    ["EACCES", "remote-permission-denied"],
    ["EPERM", "remote-permission-denied"],
    ["ABORT_ERR", "remote-connection-canceled"],
    ["ERR_SSH_HOST_KEY_MISMATCH", "remote-host-key-changed"],
  ] as const)("maps %s to %s", (systemCode, expected) => {
    expect(normalizeRemoteConnectionError(coded("boom", { code: systemCode })).code).toBe(expected);
  });

  it("maps an AbortError name to canceled", () => {
    const error = new Error("aborted");
    error.name = "AbortError";
    expect(normalizeRemoteConnectionError(error).code).toBe("remote-connection-canceled");
  });
});

describe("normalizeRemoteConnectionError message classification", () => {
  it.each([
    ["all configured authentication methods failed", "remote-authentication-failed"],
    ["Authentication failed for host", "remote-authentication-failed"],
    ["SSH 认证失败", "remote-authentication-failed"],
    ["connect ECONNREFUSED 127.0.0.1:22", "remote-host-unreachable"],
    ["Connection reset by peer ECONNRESET", "remote-host-unreachable"],
    ["connection refused", "remote-host-unreachable"],
    ["no route to host", "remote-host-unreachable"],
    ["request timed out after 30s", "remote-connection-timeout"],
    ["ETIMEDOUT during handshake", "remote-connection-timeout"],
    ["getaddrinfo ENOTFOUND example.invalid", "remote-host-not-found"],
    ["could not resolve hostname example.invalid", "remote-host-not-found"],
    ["write failed: no space left on device", "remote-space-insufficient"],
    ["open failed: permission denied", "remote-permission-denied"],
    ["read-only file system", "remote-permission-denied"],
    ["REMOTE HOST IDENTIFICATION HAS CHANGED!", "remote-host-key-changed"],
    ["Host key verification failed.", "remote-host-key-changed"],
  ] as const)("classifies %j as %s", (message, expected) => {
    expect(normalizeRemoteConnectionError(new Error(message)).code).toBe(expected);
  });

  it("does not guess host-key change from generic handshake/auth failures", () => {
    expect(normalizeRemoteConnectionError(new Error("handshake failed")).code).toBe(
      "remote-connection-unknown",
    );
    expect(
      normalizeRemoteConnectionError(new Error("authentication handshake incomplete")).code,
    ).toBe("remote-connection-unknown");
    // host-key phrase needs the exact ssh wording, not a bare "host key" mention
    expect(normalizeRemoteConnectionError(new Error("host key mismatch")).code).toBe(
      "remote-connection-unknown",
    );
  });

  it("falls back to unknown without a phase, and to the phase code with a message", () => {
    expect(normalizeRemoteConnectionError(new Error("mystery"))).toEqual({
      code: "remote-connection-unknown",
      message: "mystery",
    });
    expect(normalizeRemoteConnectionError(new Error("mystery"), "download")).toEqual({
      code: "remote-download-failed",
      message: "mystery",
    });
    expect(normalizeRemoteConnectionError(new Error("mystery"), "upload").code).toBe(
      "remote-upload-failed",
    );
    expect(normalizeRemoteConnectionError(new Error("mystery"), "preflight").code).toBe(
      "remote-preflight-failed",
    );
    for (const phase of ["extract", "verify-archive", "verify", "restart", "install"]) {
      expect(normalizeRemoteConnectionError(new Error("mystery"), phase).code).toBe(
        "remote-install-failed",
      );
    }
  });

  it("does not apply the phase fallback to a message-less error", () => {
    expect(normalizeRemoteConnectionError(new Error(""), "download")).toEqual({
      code: "remote-connection-unknown",
      message: "Remote connection failed",
    });
    expect(normalizeRemoteConnectionError(new Error("   "), "download").code).toBe(
      "remote-connection-unknown",
    );
  });

  it("system and message classification win over the phase fallback", () => {
    expect(normalizeRemoteConnectionError(coded("boom", { code: "ENOSPC" }), "download").code).toBe(
      "remote-space-insufficient",
    );
    expect(normalizeRemoteConnectionError(new Error("timed out"), "install").code).toBe(
      "remote-connection-timeout",
    );
  });
});

describe("normalizeRemoteConnectionError explicit codes and nesting", () => {
  it("returns a confirmed explicit domain code immediately, preserving retryable", () => {
    const failure = normalizeRemoteConnectionError(
      coded("auth failed", { code: "remote-authentication-failed", retryable: true }),
    );
    expect(failure).toEqual({
      code: "remote-authentication-failed",
      message: "auth failed",
      retryable: true,
    });
  });

  it("does not let an unrecognized inner cause overwrite a confirmed outer domain code", () => {
    const failure = normalizeRemoteConnectionError(
      coded("auth failed", {
        code: "remote-authentication-failed",
        cause: new Error("weird inner"),
      }),
    );
    expect(failure.code).toBe("remote-authentication-failed");
  });

  it("keeps a non-boolean retryable out of the result", () => {
    const failure = normalizeRemoteConnectionError(
      coded("auth failed", { code: "remote-authentication-failed", retryable: "yes" }),
    );
    expect(failure).not.toHaveProperty("retryable");
  });

  it("still searches children when the explicit code is only a phase code", () => {
    const failure = normalizeRemoteConnectionError(
      coded("download failed", {
        code: "remote-download-failed",
        cause: coded("disk full", { code: "ENOSPC" }),
      }),
    );
    expect(failure.code).toBe("remote-space-insufficient");
    // outer message wins for display when present
    expect(failure.message).toBe("download failed");
  });

  it("keeps its own phase code when no child resolves", () => {
    const failure = normalizeRemoteConnectionError(
      coded("download failed", { code: "remote-download-failed", cause: new Error("???") }),
    );
    expect(failure.code).toBe("remote-download-failed");
  });

  it("unwraps cause / error / AggregateError.errors children", () => {
    const viaCause = new Error("wrap", { cause: coded("inner", { code: "ETIMEDOUT" }) });
    expect(normalizeRemoteConnectionError(viaCause)).toEqual({
      code: "remote-connection-timeout",
      message: "wrap",
    });

    const viaErrorProp = { message: "outer", error: coded("inner", { code: "EACCES" }) };
    expect(normalizeRemoteConnectionError(viaErrorProp).code).toBe("remote-permission-denied");

    const aggregate = new AggregateError([new Error("noise"), coded("t", { code: "EAI_AGAIN" })]);
    expect(normalizeRemoteConnectionError(aggregate).code).toBe("remote-host-not-found");
  });

  it("falls back to the nested message when the outer message is empty", () => {
    const failure = normalizeRemoteConnectionError(
      coded("", { cause: coded("inner reason", { code: "ECONNREFUSED" }) }),
    );
    expect(failure).toEqual({ code: "remote-host-unreachable", message: "inner reason" });
  });

  it("survives cyclic causes without hanging", () => {
    const cyclic: Record<string, unknown> = { message: "loop", code: "ELOOPX" };
    cyclic.cause = cyclic;
    expect(normalizeRemoteConnectionError(cyclic, "upload")).toEqual({
      code: "remote-upload-failed",
      message: "loop",
    });
    expect(normalizeRemoteConnectionError(cyclic).code).toBe("remote-connection-unknown");
  });

  it("handles empty AggregateError, strings, null and numbers without an empty message", () => {
    expect(normalizeRemoteConnectionError(new AggregateError([], ""))).toEqual({
      code: "remote-connection-unknown",
      message: "Remote connection failed",
    });
    expect(normalizeRemoteConnectionError("connection refused")).toEqual({
      code: "remote-host-unreachable",
      message: "connection refused",
    });
    expect(normalizeRemoteConnectionError(null).message).toBe("Remote connection failed");
    expect(normalizeRemoteConnectionError(42).code).toBe("remote-connection-unknown");
    expect(normalizeRemoteConnectionError(undefined, "preflight").code).toBe(
      "remote-connection-unknown",
    );
  });

  it("sanitizes secrets and paths out of the returned message", () => {
    const failure = normalizeRemoteConnectionError(
      coded("failed at /Users/alice/proj with password=hunter2", { code: "ECONNREFUSED" }),
    );
    expect(failure.message).not.toContain("alice");
    expect(failure.message).not.toContain("hunter2");
    expect(failure.message).toContain("[redacted-path]");
    expect(failure.message).toContain("[redacted]");
  });
});

describe("public error codes", () => {
  it("accepts every listed code and rejects others / non-strings", () => {
    for (const code of PUBLIC_ZCODE_ERROR_CODES) {
      expect(isPublicZCodeErrorCode(code)).toBe(true);
      expect(publicZCodeErrorCodeSchema.safeParse(code).success).toBe(true);
    }
    expect(isPublicZCodeErrorCode("remote-nope")).toBe(false);
    expect(isPublicZCodeErrorCode("")).toBe(false);
    expect(isPublicZCodeErrorCode(undefined)).toBe(false);
    expect(isPublicZCodeErrorCode(null)).toBe(false);
    expect(isPublicZCodeErrorCode(22)).toBe(false);
    expect(publicZCodeErrorCodeSchema.safeParse("remote-nope").success).toBe(false);
  });

  it("has no duplicate codes", () => {
    expect(new Set(PUBLIC_ZCODE_ERROR_CODES).size).toBe(PUBLIC_ZCODE_ERROR_CODES.length);
  });
});

describe("sanitizeRemoteConnectionLog secrets", () => {
  it("redacts a known secret only as a whole token, so substrings survive", () => {
    expect(sanitizeRemoteConnectionLog("the dev device is ready", ["dev"])).toBe(
      "the [redacted] device is ready",
    );
    expect(sanitizeRemoteConnectionLog("code=dev1 and dev", ["dev"])).toBe(
      "code=dev1 and [redacted]",
    );
    // non-ASCII neighbours count as boundaries
    expect(sanitizeRemoteConnectionLog("密码dev。", ["dev"])).toBe("密码[redacted]。");
  });

  it("redacts longer secrets first and ignores empty secrets", () => {
    expect(sanitizeRemoteConnectionLog("tok-abcdef tok", ["tok", "tok-abcdef", ""])).toBe(
      "[redacted] [redacted]",
    );
  });

  it("redacts bearer/basic tokens but preserves the scheme word", () => {
    expect(sanitizeRemoteConnectionLog("Authorization: Bearer abc.def-123 rejected")).toBe(
      "Authorization: [redacted]",
    );
    expect(sanitizeRemoteConnectionLog("sent Basic dXNlcjpwYXNz ok")).toBe(
      "sent Basic [redacted] ok",
    );
  });

  it("redacts unquoted authorization/cookie headers to end of line", () => {
    expect(sanitizeRemoteConnectionLog("Cookie: session=abc; other=def\nnext line")).toBe(
      "Cookie: [redacted]\nnext line",
    );
  });

  it("redacts quoted authorization/cookie values and keeps following structure", () => {
    expect(sanitizeRemoteConnectionLog('{"authorization": "s3cr3t", "ok": true}')).toBe(
      '{"authorization": [redacted], "ok": true}',
    );
    expect(sanitizeRemoteConnectionLog("'set-cookie': 'a=b; c=d'")).toBe(
      "'set-cookie': [redacted]",
    );
  });

  it("redacts credential-looking fields", () => {
    const out = sanitizeRemoteConnectionLog(
      'api_key=abc123 token: "t-1" password=hunter2 credentialRef=ref-9 serverId="srv-1"',
    );
    expect(out).not.toContain("abc123");
    expect(out).not.toContain("t-1");
    expect(out).not.toContain("hunter2");
    expect(out).not.toContain("ref-9");
    expect(out).not.toContain("srv-1");
    expect(out).toContain("[redacted]");
  });

  it("redacts private key blocks entirely", () => {
    const pem =
      "start\n-----BEGIN OPENSSH PRIVATE KEY-----\nabc\ndef\n-----END OPENSSH PRIVATE KEY-----\nend";
    expect(sanitizeRemoteConnectionLog(pem)).toBe("start\n[redacted]\nend");
  });

  it("redacts bare UUIDs", () => {
    expect(sanitizeRemoteConnectionLog("id 550e8400-e29b-41d4-a716-446655440000 done")).toBe(
      "id [redacted] done",
    );
  });
});

describe("sanitizeRemoteConnectionLog urls, paths and control sequences", () => {
  it("redacts whole urls including daemon schemes, keeping the prose after them", () => {
    expect(sanitizeRemoteConnectionLog("see https://user:pass@h.test/x?token=1 for details")).toBe(
      "see [redacted-url] for details",
    );
    expect(
      sanitizeRemoteConnectionLog("unix:///var/run/docker.sock Is the docker daemon running?"),
    ).toBe("[redacted-url] Is the docker daemon running?");
    expect(sanitizeRemoteConnectionLog("npipe:////./pipe/docker_engine failed")).toBe(
      "[redacted-url] failed",
    );
  });

  it("redacts quoted paths exactly and keeps following text", () => {
    expect(sanitizeRemoteConnectionLog('open "/Users/alice/my proj/file.ts" failed')).toBe(
      "open [redacted-path] failed",
    );
    expect(sanitizeRemoteConnectionLog("open 'C:\\Users\\alice\\f.txt' failed")).toBe(
      "open [redacted-path] failed",
    );
  });

  it("redacts unquoted unix paths conservatively to end of line", () => {
    expect(sanitizeRemoteConnectionLog("failed at /home/alice/project and more text")).toBe(
      "failed at [redacted-path]",
    );
  });

  it("keeps recognized diagnostic suffixes after an unquoted windows path", () => {
    expect(
      sanitizeRemoteConnectionLog("C:\\Users\\alice\\sock: connect: no such file or directory"),
    ).toContain(": connect: no such file or directory");
    expect(
      sanitizeRemoteConnectionLog("C:\\Users\\alice\\sock: connect: no such file or directory"),
    ).not.toContain("alice");
  });

  it("keeps the glibc version symbol after a bare library path", () => {
    const out = sanitizeRemoteConnectionLog(
      "/lib/libc.so.6: version `GLIBC_2.28' not found (required by /opt/app/bin)",
    );
    expect(out).toContain(": version `GLIBC_2.28'");
    expect(out).not.toContain("/opt/app/bin");
  });

  it("strips ANSI escape sequences and trims", () => {
    expect(sanitizeRemoteConnectionLog("  [31mred[0m alert  ")).toBe("red alert");
  });

  it("leaves ordinary prose untouched", () => {
    expect(sanitizeRemoteConnectionLog("deployment finished, 3 files written")).toBe(
      "deployment finished, 3 files written",
    );
  });
});

describe("remoteConnectionFailureLogLevel", () => {
  it.each([
    "source-server-install-required",
    "source-server-update-in-progress",
    "remote-connection-canceled",
    "remote-bind-canceled",
  ])("logs %s as info (a waiting point, not a failure)", (code) => {
    expect(remoteConnectionFailureLogLevel(code)).toBe("info");
  });

  it.each(["remote-host-unreachable", "remote-authentication-failed", "anything-else", ""])(
    "logs %j as error",
    (code) => {
      expect(remoteConnectionFailureLogLevel(code)).toBe("error");
    },
  );
});
