import { describe, expect, it } from "bun:test";
import {
  attachmentRefSchema,
  isMarkdownAttachment,
} from "../../../packages/shared/src/zcode-protocol-v4/attachment-ref.js";
import {
  ZCODE_ATTACHMENT_FAULT_CODES,
  ZCodeAttachmentFaultError,
  isZCodeAttachmentFaultCode,
  readZCodeAttachmentFaultCode,
} from "../../../packages/shared/src/zcode-protocol-v4/attachment-faults.js";
import { sharedContextRefSchema } from "../../../packages/shared/src/zcode-protocol-v4/shared-context-ref.js";
import { sharedContextImportStateSchema } from "../../../packages/shared/src/zcode-protocol-v4/shared-context-import.js";
import {
  cuaPermissionObservationSchema,
  cuaRequestAccessStatusSchema,
  requiredCuaPermissionsForRequestAccessStatus,
} from "../../../packages/shared/src/zcode-protocol-v4/cuaPermission.js";
import { submissionModeSchema } from "../../../packages/shared/src/zcode-protocol-v4/submission.js";
import {
  roleModelsSchema,
  sessionConfigStateSchema,
} from "../../../packages/shared/src/zcode-protocol-v4/session-config.js";
import { createSessionRequestedConfigSchema } from "../../../packages/shared/src/zcode-protocol-v4/create-session-config.js";
import { stableForkTargetSchema } from "../../../packages/shared/src/zcode-protocol-v4/fork.js";
import {
  zcodeBrowserAmbientContextSchema,
  zcodeProtocolMcpServerSchema,
} from "../../../packages/shared/src/zcode-protocol-v4/command-runtime-context.js";
import { conversationRowTargetSchema } from "../../../packages/shared/src/zcode-protocol-v4/core.js";
import { permissionGrantMode } from "../../../packages/shared/src/zcode-protocol-v4/snapshot.js";

describe("attachmentRefSchema / isMarkdownAttachment", () => {
  const valid = { ref: "r1", fileName: "a.md", mime: "text/markdown", bytes: 12 };

  it("accepts a minimal ref and rejects extra keys / negative messageCount", () => {
    expect(attachmentRefSchema.parse(valid)).toEqual(valid);
    expect(attachmentRefSchema.safeParse({ ...valid, extra: 1 }).success).toBe(false);
    expect(attachmentRefSchema.safeParse({ ...valid, messageCount: -1 }).success).toBe(false);
    expect(attachmentRefSchema.safeParse({ ...valid, messageCount: 1.5 }).success).toBe(false);
    expect(attachmentRefSchema.safeParse({ ...valid, bytes: -1 }).success).toBe(true);
  });

  it("markdown by mime regardless of name, case/params insensitive", () => {
    expect(isMarkdownAttachment({ mime: "text/markdown", fileName: "x.txt" })).toBe(true);
    expect(isMarkdownAttachment({ mime: "Text/Markdown; charset=utf-8", fileName: "x" })).toBe(
      true,
    );
    expect(isMarkdownAttachment({ mime: " text/plain ", fileName: "a.MD" })).toBe(true);
  });

  it("falls back to .md suffix only for plain/octet-stream, not other mimes", () => {
    expect(isMarkdownAttachment({ mime: "application/octet-stream", fileName: "a.md" })).toBe(true);
    expect(isMarkdownAttachment({ mime: "application/pdf", fileName: "a.md" })).toBe(false);
    expect(isMarkdownAttachment({ mime: "text/plain", fileName: "a.markdown" })).toBe(false);
    expect(isMarkdownAttachment({ mime: "text/plain", fileName: "a.md.bak" })).toBe(false);
    expect(isMarkdownAttachment({ mime: "", fileName: "a.md" })).toBe(false);
  });
});

describe("attachment fault codes", () => {
  it("recognises exactly the declared codes", () => {
    for (const code of Object.values(ZCODE_ATTACHMENT_FAULT_CODES)) {
      expect(isZCodeAttachmentFaultCode(code)).toBe(true);
    }
    for (const bad of ["", "fault.attachment.unknown", 42, null, undefined, {}]) {
      expect(isZCodeAttachmentFaultCode(bad)).toBe(false);
    }
  });

  it("error class defaults message to the code and preserves cause only when given", () => {
    const plain = new ZCodeAttachmentFaultError("fault.attachment.previewTooLarge");
    expect(plain).toBeInstanceOf(Error);
    expect(plain.name).toBe("ZCodeAttachmentFaultError");
    expect(plain.code).toBe("fault.attachment.previewTooLarge");
    expect(plain.message).toBe("fault.attachment.previewTooLarge");
    expect(plain.cause).toBeUndefined();

    const cause = new Error("boom");
    const wrapped = new ZCodeAttachmentFaultError("fault.attachment.shareStatNotFound", {
      cause,
      message: "gone",
    });
    expect(wrapped.message).toBe("gone");
    expect(wrapped.cause).toBe(cause);
  });

  it("readZCodeAttachmentFaultCode priority: code > data.code > exact message", () => {
    const a = ZCODE_ATTACHMENT_FAULT_CODES.previewTooLarge;
    const b = ZCODE_ATTACHMENT_FAULT_CODES.statNotFile;
    expect(readZCodeAttachmentFaultCode({ code: a, data: { code: b } })).toBe(a);
    expect(readZCodeAttachmentFaultCode({ code: "nope", data: { code: b } })).toBe(b);
    expect(readZCodeAttachmentFaultCode(new Error(a))).toBe(a);
    expect(readZCodeAttachmentFaultCode(new ZCodeAttachmentFaultError(b))).toBe(b);
  });

  it("does not fuzzy-match wrapped messages and ignores non-objects", () => {
    expect(readZCodeAttachmentFaultCode(new Error("wrap: fault.attachment.previewTooLarge!"))).toBe(
      undefined,
    );
    expect(readZCodeAttachmentFaultCode("fault.attachment.previewTooLarge")).toBe(undefined);
    expect(readZCodeAttachmentFaultCode(null)).toBe(undefined);
    expect(readZCodeAttachmentFaultCode({ data: "x" })).toBe(undefined);
    expect(readZCodeAttachmentFaultCode({ data: { code: 7 } })).toBe(undefined);
  });
});

describe("shared context refs and import state", () => {
  it("ref requires literal kind and trimmed non-empty id, strict", () => {
    expect(
      sharedContextRefSchema.parse({ kind: "shared_context_import", context_id: " c1 " }),
    ).toEqual({
      kind: "shared_context_import",
      context_id: "c1",
    });
    expect(sharedContextRefSchema.safeParse({ kind: "other", context_id: "c1" }).success).toBe(
      false,
    );
    expect(
      sharedContextRefSchema.safeParse({ kind: "shared_context_import", context_id: "  " }).success,
    ).toBe(false);
    expect(
      sharedContextRefSchema.safeParse({ kind: "shared_context_import", context_id: "c1", x: 1 })
        .success,
    ).toBe(false);
  });

  it("import v2 requires canonical /cn/share/<code> https/http URL without query/hash", () => {
    const v2 = {
      contextId: "c1",
      title: "T",
      shareUrl: "https://zcode.example/cn/share/abc123",
      status: "attached",
    };
    expect(sharedContextImportStateSchema.parse(v2)).toEqual(v2);
    expect(
      sharedContextImportStateSchema.safeParse({ ...v2, shareUrl: "http://h/cn/share/x" }).success,
    ).toBe(true);
    for (const url of [
      "https://h/share/abc",
      "https://h/cn/share/abc?x=1",
      "https://h/cn/share/abc#frag",
      "https://h/cn/share/",
      "https://h/cn/share/a/b",
      "ftp://h/cn/share/abc",
      "not a url",
    ]) {
      expect(sharedContextImportStateSchema.safeParse({ ...v2, shareUrl: url }).success, url).toBe(
        false,
      );
    }
    expect(sharedContextImportStateSchema.safeParse({ ...v2, status: "done" }).success).toBe(false);
  });

  it("legacy title-only state still parses (but not with extra keys)", () => {
    expect(sharedContextImportStateSchema.parse({ title: "Old" })).toEqual({ title: "Old" });
    expect(
      sharedContextImportStateSchema.safeParse({ title: "Old", status: "attached" }).success,
    ).toBe(false);
    expect(sharedContextImportStateSchema.safeParse({ title: " " }).success).toBe(false);
  });
});

describe("cua permissions", () => {
  const status = {
    schemaVersion: 1,
    platform: "darwin",
    grantOwner: "owner",
    accessibility: "granted",
    screenRecording: "granted",
  } as const;

  it("maps only denied/stale accessibility and denied screen recording", () => {
    expect(requiredCuaPermissionsForRequestAccessStatus(status)).toEqual([]);
    expect(
      requiredCuaPermissionsForRequestAccessStatus({ ...status, accessibility: "stale" }),
    ).toEqual(["accessibility"]);
    expect(
      requiredCuaPermissionsForRequestAccessStatus({
        ...status,
        accessibility: "denied",
        screenRecording: "unknown",
      }),
    ).toEqual(["accessibility"]);
    expect(
      requiredCuaPermissionsForRequestAccessStatus({
        ...status,
        accessibility: "denied",
        screenRecording: "denied",
      }),
    ).toEqual(["accessibility", "screen_recording"]);
  });

  it("schema is strict, darwin-only, version-locked; observation needs ids", () => {
    expect(cuaRequestAccessStatusSchema.parse(status)).toEqual(status);
    expect(cuaRequestAccessStatusSchema.safeParse({ ...status, platform: "win32" }).success).toBe(
      false,
    );
    expect(cuaRequestAccessStatusSchema.safeParse({ ...status, schemaVersion: 2 }).success).toBe(
      false,
    );
    expect(cuaRequestAccessStatusSchema.safeParse({ ...status, extra: 1 }).success).toBe(false);
    const obs = {
      schemaVersion: 1,
      eventId: "e1",
      eventSeq: 0,
      occurredAt: 5,
      sessionId: "s1",
      toolCallId: "t1",
      permissionStatus: status,
    };
    expect(cuaPermissionObservationSchema.parse(obs)).toEqual<typeof obs>(obs);
    expect(cuaPermissionObservationSchema.safeParse({ ...obs, eventSeq: -1 }).success).toBe(false);
    expect(cuaPermissionObservationSchema.safeParse({ ...obs, sessionId: "" }).success).toBe(false);
  });
});

describe("session config schemas", () => {
  it("submission modes are the five user-selectable values (auto excluded)", () => {
    for (const m of ["build", "edit", "plan", "yolo", "guarded"]) {
      expect(submissionModeSchema.parse(m)).toBe<typeof m>(m);
    }
    expect(submissionModeSchema.safeParse("auto").success).toBe(false);
  });

  it("roleModels bounds keys and values", () => {
    expect(roleModelsSchema.parse({ planner: "abc" })).toEqual({ planner: "abc" });
    expect(roleModelsSchema.safeParse({ planner: "ab" }).success).toBe(false);
    expect(roleModelsSchema.safeParse({ "": "abcdef" }).success).toBe(false);
    expect(roleModelsSchema.safeParse({ planner: "x".repeat(321) }).success).toBe(false);
  });

  it("snapshot config defaults thoughtLevels/mode but create-request does not invent mode", () => {
    const snap = sessionConfigStateSchema.parse({
      provider: "p",
      model: "m",
      thought: "t",
      followupMode: "queue",
    });
    expect(snap.thoughtLevels).toEqual([]);
    expect(snap.mode).toBe("build");
    const req = createSessionRequestedConfigSchema.parse({});
    expect(req).toEqual({});
    expect("mode" in req).toBe(false);
    expect(createSessionRequestedConfigSchema.strict().safeParse({ mode: "yolo" }).success).toBe(
      true,
    );
  });

  it("permissionGrantMode maps only the two committed option ids", () => {
    expect(permissionGrantMode("allowAndSwitchGuarded")).toBe("guarded");
    expect(permissionGrantMode("fullAccess")).toBe("yolo");
    expect(permissionGrantMode("allowOnce")).toBeUndefined();
    expect(permissionGrantMode(undefined)).toBeUndefined();
  });
});

describe("fork / row target", () => {
  it("stable fork target requires boundary to be the last ordered message", () => {
    const ok = {
      productTurnId: "pt1",
      transcriptTurnId: "tt1",
      orderedMessageIds: ["m1", "m2"],
      boundaryMessageId: "m2",
    };
    expect(stableForkTargetSchema.parse(ok)).toEqual(ok);
    expect(stableForkTargetSchema.safeParse({ ...ok, boundaryMessageId: "m1" }).success).toBe(
      false,
    );
    expect(stableForkTargetSchema.safeParse({ ...ok, orderedMessageIds: [] }).success).toBe(false);
    expect(stableForkTargetSchema.safeParse({ ...ok, productTurnId: "" }).success).toBe(false);
  });

  it("row target trims entityId and requires non-negative integer rowId", () => {
    expect(conversationRowTargetSchema.parse({ rowId: 0, entityId: " e1 " })).toEqual({
      rowId: 0,
      entityId: "e1",
    });
    expect(conversationRowTargetSchema.safeParse({ rowId: -1, entityId: "e" }).success).toBe(false);
    expect(conversationRowTargetSchema.safeParse({ rowId: 1.5, entityId: "e" }).success).toBe(
      false,
    );
    expect(conversationRowTargetSchema.safeParse({ rowId: 1, entityId: " " }).success).toBe(false);
  });
});

describe("MCP server + browser ambient schemas", () => {
  const stdio = { name: "fs", command: "npx", args: [], env: [] };
  const remote = { name: "r", type: "http", url: "https://x.example/mcp", headers: [] };

  it("accepts stdio and http/sse servers, trims names", () => {
    expect(zcodeProtocolMcpServerSchema.parse(stdio)).toEqual(stdio);
    expect(zcodeProtocolMcpServerSchema.parse(remote)).toEqual<typeof remote>(remote);
    expect(zcodeProtocolMcpServerSchema.parse({ ...stdio, name: " fs " })).toEqual({
      ...stdio,
      name: "fs",
    });
    expect(
      zcodeProtocolMcpServerSchema.safeParse({
        ...remote,
        oauth: { type: "client_credentials", clientId: "i", clientSecret: "s" },
      }).success,
    ).toBe(true);
    expect(
      zcodeProtocolMcpServerSchema.safeParse({ ...remote, oauth: { type: "authorization_code" } })
        .success,
    ).toBe(true);
  });

  it("rejects mixed shapes, extra keys, bad timeout/scope/oauth", () => {
    expect(zcodeProtocolMcpServerSchema.safeParse({ ...stdio, url: "https://x" }).success).toBe(
      false,
    );
    expect(zcodeProtocolMcpServerSchema.safeParse({ ...stdio, timeoutMs: 0 }).success).toBe(false);
    expect(zcodeProtocolMcpServerSchema.safeParse({ ...stdio, scope: "global" }).success).toBe(
      false,
    );
    expect(zcodeProtocolMcpServerSchema.safeParse({ ...remote, type: "ws" }).success).toBe(false);
    expect(
      zcodeProtocolMcpServerSchema.safeParse({
        ...remote,
        oauth: { type: "client_credentials", clientId: "i" },
      }).success,
    ).toBe(false);
    expect(
      zcodeProtocolMcpServerSchema.safeParse({ ...stdio, env: [{ name: " ", value: "v" }] })
        .success,
    ).toBe(false);
    expect(zcodeProtocolMcpServerSchema.safeParse({ ...stdio, args: [1] }).success).toBe(false);
  });

  it("browser ambient is bounded and strict", () => {
    expect(zcodeBrowserAmbientContextSchema.parse({ tabCount: 1 })).toEqual({ tabCount: 1 });
    expect(
      zcodeBrowserAmbientContextSchema.parse({ tabCount: 100, currentUrl: " https://a " }),
    ).toEqual({
      tabCount: 100,
      currentUrl: "https://a",
    });
    expect(zcodeBrowserAmbientContextSchema.safeParse({ tabCount: 0 }).success).toBe(false);
    expect(zcodeBrowserAmbientContextSchema.safeParse({ tabCount: 101 }).success).toBe(false);
    expect(zcodeBrowserAmbientContextSchema.safeParse({ tabCount: 1.5 }).success).toBe(false);
    expect(
      zcodeBrowserAmbientContextSchema.safeParse({ tabCount: 1, currentUrl: "x".repeat(4097) })
        .success,
    ).toBe(false);
    expect(
      zcodeBrowserAmbientContextSchema.safeParse({ tabCount: 1, body: "secret" }).success,
    ).toBe(false);
  });
});
