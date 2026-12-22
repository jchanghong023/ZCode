import { describe, expect, it } from "bun:test";
import {
  compareCompatibilityVersions,
  compatibilityManifestSchema,
  createCompatibilityManifest,
  evaluateSourceServerCompatibility,
  SOURCE_SERVER_LIFECYCLE_CONTROL_MIN_VERSION,
  ZCODE_COMPATIBILITY_MANIFEST,
  ZCODE_MIN_COMPATIBLE_VERSION,
  type CompatibilityManifest,
} from "../../../packages/shared/src/source-server/compatibility.js";
import {
  sourceServerReleaseArchiveSchema,
  sourceServerReleaseDescriptorSchema,
} from "../../../packages/shared/src/source-server/release.js";
import {
  connectionProfileSchema,
  getSourceServerUpdateTarget,
  isSameSourceServerUpdateTarget,
  sourceServerConnectionStateSnapshotSchema,
  sourceServerInstallPreviewSchema,
  sourceServerLifecycleSourceIdSchema,
  sourceServerManagementDirectoryDeltaSchema,
  sourceServerManagementSnapshotSchema,
  sourceServerManagementStateDeltaSchema,
  sourceServerMigrationReportSchema,
  sourceServerOperationLogSchema,
  sourceServerResolveWorkspaceRequestSchema,
  sourceServerResolveWorkspaceResultSchema,
  sourceServerWorkspaceHistoryEntrySchema,
  sourceServerRecordSchema,
  sourceServerRunningTasksResultSchema,
  sourceServerUpdateCancelProfileIdSchema,
  sourceServerUpdateRequestSchema,
  sshProfileTargetSchema,
  wslProfileTargetSchema,
} from "../../../packages/shared/src/source-server/contracts.js";
import {
  serverRemoteAnonymousInfoSchema,
  serverRemoteHostCapabilitySchema,
  serverRemoteInfoOutputSchema,
  serverRemoteInfoSchema,
  serverRemoteWorkspaceInfoOutputSchema,
  serverRemoteWorkspaceInfoSchema,
} from "../../../packages/shared/src/server-remote.js";
import { ZCODE_VERSION } from "../../../packages/shared/src/version.js";

const UUID_A = "550e8400-e29b-41d4-a716-446655440000";
const UUID_B = "550e8400-e29b-41d4-a716-446655440001";

function manifest(productVersion: string, minCompatibleVersion: string): CompatibilityManifest {
  return { schemaVersion: 1, productVersion, minCompatibleVersion };
}

describe("compareCompatibilityVersions", () => {
  it("orders by major, minor, patch numerically and accepts a v prefix", () => {
    expect(compareCompatibilityVersions("1.2.3", "1.2.3")).toBe(0);
    expect(compareCompatibilityVersions("v1.2.3", "1.2.3")).toBe(0);
    expect(Math.sign(compareCompatibilityVersions("2.0.0", "1.9.9"))).toBe(1);
    expect(Math.sign(compareCompatibilityVersions("1.10.0", "1.9.9"))).toBe(1);
    expect(Math.sign(compareCompatibilityVersions("1.2.3", "1.2.10"))).toBe(-1);
    expect(Math.sign(compareCompatibilityVersions("0.0.1", "0.0.2"))).toBe(-1);
  });

  it("puts a prerelease below its release and ignores build metadata", () => {
    expect(Math.sign(compareCompatibilityVersions("1.0.0-alpha", "1.0.0"))).toBe(-1);
    expect(Math.sign(compareCompatibilityVersions("1.0.0", "1.0.0-rc.1"))).toBe(1);
    expect(compareCompatibilityVersions("1.0.0+build.5", "1.0.0")).toBe(0);
    expect(compareCompatibilityVersions("1.0.0-alpha+001", "1.0.0-alpha+002")).toBe(0);
  });

  it("compares prerelease identifiers semver-style", () => {
    // numeric identifiers compare numerically, not lexically
    expect(Math.sign(compareCompatibilityVersions("1.0.0-alpha.10", "1.0.0-alpha.2"))).toBe(1);
    // numeric identifiers sort below alphanumeric ones
    expect(Math.sign(compareCompatibilityVersions("1.0.0-1", "1.0.0-alpha"))).toBe(-1);
    expect(Math.sign(compareCompatibilityVersions("1.0.0-alpha", "1.0.0-1"))).toBe(1);
    // alphanumeric compare lexically
    expect(Math.sign(compareCompatibilityVersions("1.0.0-beta", "1.0.0-alpha"))).toBe(1);
    // a shorter prerelease list that is a prefix sorts first
    expect(Math.sign(compareCompatibilityVersions("1.0.0-alpha", "1.0.0-alpha.1"))).toBe(-1);
    expect(Math.sign(compareCompatibilityVersions("1.0.0-alpha.1", "1.0.0-alpha.1.1"))).toBe(-1);
    expect(compareCompatibilityVersions("1.0.0-alpha.1", "1.0.0-alpha.1")).toBe(0);
  });

  it("trims surrounding whitespace before parsing", () => {
    expect(compareCompatibilityVersions(" 1.2.3 ", "1.2.3")).toBe(0);
  });

  it.each(["", "1.2", "1.2.3.4", "a.b.c", "1.2.x", "1.2.3-", "-1.2.3"])(
    "throws for malformed version %j",
    (bad) => {
      expect(() => compareCompatibilityVersions(bad, "1.2.3")).toThrow(
        /Invalid compatibility version/,
      );
      expect(() => compareCompatibilityVersions("1.2.3", bad)).toThrow(
        /Invalid compatibility version/,
      );
    },
  );
});

describe("compatibility manifest and evaluation", () => {
  it("creates a schema-1 manifest from explicit versions, trimming blanks to failure", () => {
    expect(createCompatibilityManifest("3.2.1", "3.0.0")).toEqual({
      schemaVersion: 1,
      productVersion: "3.2.1",
      minCompatibleVersion: "3.0.0",
    });
    expect(() => createCompatibilityManifest("  ", "3.0.0")).toThrow();
    expect(() => createCompatibilityManifest("3.2.1", "")).toThrow();
  });

  it("the shared manifest is frozen and defaults track the build version", () => {
    expect(Object.isFrozen(ZCODE_COMPATIBILITY_MANIFEST)).toBe(true);
    expect(ZCODE_COMPATIBILITY_MANIFEST.productVersion).toBe(ZCODE_VERSION);
    expect(ZCODE_MIN_COMPATIBLE_VERSION).toBe(ZCODE_VERSION);
    expect(ZCODE_COMPATIBILITY_MANIFEST.minCompatibleVersion).toBe(ZCODE_MIN_COMPATIBLE_VERSION);
  });

  it("rejects wrong schema version, extra fields and empty versions", () => {
    expect(
      compatibilityManifestSchema.safeParse({
        schemaVersion: 2,
        productVersion: "1.0.0",
        minCompatibleVersion: "1.0.0",
      }).success,
    ).toBe(false);
    expect(
      compatibilityManifestSchema.safeParse({
        schemaVersion: 1,
        productVersion: "1.0.0",
        minCompatibleVersion: "1.0.0",
        extra: true,
      }).success,
    ).toBe(false);
    expect(
      compatibilityManifestSchema.safeParse({
        schemaVersion: 1,
        productVersion: "   ",
        minCompatibleVersion: "1.0.0",
      }).success,
    ).toBe(false);
  });

  it("reports equal endpoints as compatible when the version meets the minimum", () => {
    const result = evaluateSourceServerCompatibility(
      manifest("3.5.0", "3.0.0"),
      manifest("3.5.0", "3.0.0"),
    );
    expect(result).toEqual({
      compatible: true,
      updateAvailable: false,
      newerEndpoint: "equal",
      newerVersion: "3.5.0",
      olderVersion: "3.5.0",
      requiredMinimumVersion: "3.0.0",
    });
  });

  it("accepts the older endpoint exactly at the newer minimum", () => {
    const result = evaluateSourceServerCompatibility(
      manifest("4.0.0", "3.0.0"),
      manifest("3.0.0", "1.0.0"),
    );
    expect(result.compatible).toBe(true);
    expect(result.updateAvailable).toBe(true);
    expect(result.newerEndpoint).toBe("controller");
    expect(result).not.toHaveProperty("upgradeTarget");
  });

  it("flags an outdated server for upgrade when the controller is newer", () => {
    const result = evaluateSourceServerCompatibility(
      manifest("4.0.0", "3.5.0"),
      manifest("3.0.0", "1.0.0"),
    );
    expect(result).toMatchObject({
      compatible: false,
      updateAvailable: true,
      newerEndpoint: "controller",
      upgradeTarget: "server",
      newerVersion: "4.0.0",
      olderVersion: "3.0.0",
      requiredMinimumVersion: "3.5.0",
    });
  });

  it("flags an outdated controller for upgrade when the server is newer", () => {
    const result = evaluateSourceServerCompatibility(
      manifest("3.0.0", "1.0.0"),
      manifest("4.0.0", "3.5.0"),
    );
    expect(result).toMatchObject({
      compatible: false,
      newerEndpoint: "server",
      upgradeTarget: "controller",
      newerVersion: "4.0.0",
      olderVersion: "3.0.0",
      requiredMinimumVersion: "3.5.0",
    });
  });

  it("equal-but-below-minimum versions are incompatible and target the server", () => {
    const result = evaluateSourceServerCompatibility(
      manifest("2.0.0", "3.0.0"),
      manifest("2.0.0", "3.0.0"),
    );
    expect(result.compatible).toBe(false);
    expect(result.upgradeTarget).toBe("server");
    expect(result.updateAvailable).toBe(false);
  });

  it("pins the lifecycle-control minimum version gate", () => {
    expect(SOURCE_SERVER_LIFECYCLE_CONTROL_MIN_VERSION).toBe("3.17.0");
    expect(
      compareCompatibilityVersions("3.16.9", SOURCE_SERVER_LIFECYCLE_CONTROL_MIN_VERSION),
    ).toBeLessThan(0);
    expect(
      compareCompatibilityVersions("3.17.0", SOURCE_SERVER_LIFECYCLE_CONTROL_MIN_VERSION),
    ).toBe(0);
  });
});

describe("source server release descriptor", () => {
  const sha = "a".repeat(64);
  const archive = {
    target: "linux-x64" as const,
    version: "3.2.1",
    fileName: "zcode-server-linux-x64.tar.gz",
    sha256: sha,
    sizeBytes: 12345,
    urls: ["https://dl.example.test/zcode-server-linux-x64.tar.gz", "releases/3.2.1/linux.tar.gz"],
  };

  it("accepts a valid descriptor with http(s) and safe relative urls", () => {
    expect(
      sourceServerReleaseDescriptorSchema.parse({
        schemaVersion: 1,
        version: "3.2.1",
        archives: [archive],
      }),
    ).toEqual({
      schemaVersion: 1,
      version: "3.2.1",
      archives: [archive],
    });
    expect(sourceServerReleaseArchiveSchema.safeParse(archive).success).toBe(true);
  });

  it("rejects duplicate targets, version mismatch and the wrong file name", () => {
    expect(
      sourceServerReleaseDescriptorSchema.safeParse({
        schemaVersion: 1,
        version: "3.2.1",
        archives: [archive, archive],
      }).success,
    ).toBe(false);
    expect(
      sourceServerReleaseDescriptorSchema.safeParse({
        schemaVersion: 1,
        version: "3.2.1",
        archives: [{ ...archive, version: "3.2.0" }],
      }).success,
    ).toBe(false);
    expect(
      sourceServerReleaseArchiveSchema.safeParse({
        ...archive,
        fileName: "zcode-server-darwin-x64.tar.gz",
      }).success,
    ).toBe(false);
    expect(
      sourceServerReleaseArchiveSchema.safeParse({ ...archive, target: "linux-ppc64" }).success,
    ).toBe(false);
  });

  it.each([
    [{ sha256: "A".repeat(64) }, "uppercase sha"],
    [{ sha256: "abc" }, "short sha"],
    [{ sizeBytes: 0 }, "zero size"],
    [{ sizeBytes: -1 }, "negative size"],
    [{ sizeBytes: 1.5 }, "fractional size"],
    [{ urls: [] }, "no urls"],
    [{ version: "  " }, "blank version"],
    [{ fileName: "" }, "blank filename"],
  ])("rejects archive with %s", (patch, _label) => {
    expect(sourceServerReleaseArchiveSchema.safeParse({ ...archive, ...patch }).success).toBe(
      false,
    );
  });

  it.each([
    "/etc/passwd",
    "../secret.tar.gz",
    "a/../b.tar.gz",
    "a//b.tar.gz",
    "a/./b.tar.gz",
    "a\\b.tar.gz",
    "",
  ])("rejects unsafe release url %j", (url) => {
    expect(sourceServerReleaseArchiveSchema.safeParse({ ...archive, urls: [url] }).success).toBe(
      false,
    );
  });

  it("rejects wrong descriptor schemaVersion, empty archives and extra fields", () => {
    expect(
      sourceServerReleaseDescriptorSchema.safeParse({
        schemaVersion: 2,
        version: "3.2.1",
        archives: [archive],
      }).success,
    ).toBe(false);
    expect(
      sourceServerReleaseDescriptorSchema.safeParse({
        schemaVersion: 1,
        version: "3.2.1",
        archives: [],
      }).success,
    ).toBe(false);
    expect(
      sourceServerReleaseDescriptorSchema.safeParse({
        schemaVersion: 1,
        version: "3.2.1",
        archives: [archive],
        extra: 1,
      }).success,
    ).toBe(false);
  });
});

describe("source-server contracts: update targets", () => {
  it("builds an ssh update target with default port, lowercased host and trimmed alias", () => {
    expect(
      getSourceServerUpdateTarget({
        kind: "ssh",
        host: "  EXAMPLE.Test ",
        username: " alice ",
        sshConfigAlias: "  box ",
        password: "never-carried",
        privateKeyPath: "/keys/id",
      }),
    ).toEqual({
      kind: "ssh",
      host: "example.test",
      port: 22,
      username: "alice",
      sshConfigAlias: "box",
    });
    expect(
      getSourceServerUpdateTarget({
        kind: "ssh",
        host: "h.test",
        username: "bob",
        sshConfigAlias: "   ",
      }),
    ).toEqual({ kind: "ssh", host: "h.test", port: 22, username: "bob" });
    expect(
      getSourceServerUpdateTarget({ kind: "ssh", host: "h.test", port: 2200, username: "bob" }),
    ).toMatchObject({ kind: "ssh", port: 2200 });
  });

  it("builds wsl and docker update targets, and refuses an incomplete wsl target", () => {
    expect(getSourceServerUpdateTarget({ kind: "wsl", distro: "Ubuntu", user: "alice" })).toEqual({
      kind: "wsl",
      distro: "Ubuntu",
      user: "alice",
    });
    expect(getSourceServerUpdateTarget({ kind: "docker", container: "box" })).toEqual({
      kind: "docker",
      container: "box",
    });
    expect(() => getSourceServerUpdateTarget({ kind: "wsl", distro: "Ubuntu" })).toThrow();
    expect(() => getSourceServerUpdateTarget({ kind: "wsl", user: "alice" })).toThrow();
    expect(() =>
      getSourceServerUpdateTarget({ kind: "wsl", distro: "Ubuntu", user: "  " }),
    ).toThrow();
  });

  it("compares update targets after normalization", () => {
    const a = { kind: "ssh" as const, host: "EXAMPLE.test", username: "alice" };
    const b = { kind: "ssh" as const, host: "example.test", port: 22, username: "alice" };
    expect(isSameSourceServerUpdateTarget(a, b)).toBe(true);
    expect(isSameSourceServerUpdateTarget(a, { ...b, port: 2200 })).toBe(false);
    expect(isSameSourceServerUpdateTarget(a, { kind: "docker", container: "box" })).toBe(false);
    expect(
      isSameSourceServerUpdateTarget(
        { kind: "docker", container: "box" },
        { kind: "docker", container: "box" },
      ),
    ).toBe(true);
  });

  it("never considers an incompletely specified wsl target the same, even against itself", () => {
    const incomplete = { kind: "wsl" as const };
    expect(isSameSourceServerUpdateTarget(incomplete, incomplete)).toBe(false);
    expect(
      isSameSourceServerUpdateTarget(
        { kind: "wsl", distro: "Ubuntu" },
        { kind: "wsl", distro: "Ubuntu" },
      ),
    ).toBe(false);
    expect(
      isSameSourceServerUpdateTarget(
        { kind: "wsl", distro: "Ubuntu", user: "alice" },
        { kind: "wsl", distro: "Ubuntu", user: "alice" },
      ),
    ).toBe(true);
  });
});

describe("source-server contracts: profiles and snapshots", () => {
  it("ssh profile targets carry credential keys, never raw secrets, and bound the port", () => {
    expect(
      sshProfileTargetSchema.safeParse({
        kind: "ssh",
        host: "h.test",
        username: "alice",
        passwordCredentialKey: "cred-1",
        privateKeyPassphraseCredentialKey: "cred-2",
      }).success,
    ).toBe(true);
    expect(
      sshProfileTargetSchema.safeParse({
        kind: "ssh",
        host: "h.test",
        username: "alice",
        password: "raw",
      }).success,
    ).toBe(false);
    expect(
      sshProfileTargetSchema.safeParse({ kind: "ssh", host: "h.test", username: "a", port: 0 })
        .success,
    ).toBe(false);
    expect(
      sshProfileTargetSchema.safeParse({ kind: "ssh", host: "h.test", username: "a", port: 65_536 })
        .success,
    ).toBe(false);
    expect(
      sshProfileTargetSchema.safeParse({ kind: "ssh", host: "h.test", username: "a", port: 65_535 })
        .success,
    ).toBe(true);
    expect(
      sshProfileTargetSchema.safeParse({ kind: "ssh", host: "h.test", username: "a", port: 22.5 })
        .success,
    ).toBe(false);
  });

  it("wsl profile targets validate the user through the shared schema", () => {
    expect(
      wslProfileTargetSchema.safeParse({ kind: "wsl", distro: "Ubuntu", user: "alice" }).success,
    ).toBe(true);
    expect(wslProfileTargetSchema.safeParse({ kind: "wsl", user: "a:b" }).success).toBe(false);
    expect(wslProfileTargetSchema.safeParse({ kind: "wsl", user: "a/b" }).success).toBe(false);
  });

  it("connection profiles default lifecycleState and require uuid ids and timestamps", () => {
    const parsed = connectionProfileSchema.parse({
      profileId: UUID_A,
      createdAt: 100,
      transport: "docker",
      target: { kind: "docker", container: "box" },
    });
    expect(parsed.lifecycleState).toBe("active");
    expect(
      connectionProfileSchema.safeParse({
        profileId: "not-a-uuid",
        createdAt: 100,
        transport: "docker",
        target: { kind: "docker", container: "box" },
      }).success,
    ).toBe(false);
    expect(
      connectionProfileSchema.safeParse({
        profileId: UUID_A,
        createdAt: -1,
        transport: "docker",
        target: { kind: "docker", container: "box" },
      }).success,
    ).toBe(false);
    // transport must agree with target kind at the discriminated-union level? (union keys on transport only)
    expect(
      connectionProfileSchema.safeParse({
        profileId: UUID_A,
        createdAt: 100,
        transport: "ssh",
        target: { kind: "docker", container: "box" },
      }).success,
    ).toBe(false);
  });

  it("source server records default installState and declaredWorkspaces", () => {
    const parsed = sourceServerRecordSchema.parse({
      sourceServerId: UUID_A,
      displayName: "Box",
    });
    expect(parsed.installState).toBe("installed");
    expect(parsed.declaredWorkspaces).toEqual([]);
    expect(
      sourceServerRecordSchema.safeParse({
        sourceServerId: UUID_A,
        displayName: "Box",
        installState: "gone",
      }).success,
    ).toBe(false);
  });

  it("running-tasks result distinguishes unavailable from an empty task list", () => {
    expect(sourceServerRunningTasksResultSchema.parse({ available: false })).toEqual({
      available: false,
    });
    expect(sourceServerRunningTasksResultSchema.parse({ available: true, tasks: [] })).toEqual({
      available: true,
      tasks: [],
    });
    expect(
      sourceServerRunningTasksResultSchema.safeParse({ available: false, tasks: [] }).success,
    ).toBe(false);
    expect(sourceServerRunningTasksResultSchema.safeParse({ available: true }).success).toBe(false);
  });

  it("connection state snapshots only accept public error codes", () => {
    const base = { profileId: UUID_A, state: "online" as const, updatedAt: 5 };
    expect(sourceServerConnectionStateSnapshotSchema.safeParse(base).success).toBe(true);
    expect(
      sourceServerConnectionStateSnapshotSchema.safeParse({
        ...base,
        errorCode: "remote-host-unreachable",
      }).success,
    ).toBe(true);
    expect(
      sourceServerConnectionStateSnapshotSchema.safeParse({ ...base, errorCode: "internal-boom" })
        .success,
    ).toBe(false);
    expect(
      sourceServerConnectionStateSnapshotSchema.safeParse({ ...base, state: "sleeping" }).success,
    ).toBe(false);
    expect(
      sourceServerConnectionStateSnapshotSchema.safeParse({ ...base, recoveryAttempt: 0 }).success,
    ).toBe(false);
  });

  it("update requests are strict and cancel/lifecycle ids must be uuids", () => {
    expect(sourceServerUpdateRequestSchema.safeParse({ profileId: UUID_A }).success).toBe(true);
    expect(
      sourceServerUpdateRequestSchema.safeParse({
        profileId: UUID_A,
        force: true,
        allowDowngrade: true,
      }).success,
    ).toBe(true);
    expect(
      sourceServerUpdateRequestSchema.safeParse({ profileId: UUID_A, target: {} }).success,
    ).toBe(false);
    expect(sourceServerUpdateCancelProfileIdSchema.safeParse(UUID_B).success).toBe(true);
    expect(sourceServerUpdateCancelProfileIdSchema.safeParse("profile-1").success).toBe(false);
  });

  it("management snapshot validates nested migration-count variants", () => {
    const empty = {
      generation: 0,
      profiles: [],
      servers: [],
      workspaceHistory: [],
      states: [],
      failedPathCount: 0,
      abandonedPathCount: 0,
      migrationCounts: [],
    };
    expect(sourceServerManagementSnapshotSchema.safeParse(empty).success).toBe(true);
    expect(
      sourceServerManagementSnapshotSchema.safeParse({
        ...empty,
        migrationCounts: [
          { sourceServerId: "s1", status: "available", failedPathCount: 1, abandonedPathCount: 2 },
        ],
      }).success,
    ).toBe(true);
    expect(
      sourceServerManagementSnapshotSchema.safeParse({
        ...empty,
        migrationCounts: [{ sourceServerId: "s1", status: "available" }],
      }).success,
    ).toBe(false);
    expect(
      sourceServerManagementSnapshotSchema.safeParse({
        ...empty,
        migrationCounts: [
          { sourceServerId: "s1", status: "requires-connection", failedPathCount: 1 },
        ],
      }).success,
    ).toBe(false);
  });

  it("lifecycle source ids and workspace history entries are strict", () => {
    expect(sourceServerLifecycleSourceIdSchema.safeParse(UUID_A).success).toBe(true);
    expect(sourceServerLifecycleSourceIdSchema.safeParse("device-1").success).toBe(false);
    const entry = {
      workspacePath: "/w",
      workspaceIdentity: "remote:docker:c:/w",
      profileId: UUID_A,
      lastOpenedAt: 10,
    };
    expect(sourceServerWorkspaceHistoryEntrySchema.safeParse(entry).success).toBe(true);
    expect(
      sourceServerWorkspaceHistoryEntrySchema.safeParse({ ...entry, lastOpenedAt: -1 }).success,
    ).toBe(false);
    expect(sourceServerWorkspaceHistoryEntrySchema.safeParse({ ...entry, extra: 1 }).success).toBe(
      false,
    );
  });

  it("resolve-workspace and install-preview payloads validate", () => {
    expect(
      sourceServerResolveWorkspaceRequestSchema.safeParse({ workspacePath: "/w" }).success,
    ).toBe(true);
    expect(
      sourceServerResolveWorkspaceRequestSchema.safeParse({ workspacePath: "  " }).success,
    ).toBe(false);
    expect(
      sourceServerResolveWorkspaceResultSchema.safeParse({
        canonicalWorkspaceKey: "k",
        mergedKeys: ["k"],
        migrationId: "m1",
      }).success,
    ).toBe(true);
    expect(
      sourceServerInstallPreviewSchema.safeParse({ version: "3.0.0", sizeBytes: 10 }).success,
    ).toBe(true);
    expect(
      sourceServerInstallPreviewSchema.safeParse({ version: "3.0.0", sizeBytes: 0 }).success,
    ).toBe(false);
  });

  it("management deltas require a positive generation (unlike the snapshot)", () => {
    const state = { profileId: UUID_A, state: "online" as const, updatedAt: 5 };
    expect(sourceServerManagementStateDeltaSchema.safeParse({ generation: 1, state }).success).toBe(
      true,
    );
    expect(sourceServerManagementStateDeltaSchema.safeParse({ generation: 0, state }).success).toBe(
      false,
    );
    expect(sourceServerManagementDirectoryDeltaSchema.safeParse({ generation: 2 }).success).toBe(
      true,
    );
    expect(sourceServerManagementDirectoryDeltaSchema.safeParse({ generation: 0 }).success).toBe(
      false,
    );
    expect(
      sourceServerManagementDirectoryDeltaSchema.safeParse({ generation: 2, extra: 1 }).success,
    ).toBe(false);
  });

  it("migration reports validate row status and conflicts", () => {
    const row = {
      migrationId: "m1",
      workspacePath: "/w",
      canonicalKey: "k",
      variantKeys: ["k2"],
      status: "completed" as const,
      updatedAt: 3,
      conflicts: [],
    };
    expect(sourceServerMigrationReportSchema.safeParse({ rows: [row] }).success).toBe(true);
    expect(
      sourceServerMigrationReportSchema.safeParse({ rows: [{ ...row, status: "halfway" }] })
        .success,
    ).toBe(false);
    expect(
      sourceServerMigrationReportSchema.safeParse({
        rows: [
          {
            ...row,
            status: "failed" as const,
            conflicts: [
              { kind: "task-identity", key: "k", sourceKey: "s", canonicalKey: "c", reason: "dup" },
            ],
          },
        ],
      }).success,
    ).toBe(true);
    expect(
      sourceServerMigrationReportSchema.safeParse({
        rows: [
          {
            ...row,
            conflicts: [
              { kind: "mystery", key: "k", sourceKey: "s", canonicalKey: "c", reason: "r" },
            ],
          },
        ],
      }).success,
    ).toBe(false);
  });

  it("operation logs bound progress to [0, 1]", () => {
    const base = {
      profileId: UUID_A,
      operation: "connect" as const,
      phase: "probe",
      level: "info" as const,
      message: "m",
      timestamp: 1,
    };
    expect(sourceServerOperationLogSchema.safeParse({ ...base, progress: 0 }).success).toBe(true);
    expect(sourceServerOperationLogSchema.safeParse({ ...base, progress: 1 }).success).toBe(true);
    expect(sourceServerOperationLogSchema.safeParse({ ...base, progress: 1.01 }).success).toBe(
      false,
    );
    expect(sourceServerOperationLogSchema.safeParse({ ...base, progress: -0.1 }).success).toBe(
      false,
    );
    expect(sourceServerOperationLogSchema.safeParse({ ...base, operation: "delete" }).success).toBe(
      false,
    );
  });
});

describe("server-remote wire schemas", () => {
  const workspace = {
    path: "  /work  ",
    label: "Work",
    workspaceIdentity: "remote:docker:c:/work",
  };

  it("input workspace info trims and strips unknown fields; output schema is strict", () => {
    expect(serverRemoteWorkspaceInfoSchema.parse({ ...workspace, surprise: 1 })).toEqual({
      path: "/work",
      label: "Work",
      workspaceIdentity: "remote:docker:c:/work",
    });
    expect(
      serverRemoteWorkspaceInfoOutputSchema.safeParse({ ...workspace, surprise: 1 }).success,
    ).toBe(false);
    expect(serverRemoteWorkspaceInfoSchema.safeParse({ path: "   " }).success).toBe(false);
  });

  const info = {
    serverId: "srv-1",
    version: "3.2.1",
    protocolVersion: 1 as const,
    authRequired: true,
    workspaces: [workspace],
    capabilities: { desktopContinuous: true as const, websocketRpc: true as const },
  };

  it("accepts a minimal info payload and rejects wrong protocol / capability literals", () => {
    expect(serverRemoteInfoSchema.safeParse(info).success).toBe(true);
    expect(serverRemoteInfoOutputSchema.safeParse(info).success).toBe(true);
    expect(serverRemoteInfoSchema.safeParse({ ...info, protocolVersion: 2 }).success).toBe(false);
    expect(
      serverRemoteInfoSchema.safeParse({
        ...info,
        capabilities: { desktopContinuous: false, websocketRpc: true },
      }).success,
    ).toBe(false);
    expect(
      serverRemoteInfoSchema.safeParse({ ...info, capabilities: { desktopContinuous: true } })
        .success,
    ).toBe(false);
  });

  it("output schema rejects unknown top-level, identity and capability fields", () => {
    expect(serverRemoteInfoOutputSchema.safeParse({ ...info, token: "leak" }).success).toBe(false);
    expect(
      serverRemoteInfoOutputSchema.safeParse({
        ...info,
        identity: { osUser: "alice", hostname: "box", ip: "10.0.0.1" },
      }).success,
    ).toBe(false);
    expect(
      serverRemoteInfoOutputSchema.safeParse({
        ...info,
        capabilities: {
          desktopContinuous: true,
          websocketRpc: true,
          processResourceTelemetry: true,
        },
      }).success,
    ).toBe(true);
  });

  it("anonymous info requires auth and carries no server identity fields", () => {
    const anon = { version: "3.2.1", protocolVersion: 1 as const, authRequired: true as const };
    expect(serverRemoteAnonymousInfoSchema.safeParse(anon).success).toBe(true);
    expect(
      serverRemoteAnonymousInfoSchema.safeParse({ ...anon, authRequired: false }).success,
    ).toBe(false);
  });

  it("host capability requires a positive integer expiry and is strict", () => {
    expect(
      serverRemoteHostCapabilitySchema.safeParse({ capability: "stop", expiresAt: 123 }).success,
    ).toBe(true);
    expect(
      serverRemoteHostCapabilitySchema.safeParse({ capability: "stop", expiresAt: 0 }).success,
    ).toBe(false);
    expect(
      serverRemoteHostCapabilitySchema.safeParse({ capability: "stop", expiresAt: 1.5 }).success,
    ).toBe(false);
    expect(
      serverRemoteHostCapabilitySchema.safeParse({ capability: "stop", expiresAt: 123, token: "x" })
        .success,
    ).toBe(false);
  });
});
