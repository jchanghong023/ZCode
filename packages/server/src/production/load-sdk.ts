import { realpath } from "node:fs/promises";
import { isAbsolute, relative, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { createServiceLogger, diagnosticError } from "@zcode/services/logger";
import type { SdkModules } from "./omp-sdk.js";
import { prepareOmpSdkArchive } from "./sdk-archive.js";
import {
  loadSdkModules,
  OPTIONAL_SDK_MODULE_ID,
  optionalSdkModuleAvailable,
} from "./sdk-modules.js";

const logger = createServiceLogger("omp-sdk");

export async function loadOmpSdk(): Promise<SdkModules> {
  const archive = await prepareOmpSdkArchive();
  let root: string;
  try {
    root = await realpath(archive);
  } catch (error) {
    logger.error(undefined, "OMP SDK runtime could not be located", {
      operation: "load-sdk",
      stage: "resolve-runtime",
      error: diagnosticError(error),
    });
    throw error;
  }
  return loadSdkModules(async (id) => {
    if (id === OPTIONAL_SDK_MODULE_ID && !optionalSdkModuleAvailable(root)) return undefined;
    const entry = await realpath(Bun.resolveSync(id, root));
    const fromRoot = relative(root, entry);
    if (isAbsolute(fromRoot) || fromRoot === ".." || fromRoot.startsWith(".." + sep)) {
      throw new Error(`OMP SDK 归档内缺少公开入口 ${id}。`);
    }
    return import(pathToFileURL(entry).href);
  }, process.env["OMP_PROFILE"], process.env["PI_PROFILE"]);
}
