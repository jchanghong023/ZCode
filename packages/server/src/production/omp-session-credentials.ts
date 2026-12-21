import { openOmpAuthStorage } from "./omp-provider-usage.js";
import { disposeOmpSession } from "./omp-runtime-observations.js";
import type { OmpAuthStorage, OmpRoleSettings, SdkModules, Session } from "./omp-sdk.js";

// SDK 正常 dispose 不会关闭自建的凭据库；由服务端显式持有并在释放路径关闭。
export async function createOmpSessionWithCredentials<T extends { session: Session }>(
  sdk: SdkModules,
  options: {
    cwd: string;
    settings: OmpRoleSettings;
    setStage(stage: "open-credentials" | "create-session"): void;
    create(authStorage: OmpAuthStorage | undefined): Promise<T>;
    onCleanupError?(error: unknown): void;
  },
): Promise<T> {
  let authStorage: OmpAuthStorage | undefined;
  if (sdk.discoverAuthStorage) {
    options.setStage("open-credentials");
    authStorage = await openOmpAuthStorage(sdk, options.cwd, options.settings);
  }
  options.setStage("create-session");
  let created: T | undefined;
  try {
    created = await options.create(authStorage);
    if (authStorage)
      sdk.createAuthStorageSettingsSync(created.session, authStorage, created.session.modelRegistry);
    return created;
  } catch (error) {
    if (created)
      await disposeOmpSession(created.session, authStorage).catch((cause: unknown) =>
        options.onCleanupError?.(cause),
      );
    else authStorage?.close();
    throw error;
  }
}
