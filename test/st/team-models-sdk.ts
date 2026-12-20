import { loadOmpSdk } from "../../packages/server/src/production/load-sdk.js";

// Executed with the dedicated ST host's isolated HOME and profile.
const cwd = process.argv[2];
if (!cwd) throw new Error("团队模型原生写入夹具缺少工作目录。");
const sdk = await loadOmpSdk();
const settings = await sdk.loadSessionSettings(cwd);
settings.setModelRole("default", "vidaimock-e2e/zcode-agent");
await settings.flush();
