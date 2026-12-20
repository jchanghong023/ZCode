import { dirname, isAbsolute, join } from "node:path";
import { parseArgs } from "node:util";
import { isCloudDragonWorkerAction } from "../packages/server/src/aireq/clouddragon-cli.js";
import { readDeploymentConfig } from "../packages/server/src/production/options.js";

try {
  if (process.argv[2] === "__clouddragon") {
    // The running AIReq server passes its already resolved mock database to its own worker.
    const database = process.env.ZCODE_CLOUDDRAGON_MOCK_DB;
    if (process.env.ZCODE_CLOUDDRAGON_MODE !== "mock" || !database || !isAbsolute(database)) {
      throw new Error("离线云龙缺少目标实例的数据库。");
    }
    const command = process.argv[3] === "--project" ? 5 : 3;
    if (!isCloudDragonWorkerAction(process.argv[command], process.argv[command + 1])) {
      throw new Error("离线云龙内部入口不支持该命令。");
    }
    process.argv.splice(2, 1);
  } else {
    const args = process.argv.slice(3);
    const options = {
      root: { type: "string" },
      zone: { type: "string" },
      mode: { type: "string" },
    } as const;
    const { tokens } = parseArgs({ args, allowPositionals: true, strict: false, tokens: true, options });
    const command = tokens.find((token) =>
      token.kind !== "option" || !Object.hasOwn(options, token.name),
    )?.index ?? args.length;
    const { values: outer } = parseArgs({ args: args.slice(0, command), options });
    if ((outer.zone !== undefined && outer.zone !== "yellow") || (outer.mode !== undefined && outer.mode !== "home")) {
      throw new Error("离线云龙仅可用于家庭测试黄区。");
    }
    // Assertions never override the installation's configured mode.
    const deployment = await readDeploymentConfig(
      [...(outer.root !== undefined ? ["--root", outer.root] : []), "--zone", "yellow"],
      "offline",
      dirname(process.execPath),
      "aireq",
    );
    if (deployment.mode !== "home" || deployment.cloud !== "mock") {
      throw new Error("离线云龙仅可用于家庭测试黄区。");
    }
    process.env.ZCODE_CLOUDDRAGON_MODE = "mock";
    process.env.ZCODE_CLOUDDRAGON_MOCK_DB = join(deployment.root, "clouddragon.sqlite");
    process.argv.splice(2, 1 + command);
  }
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(2);
}

// The offline CLI reads argv and executes when evaluated, after the database has been selected.
await import("./mock-clouddragon/cli.mjs");
