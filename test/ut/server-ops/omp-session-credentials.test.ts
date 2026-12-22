import { expect, it, vi } from "bun:test";
import { createOmpSessionWithCredentials } from "../../../packages/server/src/production/omp-session-credentials.js";
import type {
  OmpRoleSettings,
  SdkModules,
  Session,
} from "../../../packages/server/src/production/omp-sdk.js";

function fixture() {
  const credentials = { close: vi.fn() };
  const session = {
    dispose: vi.fn(async () => {}),
    modelRegistry: { authStorage: credentials },
  } as unknown as Session;
  const sdk = {
    discoverAuthStorage: vi.fn(async () => credentials),
    createAuthStorageSettingsSync: vi.fn(),
  } as unknown as SdkModules;
  const stages: string[] = [];
  const create = vi.fn(async (_authStorage: unknown) => ({ session }));
  return { credentials, session, sdk, stages, create };
}

it("creates a session with owned credentials and installs settings sync", async () => {
  const { credentials, session, sdk, stages, create } = fixture();
  const result = await createOmpSessionWithCredentials(sdk, {
    cwd: "/work",
    settings: {} as OmpRoleSettings,
    setStage: (stage) => stages.push(stage),
    create,
  });
  expect(result.session).toBe(session);
  expect(stages).toEqual(["open-credentials", "create-session"]);
  expect(sdk.discoverAuthStorage).toHaveBeenCalledWith(
    undefined,
    expect.objectContaining({ cwd: "/work" }),
  );
  expect(create).toHaveBeenCalledWith(credentials);
  expect(sdk.createAuthStorageSettingsSync).toHaveBeenCalledWith(
    session,
    credentials,
    session.modelRegistry,
  );
  expect(credentials.close).not.toHaveBeenCalled();
});

it("skips explicit credentials when discovery is unavailable", async () => {
  const { session, sdk, stages, create } = fixture();
  delete (sdk as { discoverAuthStorage?: unknown }).discoverAuthStorage;
  await createOmpSessionWithCredentials(sdk, {
    cwd: "/work",
    settings: {} as OmpRoleSettings,
    setStage: (stage) => stages.push(stage),
    create,
  });
  expect(stages).toEqual(["create-session"]);
  expect(create).toHaveBeenCalledWith(undefined);
  expect(sdk.createAuthStorageSettingsSync).not.toHaveBeenCalled();
  expect(session.dispose).not.toHaveBeenCalled();
});

it("closes credentials when creation fails or disposes the created session when sync fails", async () => {
  const first = fixture();
  first.create.mockRejectedValueOnce(new Error("create failed"));
  await expect(
    createOmpSessionWithCredentials(first.sdk, {
      cwd: "/work",
      settings: {} as OmpRoleSettings,
      setStage: () => {},
      create: first.create,
    }),
  ).rejects.toThrow("create failed");
  expect(first.credentials.close).toHaveBeenCalledTimes(1);

  const second = fixture();
  second.sdk.createAuthStorageSettingsSync = vi.fn(() => {
    throw new Error("sync failed");
  }) as unknown as SdkModules["createAuthStorageSettingsSync"];
  const cleanup = vi.fn();
  await expect(
    createOmpSessionWithCredentials(second.sdk, {
      cwd: "/work",
      settings: {} as OmpRoleSettings,
      setStage: () => {},
      create: second.create,
      onCleanupError: cleanup,
    }),
  ).rejects.toThrow("sync failed");
  expect(second.session.dispose).toHaveBeenCalledTimes(1);
  expect(second.credentials.close).toHaveBeenCalledTimes(1);
  expect(cleanup).not.toHaveBeenCalled();
});
