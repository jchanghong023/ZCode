import { describe, expect, it } from "bun:test";
import {
  buildRemoteHostWorkspaceIdentity,
  buildRemoteWorkspaceIdentity,
  buildServerRemoteWorkspaceIdentity,
  isRemoteWorkspaceIdentity,
  parseRemoteWorkspaceIdentity,
  remoteHostIdFromWorkspaceIdentity,
} from "../../../packages/shared/src/remote-workspace-identity.js";
import { stripRemoteTargetSecrets } from "../../../packages/shared/src/remoteTarget.js";
import type { RemoteTarget } from "../../../packages/shared/src/remoteTarget.js";

describe("buildRemoteWorkspaceIdentity ssh", () => {
  it("lowercases host, defaults port, trims username and normalizes path", () => {
    expect(
      buildRemoteWorkspaceIdentity("\\\\srv\\\\proj\\\\", {
        kind: "ssh",
        host: "  Example.COM ",
        username: " alice ",
      }),
    ).toBe("remote:ssh:example.com:22:alice:/srv/proj");
  });

  it("keeps an explicit port and collapses duplicate separators", () => {
    expect(
      buildRemoteWorkspaceIdentity("//a//b///", {
        kind: "ssh",
        host: "h.test",
        port: 2200,
        username: "bob",
      }),
    ).toBe("remote:ssh:h.test:2200:bob:/a/b");
  });

  it("normalizes an empty or root-only path to /", () => {
    const target: RemoteTarget = { kind: "ssh", host: "h.test", username: "bob" };
    expect(buildRemoteWorkspaceIdentity("", target)).toBe("remote:ssh:h.test:22:bob:/");
    expect(buildRemoteWorkspaceIdentity("///", target)).toBe("remote:ssh:h.test:22:bob:/");
    expect(buildRemoteWorkspaceIdentity("/", target).endsWith(":/")).toBe(true);
  });

  it("round-trips through parse, exposing only kind and workspacePath", () => {
    const identity = buildRemoteWorkspaceIdentity("/work/a:b/c", {
      kind: "ssh",
      host: "H.Test",
      port: 2222,
      username: "carol",
    });
    expect(parseRemoteWorkspaceIdentity(identity)).toEqual({
      kind: "ssh",
      workspacePath: "/work/a:b/c",
    });
    expect(isRemoteWorkspaceIdentity(identity)).toBe(true);
  });

  it("parses a username containing a colon by closing on :/ rather than the first colon", () => {
    const parsed = parseRemoteWorkspaceIdentity("remote:ssh:h.test:22:dom:alice:/work");
    expect(parsed).toEqual({ kind: "ssh", workspacePath: "/work" });
  });
});

describe("buildRemoteWorkspaceIdentity wsl / docker", () => {
  it("defaults distro and omits the user segment when absent", () => {
    expect(buildRemoteWorkspaceIdentity("/code", { kind: "wsl" })).toBe("remote:wsl:default:/code");
    expect(
      buildRemoteWorkspaceIdentity("/code", { kind: "wsl", distro: " Ubuntu ", user: "  " }),
    ).toBe("remote:wsl:Ubuntu:/code");
  });

  it("includes a trimmed user and parses both legacy and user forms", () => {
    const withUser = buildRemoteWorkspaceIdentity("/code", {
      kind: "wsl",
      distro: "Ubuntu",
      user: " alice ",
    });
    expect(withUser).toBe("remote:wsl:Ubuntu:alice:/code");
    expect(parseRemoteWorkspaceIdentity(withUser)).toEqual({
      kind: "wsl",
      workspacePath: "/code",
    });
    expect(parseRemoteWorkspaceIdentity("remote:wsl:Ubuntu:/code/x")).toEqual({
      kind: "wsl",
      workspacePath: "/code/x",
    });
  });

  it("treats a path starting with / as the legacy no-user form even if it contains colons", () => {
    expect(parseRemoteWorkspaceIdentity("remote:wsl:Ubuntu:/a:b")).toEqual({
      kind: "wsl",
      workspacePath: "/a:b",
    });
  });

  it("docker identity keeps the container segment verbatim and round-trips", () => {
    const identity = buildRemoteWorkspaceIdentity("work\\dir", {
      kind: "docker",
      container: "dev-box_1",
    });
    expect(identity).toBe("remote:docker:dev-box_1:/work/dir");
    expect(parseRemoteWorkspaceIdentity(identity)).toEqual({
      kind: "docker",
      workspacePath: "/work/dir",
    });
  });
});

describe("server identity resolution", () => {
  it("prefers explicit serverId, then name, then URL host, then raw url", () => {
    expect(
      buildRemoteWorkspaceIdentity("/w", {
        kind: "server",
        url: "https://Fallback.Test:8443/x",
        name: "My Name",
        serverId: "  Explicit ID  ",
      }),
    ).toBe("remote:server:explicit-id:/w");
    expect(
      buildRemoteWorkspaceIdentity("/w", {
        kind: "server",
        url: "https://Fallback.Test:8443/x",
        name: "My Name",
      }),
    ).toBe("remote:server:my-name:/w");
    expect(
      buildRemoteWorkspaceIdentity("/w", { kind: "server", url: "https://Example.COM:8443/x" }),
    ).toBe("remote:server:example.com-8443:/w");
    expect(buildRemoteWorkspaceIdentity("/w", { kind: "server", url: "not a url??" })).toBe(
      "remote:server:not-a-url:/w",
    );
  });

  it("falls through a blank serverId and name to the URL host", () => {
    expect(
      buildRemoteWorkspaceIdentity("/w", {
        kind: "server",
        url: "https://host.test/",
        name: "   ",
        serverId: " ",
      }),
    ).toBe("remote:server:host.test:/w");
  });

  it("normalizes unsafe serverId runs to single dashes and parses sourceServerId back", () => {
    const identity = buildServerRemoteWorkspaceIdentity({
      serverId: "--My__Server..01--",
      workspacePath: "\\data\\\\ws\\",
    });
    expect(identity).toBe("remote:server:my__server..01:/data/ws");
    expect(parseRemoteWorkspaceIdentity(identity)).toEqual({
      kind: "server",
      workspacePath: "/data/ws",
      sourceServerId: "my__server..01",
    });
  });

  it("throws when serverId contains no identity-safe character", () => {
    expect(() =>
      buildServerRemoteWorkspaceIdentity({ serverId: "!!! ???", workspacePath: "/w" }),
    ).toThrow("serverId must contain at least one identity-safe character");
    expect(() =>
      buildRemoteWorkspaceIdentity("/w", {
        kind: "server",
        url: "https://h.test",
        serverId: "!!!",
      }),
    ).toThrow("serverId must contain at least one identity-safe character");
  });
});

describe("parseRemoteWorkspaceIdentity rejects malformed identities", () => {
  it.each([
    "",
    "remote:",
    "remote:ssh",
    "remote:ssh:",
    "remote:unknown:thing:/w",
    "local:/w",
    "REMOTE:ssh:h:22:u:/w",
    "remote:ssh:h:22:/w",
    "remote:ssh::22:u:/w",
    "remote:ssh:h:22:u:w",
    "remote:wsl::/w",
    "remote:wsl:Ubuntu:relative",
    "remote:wsl:Ubuntu::/w",
    "remote:docker::/w",
    "remote:server::/w",
    "remote:server:id:relative",
    "remote::/w",
  ])("returns null for %j", (identity) => {
    expect(parseRemoteWorkspaceIdentity(identity)).toBeNull();
    expect(isRemoteWorkspaceIdentity(identity)).toBe(false);
    expect(remoteHostIdFromWorkspaceIdentity(identity)).toBeNull();
  });

  it("parses the minimal valid form per kind", () => {
    expect(parseRemoteWorkspaceIdentity("remote:ssh:h:22:u:/")).toEqual({
      kind: "ssh",
      workspacePath: "/",
    });
    expect(parseRemoteWorkspaceIdentity("remote:docker:c:/")).toEqual({
      kind: "docker",
      workspacePath: "/",
    });
  });
});

describe("remote host identity helpers", () => {
  it("strips only the path segment, preserving the full authority including wsl user", () => {
    expect(remoteHostIdFromWorkspaceIdentity("remote:ssh:h:22:u:/a/b")).toBe("remote:ssh:h:22:u");
    expect(remoteHostIdFromWorkspaceIdentity("remote:wsl:Ubuntu:alice:/a")).toBe(
      "remote:wsl:Ubuntu:alice",
    );
    expect(remoteHostIdFromWorkspaceIdentity("remote:server:srv-1:/a")).toBe("remote:server:srv-1");
  });

  it("builds a directory identity from a registered host id and normalizes the path", () => {
    expect(buildRemoteHostWorkspaceIdentity("remote:ssh:h:22:u", "\\a\\\\b\\")).toBe(
      "remote:ssh:h:22:u:/a/b",
    );
    expect(buildRemoteHostWorkspaceIdentity("remote:wsl:Ubuntu:alice", "")).toBe(
      "remote:wsl:Ubuntu:alice:/",
    );
  });

  it("throws for host ids that do not parse back to themselves", () => {
    expect(() => buildRemoteHostWorkspaceIdentity("garbage", "/a")).toThrow(
      "Invalid remote host identity",
    );
    expect(() => buildRemoteHostWorkspaceIdentity("remote:ssh:h:22", "/a")).toThrow(
      "Invalid remote host identity",
    );
    expect(() => buildRemoteHostWorkspaceIdentity("", "/a")).toThrow(
      "Invalid remote host identity",
    );
    expect(() => buildRemoteHostWorkspaceIdentity("remote:unknown:x", "/a")).toThrow(
      "Invalid remote host identity",
    );
  });

  it("round-trips hostId -> identity -> hostId for every kind", () => {
    for (const hostId of [
      "remote:ssh:h.test:2200:bob",
      "remote:wsl:Ubuntu",
      "remote:wsl:Ubuntu:alice",
      "remote:docker:box",
      "remote:server:srv-1",
    ]) {
      const identity = buildRemoteHostWorkspaceIdentity(hostId, "/deep/path");
      expect(remoteHostIdFromWorkspaceIdentity(identity)).toBe(hostId);
      expect(parseRemoteWorkspaceIdentity(identity)?.workspacePath).toBe("/deep/path");
    }
  });
});

describe("stripRemoteTargetSecrets", () => {
  it("removes ssh password and passphrase without mutating the input", () => {
    const target: RemoteTarget = {
      kind: "ssh",
      host: "h.test",
      username: "alice",
      password: "pw-secret",
      privateKeyPath: "/keys/id",
      privateKeyPassphrase: "pp-secret",
    };
    const stripped = stripRemoteTargetSecrets(target);
    expect(stripped).toEqual({
      kind: "ssh",
      host: "h.test",
      username: "alice",
      privateKeyPath: "/keys/id",
    });
    expect(stripped).not.toBe(target);
    expect(target.password).toBe("pw-secret");
    expect(target.privateKeyPassphrase).toBe("pp-secret");
    expect(JSON.stringify(stripped)).not.toContain("pw-secret");
    expect(JSON.stringify(stripped)).not.toContain("pp-secret");
  });

  it("removes the server token but keeps identity fields", () => {
    const target: RemoteTarget = {
      kind: "server",
      url: "https://h.test",
      name: "Box",
      token: "tok-secret",
      serverId: "srv-1",
      workspacePath: "/w",
    };
    const stripped = stripRemoteTargetSecrets(target);
    expect(stripped).toEqual({
      kind: "server",
      url: "https://h.test",
      name: "Box",
      serverId: "srv-1",
      workspacePath: "/w",
    });
    expect(stripped).not.toBe(target);
  });

  it("returns wsl and docker targets unchanged (same reference)", () => {
    const wsl: RemoteTarget = { kind: "wsl", distro: "Ubuntu", user: "alice" };
    const docker: RemoteTarget = { kind: "docker", container: "box" };
    expect(stripRemoteTargetSecrets(wsl)).toBe(wsl);
    expect(stripRemoteTargetSecrets(docker)).toBe(docker);
  });
});
