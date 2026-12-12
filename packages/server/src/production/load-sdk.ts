import { realpath } from "node:fs/promises";
import { isAbsolute, relative, sep } from "node:path";
import { pathToFileURL } from "node:url";
import type { RoleModels } from "@zcode/shared/zcode-protocol-v4";
import type { SdkModules } from "./omp.js";
import { prepareOmpSdkArchive } from "./sdk-archive.js";
import { loadSdkModules, OPTIONAL_SDK_MODULE_ID, optionalSdkModuleAvailable } from "./sdk-modules.js";

export interface OmpRoleSettings {
  overrideModelRolesWhole(roles: RoleModels, options: { untrusted: true }): void;
}

export async function loadOmpSdk(): Promise<SdkModules> {
  const root = await realpath(await prepareOmpSdkArchive());
  return loadSdkModules(
    async (id) => {
      if (id === OPTIONAL_SDK_MODULE_ID && !optionalSdkModuleAvailable(root)) return undefined;
      const entry = await realpath(Bun.resolveSync(id, root));
      const fromRoot = relative(root, entry);
      if (isAbsolute(fromRoot) || fromRoot === ".." || fromRoot.startsWith(".." + sep)) {
        throw new Error(`OMP SDK 归档内缺少公开入口 ${id}。`);
      }
      return import(pathToFileURL(entry).href);
    },
    process.env["OMP_PROFILE"],
  );
}
