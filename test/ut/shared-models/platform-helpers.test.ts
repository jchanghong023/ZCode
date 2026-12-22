import { describe, expect, it } from "bun:test";
import {
  browserPreviewSourceUrl,
  buildLocalMediaPreviewUrl,
  createOpenInEditorRemoteTarget,
  unwrapRemoteWorkspaceBindResult,
} from "../../../packages/shared/src/platform.js";
import type { RemoteTarget } from "../../../packages/shared/src/remoteTarget.js";

function previewUrl(rootFileUrl: string, rest: string): string {
  return `zcode-html:///${encodeURIComponent(rootFileUrl)}/${rest}`;
}

describe("browserPreviewSourceUrl", () => {
  it("restores the local file source incl. search and hash", () => {
    const input = previewUrl("file:///C:/work/", "index.html?mode=edit#top");
    expect(browserPreviewSourceUrl(input)).toBe("file:///C:/work/index.html?mode=edit#top");
    const nested = previewUrl("file:///home/dev/site/", "pages/a%20b.html");
    expect(browserPreviewSourceUrl(nested)).toBe("file:///home/dev/site/pages/a%20b.html");
  });

  it("returns traversal and non-file roots untouched", () => {
    const traversal = previewUrl("file:///C:/work/", "../evil.html");
    expect(browserPreviewSourceUrl(traversal)).toBe(traversal);
    const httpRoot = previewUrl("https://example.com/", "index.html");
    expect(browserPreviewSourceUrl(httpRoot)).toBe(httpRoot);
    const noTrailingSlash = previewUrl("file:///C:/work", "index.html");
    expect(browserPreviewSourceUrl(noTrailingSlash)).toBe(noTrailingSlash);
  });

  it("passes through ordinary urls and unparsable input unchanged", () => {
    expect(browserPreviewSourceUrl("https://example.com/x")).toBe("https://example.com/x");
    expect(browserPreviewSourceUrl("file:///C:/already/a-file.html")).toBe(
      "file:///C:/already/a-file.html",
    );
    expect(browserPreviewSourceUrl("not a url at all")).toBe("not a url at all");
    expect(browserPreviewSourceUrl("")).toBe("");
    expect(browserPreviewSourceUrl("zcode-html://")).toBe("zcode-html://");
  });
});

describe("buildLocalMediaPreviewUrl", () => {
  it("encodes arbitrary paths into the media preview query", () => {
    const path = "/Users/dev/my file #1?.png";
    const built = buildLocalMediaPreviewUrl(path);
    const url = new URL(built);
    expect(url.protocol).toBe("zcode-media:");
    expect(url.host).toBe("local");
    expect(url.pathname).toBe("/preview");
    expect(url.searchParams.get("path")).toBe(path);

    const unicode = buildLocalMediaPreviewUrl("截图 2026.png");
    expect(new URL(unicode).searchParams.get("path")).toBe("截图 2026.png");
    expect(buildLocalMediaPreviewUrl("")).toContain("path=");
  });
});

describe("createOpenInEditorRemoteTarget", () => {
  it("keeps only connection identity for ssh, trimming or omitting the alias", () => {
    const target: RemoteTarget = {
      kind: "ssh",
      host: "dev.example.com",
      port: 2222,
      username: "dev",
      sshConfigAlias: " -box ",
      password: "secret",
      privateKeyPassphrase: "passphrase",
      privateKeyPath: "/keys/id",
      assetInstallMode: "remote-download",
    };
    expect(createOpenInEditorRemoteTarget(target)).toEqual({
      kind: "ssh",
      host: "dev.example.com",
      port: 2222,
      username: "dev",
      sshConfigAlias: "-box",
    });

    const withoutAlias = createOpenInEditorRemoteTarget({
      kind: "ssh",
      host: "h",
      username: "u",
      sshConfigAlias: "   ",
      password: "secret",
    });
    expect(withoutAlias).toEqual({ kind: "ssh", host: "h", username: "u" });
    expect(withoutAlias).not.toHaveProperty("sshConfigAlias");
    expect(withoutAlias).not.toHaveProperty("password");
  });

  it("trims wsl users, drops blank ones, and passes docker through", () => {
    expect(
      createOpenInEditorRemoteTarget({ kind: "wsl", distro: "Ubuntu", user: " dev " }),
    ).toEqual({ kind: "wsl", distro: "Ubuntu", user: "dev" });
    const anonymous = createOpenInEditorRemoteTarget({ kind: "wsl", distro: "Ubuntu", user: "  " });
    expect(anonymous).toEqual({ kind: "wsl", distro: "Ubuntu" });
    expect(anonymous).not.toHaveProperty("user");
    expect(createOpenInEditorRemoteTarget({ kind: "docker", container: "box" })).toEqual({
      kind: "docker",
      container: "box",
    });
  });

  it("has no editor target for server remotes", () => {
    expect(
      createOpenInEditorRemoteTarget({ kind: "server", url: "https://srv", token: "t" }),
    ).toBeUndefined();
  });
});

function readThrownError(error: unknown): { message: string; code: unknown; retryable: unknown } {
  if (!(error instanceof Error)) {
    throw new Error("expected the unwrap helper to throw an Error");
  }
  return {
    message: error.message,
    code: "code" in error ? error.code : undefined,
    retryable: "retryable" in error ? error.retryable : undefined,
  };
}

describe("unwrapRemoteWorkspaceBindResult", () => {
  it("returns the success result object itself", () => {
    const result = {
      sourceServerId: "srv-1",
      remoteSessionId: "sess-1",
      workspacePath: "/remote/ws",
      workspaceIdentity: "ws-1",
    };
    expect(unwrapRemoteWorkspaceBindResult({ success: true, result })).toBe(result);
  });

  it("throws an Error carrying message, code and retryable from structured failures", () => {
    let caught: unknown;
    try {
      unwrapRemoteWorkspaceBindResult({
        success: false,
        error: "connect timeout",
        reasonCode: "WS_CONNECT_TIMEOUT",
        retryable: true,
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(Error);
    const error = readThrownError(caught);
    expect(error.message).toBe("connect timeout");
    expect(error.code).toBe("WS_CONNECT_TIMEOUT");
    expect(error.retryable).toBe(true);
  });

  it("omits code/retryable when the failure does not provide them", () => {
    let caught: unknown;
    try {
      unwrapRemoteWorkspaceBindResult({ success: false, error: "plain failure" });
    } catch (error) {
      caught = error;
    }
    const error = readThrownError(caught);
    expect(error.message).toBe("plain failure");
    expect(error.code).toBeUndefined();
    expect(error.retryable).toBeUndefined();

    let caughtFalse: unknown;
    try {
      unwrapRemoteWorkspaceBindResult({ success: false, error: "no", retryable: false });
    } catch (error) {
      caughtFalse = error;
    }
    const falseError = readThrownError(caughtFalse);
    expect(falseError.retryable).toBe(false);
    expect(falseError.code).toBeUndefined();
  });
});
