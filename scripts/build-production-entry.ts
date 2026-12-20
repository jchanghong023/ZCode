import { createHash } from "node:crypto";
import { readdir } from "node:fs/promises";
import { join, relative } from "node:path";
import {
  OPTIONAL_SDK_MODULE_ID,
  SDK_MODULE_SPECS,
} from "../packages/server/src/production/sdk-modules.js";

export type Product = "aireq" | "omp-chat";
export const CHECK_EMBEDDED_SDK = "--check-embedded-sdk";

const quote = JSON.stringify;
const modulePath = (root: string, path: string) => quote(join(root, path).replaceAll("\\", "/"));

export async function fileSha256(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const bytes of Bun.file(path).stream()) hash.update(bytes);
  return hash.digest("hex");
}

export async function readWebAssets(directory: string) {
  const keys: string[] = [];
  for (const item of await readdir(directory, { recursive: true, withFileTypes: true })) {
    const key = relative(directory, join(item.parentPath, item.name)).replaceAll("\\", "/");
    if (item.isSymbolicLink()) throw new Error(`Unexpected symlink in Web build: ${key}`);
    if (item.isFile() && !/(?:\.map$|^aireq(?:\.example)?\.yaml$)/i.test(item.name)) keys.push(key);
  }
  if (!keys.includes("index.html")) throw new Error(`Missing Web entry: ${join(directory, "index.html")}`);
  if (keys.includes("chat/index.html")) throw new Error("Unexpected legacy /chat entry in Web build");

  const digest = createHash("sha256");
  const assets = [];
  for (const key of keys.sort()) {
    const path = join(directory, key);
    digest.update(JSON.stringify([key, await fileSha256(path)]) + "\n");
    assets.push({ key, path });
  }
  return { assets, sha256: digest.digest("hex") };
}

export function renderSdkHost(options: {
  root: string;
  product: Product;
  version: string;
  sdkVersion: string;
  windows: boolean;
  includePrediction: boolean;
  assets: readonly { key: string; path: string }[];
}) {
  const { root, product, version, sdkVersion, windows, includePrediction, assets } = options;
  const productionDir = "packages/server/src/production/";
  const production = (name: string) => modulePath(root, productionDir + name + ".ts");
  const [host, start] = product === "aireq"
    ? ["aireq-host", "startAIReqProduction"]
    : ["chat-host", "startChatProduction"];
  const windowsAIReq = windows && product === "aireq";
  const releaseVersion = `${product}/${version} omp-sdk/${sdkVersion}`;
  const sdkCases = Array.from(new Set(Object.values(SDK_MODULE_SPECS).map(({ id }) => id)), (id) =>
    `    case ${quote(id)}: return ${id === OPTIONAL_SDK_MODULE_ID && !includePrediction ? "Promise.resolve(undefined)" : `import(${quote(id)})`};`,
  );
  const assetImports = assets.map(({ path }, i) =>
    `import asset${i} from ${quote(path.replaceAll("\\", "/"))} with { type: "file" };`,
  );
  const assetEntries = assets.map(({ key }, i) => `[${quote(key)}, asset${i}]`);
  return `
import { declareWorkerHostEntry, isWorkerHostSelector } from "@oh-my-pi/pi-utils/worker-host";
import notices from "./notices.bin" with { type: "file" };
import buildInfo from "./release.json" with { type: "file" };
${assetImports.join("\n")}
import { loadSdkModules } from ${production("sdk-modules")};

const args = process.argv.slice(2);
const product = ${quote(product)};
const version = ${quote(version)};
function loadEmbeddedSdk(profile: string | undefined) {
  return loadSdkModules((id) => {
    switch (id) {
${sdkCases.join("\n")}
      default: throw new Error("Missing embedded OMP SDK module: " + id);
    }
  }, profile);
}
// SDK worker threads re-enter the compiled host. Register synchronously so the lease worker receives its first message.
declareWorkerHostEntry();
if (!Bun.isMainThread && isWorkerHostSelector(args[0])) {
  require("@oh-my-pi/pi-coding-agent/cli.js");
} else if (args.length === 1 && args[0] === ${quote(CHECK_EMBEDDED_SDK)}) {
  await loadEmbeddedSdk(undefined);
  const { tryAcquireSessionLease } = await import("@oh-my-pi/pi-coding-agent/session/lease-client");
  const lease = tryAcquireSessionLease(crypto.randomUUID(), process.cwd());
  if (!lease) throw new Error("Embedded OMP session lease unavailable");
  lease.release();
  process.exit(0);${windowsAIReq ? `
} else if (args[0] === "clouddragon" || args[0] === "__clouddragon") {
  // This command module evaluates immediately and is only compiled into Windows AIReq.
  await import(${modulePath(root, "scripts/build-production-cloud.ts")});` : ""}
} else if (args.length === 1 && args[0] === "--version") {
  process.stdout.write(${quote(releaseVersion + "\n")});
} else if (args.length === 1 && args[0] === "--licenses") {
  process.stdout.write(await Bun.file(notices).text());
} else if (args.length === 1 && args[0] === "--build-info") {
  process.stdout.write(await Bun.file(buildInfo).text());
} else {
  // SDK workers and package introspection do not initialize lifecycle or product server modules.
  const { runProductCli } = await import(${production("managed-service/cli")});${windowsAIReq ? `
  const { markRestoredYellow, confirmRestoredHandoff } = await import(${production("maintenance/handoff")});` : ""}
  await runProductCli({ args, product, version,${windowsAIReq ? `
    yellowMaintenance: { prepareYellow: markRestoredYellow, confirmHandoff: confirmRestoredHandoff },` : ""} async start(deployment) {
    const { StartupDiagnostics } = await import(${production("startup-diagnostics")});
    const { ${start}: startProduction } = await import(${production(host)});
    const production = {
      sdk: () => loadEmbeddedSdk(deployment.profile ?? process.env.OMP_PROFILE),
      staticRoot: new Map([${assetEntries.join(",\n")}]),
      singlePort: true,
      startup: new StartupDiagnostics("managed-worker", ${quote(releaseVersion)}, {
        product, productRoot: deployment.productRoot ?? deployment.root,${product === "aireq" ? " zone: deployment.zone," : ""}
      }),
    };${windowsAIReq ? `
    process.env.ZCODE_EMBEDDED_CLOUDDRAGON = "1";` : ""}
    return startProduction({ ...production, product, deployment });
  } });
  if (args[0] === "__worker") {
    // 业务停止已等待 SDK 写者、监听和 IPC 释放。第三方后台连接可能继续持有事件循环；
    // 独立 worker 按已确定结果退出，不能把正常停机变成必须强杀，也不掩盖清理失败。
    process.exit(typeof process.exitCode === "number" ? process.exitCode : 0);
  }
}
`;
}
