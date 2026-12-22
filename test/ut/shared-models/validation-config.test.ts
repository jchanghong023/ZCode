import { describe, expect, it } from "bun:test";
import {
  credentialCipherReplySchema,
  credentialCipherRequestSchema,
  credentialCiphertextSchema,
  credentialPlaintextSchema,
  credentialRecordSchema,
  dockerConnectOptionsSchema,
  formatZodError,
  nonEmptyStringSchema,
  remoteTargetSchema,
  serverConnectOptionsSchema,
  sshConnectOptionsSchema,
  stringArraySchema,
  wslConnectOptionsSchema,
} from "../../../packages/shared/src/validation.js";
import {
  isValidWslUser,
  WSL_USER_MAX_LENGTH,
  wslUserSchema,
} from "../../../packages/shared/src/wslUserValidation.js";
import { zcodeTaskModeSchema } from "../../../packages/shared/src/zcode-task-mode-schema.js";
import { stripRemoteTargetSecrets } from "../../../packages/shared/src/remoteTarget.js";
import type { RemoteTarget } from "../../../packages/shared/src/remoteTarget.js";

const UUID = "123e4567-e89b-12d3-a456-426614174000";

describe("credential payload schemas", () => {
  it("bounds plaintext by UTF-8 bytes, not UTF-16 length", () => {
    expect(credentialPlaintextSchema.parse("secret")).toBe("secret");
    // "é" is 2 UTF-8 bytes: exactly half the byte budget passes, one more char fails
    // even though the string length is far below the character cap.
    expect(credentialPlaintextSchema.safeParse("é".repeat(524_288)).success).toBe(true);
    expect(credentialPlaintextSchema.safeParse("é".repeat(524_289)).success).toBe(false);
    expect(credentialPlaintextSchema.safeParse("a".repeat(1_048_577)).success).toBe(false);
    expect(credentialCiphertextSchema.safeParse("x".repeat(2_000_000)).success).toBe(false);
  });

  it("applies the plaintext byte limit only to encrypt requests, not decrypt", () => {
    expect(
      credentialCipherRequestSchema.parse({
        requestId: UUID,
        operation: "encrypt",
        value: "hello",
      }),
    ).toMatchObject({ operation: "encrypt", value: "hello" });
    // Decrypt carries base64 ciphertext whose length is governed by the ciphertext cap.
    expect(
      credentialCipherRequestSchema.safeParse({
        requestId: UUID,
        operation: "decrypt",
        value: "é".repeat(600_000),
      }).success,
    ).toBe(true);
    expect(
      credentialCipherRequestSchema.safeParse({
        requestId: UUID,
        operation: "encrypt",
        value: "é".repeat(524_289),
      }).success,
    ).toBe(false);
  });

  it("rejects malformed cipher requests strictly", () => {
    const bad: unknown[] = [
      { requestId: "not-a-uuid", operation: "encrypt", value: "x" },
      { requestId: UUID, operation: "transform", value: "x" },
      { requestId: UUID, operation: "encrypt" },
      { requestId: UUID, operation: "encrypt", value: 42 },
      { requestId: UUID, operation: "encrypt", value: "x", extra: 1 },
      null,
    ];
    for (const value of bad) {
      expect(credentialCipherRequestSchema.safeParse(value).success, JSON.stringify(value)).toBe(
        false,
      );
    }
  });

  it("validates cipher replies as a strict discriminated union", () => {
    expect(
      credentialCipherReplySchema.parse({ requestId: UUID, result: { ok: true, value: "cipher" } }),
    ).toEqual({ requestId: UUID, result: { ok: true, value: "cipher" } });
    expect(
      credentialCipherReplySchema.parse({
        requestId: UUID,
        result: { ok: false, error: { code: "E_IO", message: "disk gone" } },
      }).result,
    ).toMatchObject({ ok: false });
    const bad: unknown[] = [
      { requestId: UUID, result: { ok: true } },
      { requestId: UUID, result: { ok: false } },
      { requestId: UUID, result: { ok: false, error: { code: "E" } } },
      { requestId: UUID, result: { ok: true, value: "v", error: { code: "E", message: "m" } } },
      { requestId: UUID, result: { ok: false, error: { code: "E", message: "m", stack: "s" } } },
      { requestId: "bad", result: { ok: true, value: "v" } },
    ];
    for (const value of bad) {
      expect(credentialCipherReplySchema.safeParse(value).success, JSON.stringify(value)).toBe(
        false,
      );
    }
  });

  it("validates the small shared primitives", () => {
    expect(nonEmptyStringSchema.parse("  value ")).toBe("value");
    expect(nonEmptyStringSchema.safeParse("   ").success).toBe(false);
    expect(stringArraySchema.parse(["a", ""])).toEqual(["a", ""]);
    expect(stringArraySchema.safeParse(["a", 1]).success).toBe(false);
    expect(credentialRecordSchema.parse({ k: "" })).toEqual({ k: "" });
    expect(credentialRecordSchema.safeParse({ k: 1 }).success).toBe(false);
    expect(credentialRecordSchema.safeParse(["k"]).success).toBe(false);
  });
});

describe("formatZodError", () => {
  it("renders root paths as <root> and joins nested issues with semicolons", () => {
    const rootFailure = nonEmptyStringSchema.safeParse("   ");
    expect(rootFailure.success).toBe(false);
    if (!rootFailure.success) {
      expect(formatZodError(rootFailure.error)).toMatch(/^<root>: /);
    }
    const requestFailure = credentialCipherRequestSchema.safeParse({
      requestId: "bad",
      operation: "nope",
      value: 1,
    });
    expect(requestFailure.success).toBe(false);
    if (!requestFailure.success) {
      const rendered = formatZodError(requestFailure.error);
      expect(rendered).toContain("requestId:");
      expect(rendered).toContain("operation:");
      expect(rendered).toContain("; ");
    }
    const replyFailure = credentialCipherReplySchema.safeParse({
      requestId: UUID,
      result: { ok: false, error: { code: 1, message: "m" } },
    });
    expect(replyFailure.success).toBe(false);
    if (!replyFailure.success) {
      expect(formatZodError(replyFailure.error)).toContain("result.error.code:");
    }
  });
});

describe("connect option schemas", () => {
  it("validates ssh options incl. port range, asset modes and known packages", () => {
    expect(
      sshConnectOptionsSchema.parse({
        kind: "ssh",
        host: " dev.example.com ",
        username: "dev",
        port: 65535,
        assetInstallMode: "remote-download",
        resourcePackages: { selectedPackageIds: ["glm", "server-bundle"] },
      }),
    ).toMatchObject({ host: "dev.example.com", port: 65535 });
    expect(
      sshConnectOptionsSchema.parse({ kind: "ssh", host: "h", username: "u", port: 1 }).port,
    ).toBe(1);
    const bad: unknown[] = [
      { kind: "ssh", host: "h" },
      { kind: "ssh", host: " ", username: "u" },
      { kind: "ssh", host: "h", username: "u", port: 0 },
      { kind: "ssh", host: "h", username: "u", port: 65536 },
      { kind: "ssh", host: "h", username: "u", port: 22.5 },
      { kind: "ssh", host: "h", username: "u", assetInstallMode: "teleport" },
      {
        kind: "ssh",
        host: "h",
        username: "u",
        resourcePackages: { selectedPackageIds: ["unknown-pkg"] },
      },
      { kind: "wsl", host: "h", username: "u" },
    ];
    for (const value of bad) {
      expect(sshConnectOptionsSchema.safeParse(value).success, JSON.stringify(value)).toBe(false);
    }
    // Empty-string secrets remain representable at this boundary.
    expect(
      sshConnectOptionsSchema.parse({
        kind: "ssh",
        host: "h",
        username: "u",
        password: "",
        privateKeyPath: "",
      }).password,
    ).toBe("");
  });

  it("validates wsl options through the shared wsl user rules", () => {
    expect(wslConnectOptionsSchema.parse({ kind: "wsl" })).toEqual({ kind: "wsl" });
    expect(
      wslConnectOptionsSchema.parse({ kind: "wsl", distro: "Ubuntu-24.04", user: " dev " }),
    ).toEqual({
      kind: "wsl",
      distro: "Ubuntu-24.04",
      user: "dev",
    });
    expect(wslConnectOptionsSchema.safeParse({ kind: "wsl", user: "bad:user" }).success).toBe(
      false,
    );
    expect(wslConnectOptionsSchema.safeParse({ kind: "wsl", user: "a/b" }).success).toBe(false);
  });

  it("validates docker and server options", () => {
    expect(dockerConnectOptionsSchema.parse({ kind: "docker", container: " box " })).toEqual({
      kind: "docker",
      container: "box",
    });
    expect(dockerConnectOptionsSchema.safeParse({ kind: "docker", container: "  " }).success).toBe(
      false,
    );

    expect(
      serverConnectOptionsSchema.parse({
        kind: "server",
        url: "https://srv.example.com:8443",
        token: "t",
      }),
    ).toMatchObject({ url: "https://srv.example.com:8443" });
    for (const bad of [
      { kind: "server", url: "not a url" },
      { kind: "server", url: "" },
      { kind: "server" },
      { kind: "server", url: "https://x", name: " " },
    ]) {
      expect(serverConnectOptionsSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it("dispatches the remote target union by kind", () => {
    expect(remoteTargetSchema.parse({ kind: "docker", container: "c" }).kind).toBe("docker");
    expect(remoteTargetSchema.parse({ kind: "ssh", host: "h", username: "u" }).kind).toBe("ssh");
    expect(remoteTargetSchema.safeParse({ kind: "kubernetes", host: "h" }).success).toBe(false);
    expect(remoteTargetSchema.safeParse({ kind: "ssh", container: "c" }).success).toBe(false);
  });

  it("strips secrets from long-lived target copies without mutating the source", () => {
    const ssh: RemoteTarget = {
      kind: "ssh",
      host: "h",
      username: "u",
      password: "pw",
      privateKeyPassphrase: "pp",
      privateKeyPath: "/keys/id",
    };
    const sanitized = stripRemoteTargetSecrets(ssh);
    expect(sanitized).toEqual({
      kind: "ssh",
      host: "h",
      username: "u",
      privateKeyPath: "/keys/id",
    });
    expect(ssh.password).toBe("pw");
    expect(sanitized).not.toBe(ssh);

    const server: RemoteTarget = { kind: "server", url: "https://s", token: "secret", name: "srv" };
    expect(stripRemoteTargetSecrets(server)).toEqual({
      kind: "server",
      url: "https://s",
      name: "srv",
    });

    const wsl: RemoteTarget = { kind: "wsl", distro: "Ubuntu", user: "dev" };
    expect(stripRemoteTargetSecrets(wsl)).toBe(wsl);
    const docker: RemoteTarget = { kind: "docker", container: "c" };
    expect(stripRemoteTargetSecrets(docker)).toBe(docker);
  });
});

describe("wsl user validation", () => {
  it("accepts ordinary names and rejects separators, controls and overlong values", () => {
    expect(isValidWslUser("dev")).toBe(true);
    expect(isValidWslUser(" dev-1_2 ")).toBe(true);
    expect(isValidWslUser("a b")).toBe(true);
    expect(isValidWslUser("a".repeat(WSL_USER_MAX_LENGTH))).toBe(true);

    for (const bad of [
      "",
      "   ",
      "a".repeat(WSL_USER_MAX_LENGTH + 1),
      "bad:user",
      "a/b",
      "a\\b",
      "a\nb",
      "a\tb",
      "a\u007fb",
      "a\u0001b",
    ]) {
      expect(isValidWslUser(bad), JSON.stringify(bad)).toBe(false);
    }
  });

  it("keeps the schema aligned with the predicate, allowing the empty passthrough", () => {
    expect(wslUserSchema.parse("  dev ")).toBe("dev");
    expect(wslUserSchema.parse("")).toBe("");
    expect(wslUserSchema.safeParse("bad:user").success).toBe(false);
    expect(wslUserSchema.safeParse("a".repeat(WSL_USER_MAX_LENGTH + 1)).success).toBe(false);
  });
});

describe("zcode task mode schema", () => {
  it("accepts exactly the eleven task modes", () => {
    const modes = [
      "default",
      "yolo",
      "guarded",
      "plan",
      "edit",
      "acceptEdits",
      "auto",
      "dontAsk",
      "bypassPermissions",
      "autoEdit",
      "build",
    ];
    for (const mode of modes) {
      expect(zcodeTaskModeSchema.parse(mode), mode).toBe<typeof mode>(mode);
    }
    for (const bad of ["", "DEFAULT", "yolo ", "ask", null, undefined]) {
      expect(zcodeTaskModeSchema.safeParse(bad).success, String(bad)).toBe(false);
    }
  });
});
